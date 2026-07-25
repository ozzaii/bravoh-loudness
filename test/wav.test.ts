import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { decodeWav, encodeWav, loudnessFromWav } from "../src/wav.js";
import { steadySine } from "../src/ebu.js";

describe("WAV reader", () => {
  it("round-trips 16-bit PCM", () => {
    const { channels } = steadySine(-6, 0.25, { sampleRateHz: 44_100 });
    const decoded = decodeWav(encodeWav(channels, 44_100));
    expect(decoded.sampleRateHz).toBe(44_100);
    expect(decoded.channels).toHaveLength(2);
    expect(decoded.frameCount).toBe((channels[0] as Float32Array).length);
    for (let i = 0; i < decoded.frameCount; i += 1) {
      expect(decoded.channels[0]?.[i]).toBeCloseTo((channels[0] as Float32Array)[i] as number, 4);
    }
  });

  it("round-trips float32 exactly", () => {
    const { channels } = steadySine(-3, 0.1, { sampleRateHz: 48_000, channels: 1 });
    const decoded = decodeWav(encodeWav(channels, 48_000, { format: "float32" }));
    for (let i = 0; i < decoded.frameCount; i += 1) {
      expect(decoded.channels[0]?.[i]).toBe((channels[0] as Float32Array)[i]);
    }
  });

  it("rejects what it cannot read, loudly", () => {
    expect(() => decodeWav(new Uint8Array(4))).toThrow(TypeError);
    expect(() => decodeWav(new TextEncoder().encode("RIFF????WAVEnope"))).toThrow(TypeError);
  });

  it("measures a file end to end", () => {
    const bytes = readFileSync(join(import.meta.dirname, "fixtures", "intersample-clipper.wav"));
    const result = loudnessFromWav(bytes);
    expect(result.sampleRateHz).toBe(48_000);
    expect(result.channels).toBe(2);
    // The whole point of the fixture: the peaks live between the samples.
    expect(result.samplePeakDbfs).toBeCloseTo(-4.01, 1);
    expect(result.truePeakDbtp).toBeCloseTo(-1, 1);
    expect(result.truePeakDbtp - result.samplePeakDbfs).toBeGreaterThan(2.9);
  });

  it("reads a mono fixture and reports a real loudness range", () => {
    const bytes = readFileSync(join(import.meta.dirname, "fixtures", "programme-dynamic.wav"));
    const result = loudnessFromWav(bytes);
    expect(result.channels).toBe(1);
    expect(result.loudnessRangeLu).toBeGreaterThan(1);
    expect(result.gating.blocksUsed).toBeLessThan(result.gating.blocksTotal);
  });
});
