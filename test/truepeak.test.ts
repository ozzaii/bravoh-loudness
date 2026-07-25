import { describe, expect, it } from "vitest";

import { analyzeLoudness } from "../src/analyze.js";
import {
  TruePeakDetector,
  defaultOversampleFactor,
  designPolyphaseInterpolator,
  linearToDb,
} from "../src/truepeak.js";

function sine(peak: number, frequencyHz: number, seconds: number, sampleRateHz: number, phase = 0) {
  const frames = Math.round(seconds * sampleRateHz);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    out[i] = peak * Math.sin((2 * Math.PI * frequencyHz * i) / sampleRateHz + phase);
  }
  return out;
}

/**
 * Fade the ends of a tone. A hard start is a step edge, and a band-limited
 * reconstruction genuinely overshoots a step — real behaviour, but it would
 * mask the thing these tests are actually measuring.
 */
function faded(samples: Float32Array, fadeFrames = 2000): Float32Array {
  const out = samples.slice();
  const last = out.length - 1;
  for (let i = 0; i < Math.min(fadeFrames, out.length); i += 1) {
    const gain = 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeFrames);
    out[i] = (out[i] as number) * gain;
    out[last - i] = (out[last - i] as number) * gain;
  }
  return out;
}

describe("true peak", () => {
  it("uses the oversampling factor BS.1770-4 asks for", () => {
    expect(defaultOversampleFactor(44_100)).toBe(4);
    expect(defaultOversampleFactor(48_000)).toBe(4);
    expect(defaultOversampleFactor(96_000)).toBe(2);
    expect(defaultOversampleFactor(192_000)).toBe(1);
  });

  it("gives every polyphase branch unity DC gain and branch 0 a pure impulse", () => {
    for (const factor of [2, 4, 8]) {
      const branches = designPolyphaseInterpolator(factor, 16);
      for (const branch of branches) {
        const sum = branch.reduce((total, tap) => total + tap, 0);
        expect(sum).toBeCloseTo(1, 12);
      }
      // Branch 0 must pass the input through untouched — that is what proves
      // the filter's group delay is a whole number of input samples, which is
      // what keeps the oversampled grid aligned with the waveform.
      const first = branches[0] as Float64Array;
      expect(first[8] as number).toBeCloseTo(1, 12);
      expect(first.reduce((total, tap, index) => total + (index === 8 ? 0 : Math.abs(tap)), 0)).
        toBeCloseTo(0, 12);
    }
  });

  it("recovers a peak that falls exactly between samples", () => {
    // A tone at fs/4 with 45° of phase never lands on its own crest: every
    // sample sits 3.01 dB below the analog peak. A sample-peak meter reads
    // −4 dBFS; the waveform reaches −1 dBTP and clips a converter set to −2.
    const sampleRateHz = 48_000;
    const peak = 10 ** (-1 / 20); // −1 dBFS
    const samples = faded(sine(peak, sampleRateHz / 4, 0.3, sampleRateHz, Math.PI / 4));

    let samplePeak = 0;
    for (const value of samples) samplePeak = Math.max(samplePeak, Math.abs(value));
    expect(linearToDb(samplePeak)).toBeCloseTo(-4.01, 2);

    const detector = new TruePeakDetector(sampleRateHz);
    detector.push(samples);
    expect(linearToDb(detector.linearPeak)).toBeCloseTo(-1, 2);
  });

  it("stays within 0.03 dB of the analytic peak from 1 kHz to 15 kHz", () => {
    const sampleRateHz = 48_000;
    const peak = 10 ** (-1 / 20);
    for (const frequencyHz of [1000, 5000, 9000, 12_000, 15_000]) {
      const detector = new TruePeakDetector(sampleRateHz);
      detector.push(faded(sine(peak, frequencyHz, 0.3, sampleRateHz, 0.37)));
      expect(Math.abs(linearToDb(detector.linearPeak) + 1)).toBeLessThan(0.03);
    }
  });

  it("reads a 20 kHz tone conservatively — the 4× grid's known ceiling", () => {
    // BS.1770-4 allows ±0.4 dB up to 20 kHz and every 4× meter lands short
    // there. Documented rather than hidden; oversampleFactor: 8 halves it.
    const sampleRateHz = 48_000;
    const peak = 10 ** (-1 / 20);
    const at = (oversampleFactor: number) => {
      const detector = new TruePeakDetector(sampleRateHz, { oversampleFactor });
      detector.push(faded(sine(peak, 20_000, 0.3, sampleRateHz, 0.3)));
      return linearToDb(detector.linearPeak) + 1;
    };
    expect(Math.abs(at(4))).toBeLessThan(0.4);
    expect(Math.abs(at(8))).toBeLessThan(Math.abs(at(4)));
  });

  it("never reports below the sample peak", () => {
    const detector = new TruePeakDetector(48_000, { oversampleFactor: 4, tapsPerPhase: 4 });
    const samples = sine(0.9, 19_000, 0.5, 48_000);
    detector.push(samples);
    expect(detector.linearPeak).toBeGreaterThanOrEqual(detector.linearSamplePeak);
  });

  it("finds the same peak however the audio is chunked", () => {
    const samples = sine(0.8, 997, 1, 44_100, 1.1);
    const whole = new TruePeakDetector(44_100);
    whole.push(samples);

    const chunked = new TruePeakDetector(44_100);
    for (let offset = 0; offset < samples.length; offset += 997) {
      chunked.push(samples.subarray(offset, Math.min(offset + 997, samples.length)));
    }
    expect(chunked.linearPeak).toBeCloseTo(whole.linearPeak, 9);
  });

  it("the skip-ahead shortcut cannot hide a late peak", () => {
    // A long quiet stretch (prunable) followed by one loud burst.
    const sampleRateHz = 48_000;
    const quiet = sine(0.01, 997, 3, sampleRateHz);
    const loud = sine(0.95, 997, 0.2, sampleRateHz, 0.37);
    const detector = new TruePeakDetector(sampleRateHz);
    detector.push(quiet);
    detector.push(loud);
    expect(linearToDb(detector.linearPeak)).toBeCloseTo(linearToDb(0.95), 1);
  });

  it("reports per-channel peaks and the loudest overall", () => {
    const sampleRateHz = 48_000;
    const left = sine(0.5, 440, 1, sampleRateHz);
    const right = sine(0.25, 440, 1, sampleRateHz);
    const result = analyzeLoudness([left, right], { sampleRateHz });
    expect(result.channelTruePeaksDbtp).toHaveLength(2);
    expect(result.channelTruePeaksDbtp[0] as number).toBeCloseTo(linearToDb(0.5), 1);
    expect(result.channelTruePeaksDbtp[1] as number).toBeCloseTo(linearToDb(0.25), 1);
    expect(result.truePeakDbtp).toBeCloseTo(linearToDb(0.5), 1);
    expect(result.samplePeakDbfs).toBeLessThanOrEqual(result.truePeakDbtp + 1e-9);
  });

  it("can be switched off", () => {
    const result = analyzeLoudness([sine(0.5, 440, 1, 48_000)], {
      sampleRateHz: 48_000,
      truePeak: false,
    });
    expect(Number.isNaN(result.truePeakDbtp)).toBe(true);
    expect(result.samplePeakDbfs).toBeCloseTo(linearToDb(0.5), 3);
  });
});
