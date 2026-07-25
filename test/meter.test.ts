import { describe, expect, it } from "vitest";

import { analyzeLoudness } from "../src/analyze.js";
import { LoudnessMeter } from "../src/meter.js";
import { levelSteppedSine, steadySine } from "../src/ebu.js";
import { CHANNEL_LAYOUTS } from "../src/channels.js";

const SAMPLE_RATE = 48_000;

describe("LoudnessMeter", () => {
  it("matches the one-shot API however the stream is chunked", () => {
    const { channels } = steadySine(-20, 6, { sampleRateHz: SAMPLE_RATE });
    const oneShot = analyzeLoudness(channels, { sampleRateHz: SAMPLE_RATE });

    const meter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE, channels: 2 });
    const sizes = [1, 7, 4801, 128, 65_536, 333];
    let offset = 0;
    let sizeIndex = 0;
    while (offset < (channels[0] as Float32Array).length) {
      const take = Math.min(
        sizes[sizeIndex % sizes.length] as number,
        (channels[0] as Float32Array).length - offset,
      );
      meter.push(channels.map((channel) => channel.subarray(offset, offset + take)));
      offset += take;
      sizeIndex += 1;
    }
    const streamed = meter.result();

    expect(streamed.integratedLufs).toBeCloseTo(oneShot.integratedLufs, 9);
    expect(streamed.truePeakDbtp).toBeCloseTo(oneShot.truePeakDbtp, 9);
    expect(streamed.momentaryMaxLufs).toBeCloseTo(oneShot.momentaryMaxLufs, 9);
    expect(streamed.frameCount).toBe(oneShot.frameCount);
  });

  it("reads interleaved and planar audio identically", () => {
    const { channels } = steadySine(-18, 4, { sampleRateHz: SAMPLE_RATE });
    const frameCount = (channels[0] as Float32Array).length;
    const interleaved = new Float32Array(frameCount * 2);
    for (let frame = 0; frame < frameCount; frame += 1) {
      interleaved[frame * 2] = (channels[0] as Float32Array)[frame] as number;
      interleaved[frame * 2 + 1] = (channels[1] as Float32Array)[frame] as number;
    }
    const planarMeter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE });
    planarMeter.push(channels);
    const interleavedMeter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE });
    interleavedMeter.pushInterleaved(interleaved);
    expect(interleavedMeter.integratedLufs).toBeCloseTo(planarMeter.integratedLufs, 9);
  });

  it("puts mono 3.01 dB below the same signal in stereo — energy sums, it doesn't average", () => {
    const stereo = steadySine(-23, 5, { sampleRateHz: SAMPLE_RATE });
    const mono = steadySine(-23, 5, { sampleRateHz: SAMPLE_RATE, channels: 1 });
    const stereoLufs = analyzeLoudness(stereo.channels, {
      sampleRateHz: SAMPLE_RATE,
      truePeak: false,
    }).integratedLufs;
    const monoLufs = analyzeLoudness(mono.channels, {
      sampleRateHz: SAMPLE_RATE,
      truePeak: false,
    }).integratedLufs;
    expect(stereoLufs - monoLufs).toBeCloseTo(3.0103, 3);
  });

  it("excludes the LFE from loudness", () => {
    const build = (lfePeakDbfs: number | null) => {
      const levels = [-28, -28, -24, lfePeakDbfs, -30, -30] as const;
      const channels = levels.map(
        (peakDbfs) =>
          levelSteppedSine([{ seconds: 5, peakDbfs }], {
            sampleRateHz: SAMPLE_RATE,
            channels: 1,
          }).channels[0] as Float32Array,
      );
      return analyzeLoudness(channels, {
        sampleRateHz: SAMPLE_RATE,
        channelRoles: CHANNEL_LAYOUTS["5.1"],
        truePeak: false,
      }).integratedLufs;
    };
    // A screaming LFE must not move the number by a thousandth of a dB.
    expect(build(-6)).toBeCloseTo(build(null), 9);
  });

  it("weights surrounds +1.5 dB", () => {
    const surroundOnly = (role: "leftSurround" | "left") =>
      analyzeLoudness(
        [
          levelSteppedSine([{ seconds: 5, peakDbfs: -23 }], {
            sampleRateHz: SAMPLE_RATE,
            channels: 1,
          }).channels[0] as Float32Array,
        ],
        { sampleRateHz: SAMPLE_RATE, channelRoles: [role], truePeak: false },
      ).integratedLufs;
    expect(surroundOnly("leftSurround") - surroundOnly("left")).toBeCloseTo(
      10 * Math.log10(1.41),
      6,
    );
  });

  it("gates out material below −70 LUFS absolute", () => {
    const withTail = levelSteppedSine(
      [
        { seconds: 20, peakDbfs: -23 },
        { seconds: 20, peakDbfs: -75 },
      ],
      { sampleRateHz: SAMPLE_RATE },
    );
    const withoutTail = steadySine(-23, 20, { sampleRateHz: SAMPLE_RATE });
    const gated = analyzeLoudness(withTail.channels, {
      sampleRateHz: SAMPLE_RATE,
      truePeak: false,
    });
    const plain = analyzeLoudness(withoutTail.channels, {
      sampleRateHz: SAMPLE_RATE,
      truePeak: false,
    });
    // Not bit-identical: the three 400 ms blocks straddling the level change
    // are half loud and stay above the gate, which is exactly what the
    // standard asks for. Twenty seconds of near-silence still moves the
    // programme loudness by less than 0.05 LU.
    expect(Math.abs(gated.integratedLufs - plain.integratedLufs)).toBeLessThan(0.05);
    expect(gated.gating.blocksUsed).toBeLessThan(gated.gating.blocksTotal);
  });

  it("reports silence as −Infinity rather than a magic number", () => {
    const silence = new Float32Array(SAMPLE_RATE * 3);
    const result = analyzeLoudness([silence, silence], { sampleRateHz: SAMPLE_RATE });
    expect(result.integratedLufs).toBe(Number.NEGATIVE_INFINITY);
    expect(result.loudnessRangeLu).toBe(0);
    expect(result.gating.blocksUsed).toBe(0);
    expect(result.gating.relativeGateLufs).toBeNull();
    expect(result.samplePeakDbfs).toBe(Number.NEGATIVE_INFINITY);
  });

  it("returns −Infinity, not a wrong number, for programmes shorter than a block", () => {
    const short = new Float32Array(Math.round(SAMPLE_RATE * 0.3)).fill(0.5);
    const result = analyzeLoudness([short, short], { sampleRateHz: SAMPLE_RATE });
    expect(result.integratedLufs).toBe(Number.NEGATIVE_INFINITY);
    expect(result.gating.blocksTotal).toBe(0);
    // …but the peak of those 300 ms is still real and still reported.
    expect(result.truePeakDbtp).toBeGreaterThan(-7);
  });

  it("tracks momentary and short-term windows as the programme moves", () => {
    const meter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE, truePeak: false });
    const loud = steadySine(-14, 4, { sampleRateHz: SAMPLE_RATE });
    const quiet = steadySine(-34, 4, { sampleRateHz: SAMPLE_RATE });
    meter.push(loud.channels);
    expect(meter.momentaryLufs).toBeCloseTo(-14, 1);
    expect(meter.shortTermLufs).toBeCloseTo(-14, 1);
    meter.push(quiet.channels);
    expect(meter.momentaryLufs).toBeCloseTo(-34, 1);
    expect(meter.momentaryMaxLufs).toBeCloseTo(-14, 1);
    expect(meter.shortTermMaxLufs).toBeCloseTo(-14, 1);
  });

  it("resets to a clean slate", () => {
    const meter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE });
    meter.push(steadySine(-10, 4, { sampleRateHz: SAMPLE_RATE }).channels);
    meter.reset();
    expect(meter.frameCount).toBe(0);
    expect(meter.integratedLufs).toBe(Number.NEGATIVE_INFINITY);
    meter.push(steadySine(-23, 4, { sampleRateHz: SAMPLE_RATE }).channels);
    expect(meter.integratedLufs).toBeCloseTo(-23, 1);
  });

  it("rejects mismatched channel counts and ragged blocks", () => {
    const meter = new LoudnessMeter({ sampleRateHz: SAMPLE_RATE, channels: 2 });
    expect(() => meter.push([new Float32Array(10)])).toThrow(RangeError);
    expect(() => meter.push([new Float32Array(10), new Float32Array(9)])).toThrow(RangeError);
  });

  it("keeps the receipt self-describing", () => {
    const result = analyzeLoudness(steadySine(-23, 4, { sampleRateHz: 44_100 }).channels, {
      sampleRateHz: 44_100,
    });
    expect(result.version).toBe("loudness.v1");
    expect(result.sampleRateHz).toBe(44_100);
    expect(result.channels).toBe(2);
    expect(result.durationMs).toBeCloseTo(4000, 6);
    expect(result.gating.absoluteGateLufs).toBe(-70);
    expect(result.gating.relativeGateLufs).toBeCloseTo(result.integratedLufs - 10, 0);
  });
});
