import { describe, expect, it } from "vitest";

import {
  biquadMagnitudeDb,
  designHighPass,
  designPreFilter,
  kWeightingMagnitudeDb,
} from "../src/kweighting.js";

/**
 * BS.1770-4 tabulates the K-weighting coefficients at 48 kHz only. If our
 * bilinear derivation reproduces that table exactly, every other sample rate
 * follows from the same analog prototype.
 */
const ITU_48K_PRE_FILTER = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};

const ITU_48K_HIGH_PASS = {
  b0: 1,
  b1: -2,
  b2: 1,
  a1: -1.99004745483398,
  a2: 0.99007225036621,
};

describe("K-weighting", () => {
  it("reproduces the BS.1770-4 pre-filter table at 48 kHz", () => {
    const designed = designPreFilter(48_000);
    for (const key of ["b0", "b1", "b2", "a1", "a2"] as const) {
      expect(designed[key]).toBeCloseTo(ITU_48K_PRE_FILTER[key], 10);
    }
  });

  it("reproduces the BS.1770-4 RLB high-pass table at 48 kHz", () => {
    const designed = designHighPass(48_000);
    for (const key of ["b0", "b1", "b2", "a1", "a2"] as const) {
      expect(designed[key]).toBeCloseTo(ITU_48K_HIGH_PASS[key], 10);
    }
  });

  it("weighs 1 kHz at ≈ +0.70 dB, which the −0.691 offset all but cancels", () => {
    // The residue is under 0.01 dB, which is why a stereo 1 kHz sine at
    // −23 dBFS reads −23 LUFS: the +3.01 dB of channel summation, the K-weight
    // and the offset land on the peak level of the tone.
    expect(kWeightingMagnitudeDb(1000, 48_000)).toBeCloseTo(0.698, 2);
    expect(Math.abs(kWeightingMagnitudeDb(1000, 48_000) - 0.691)).toBeLessThan(0.01);
  });

  it("keeps the same shape at every sample rate", () => {
    for (const rate of [44_100, 96_000, 192_000]) {
      // Bilinear warping moves this by hundredths of a dB, not tenths.
      expect(Math.abs(kWeightingMagnitudeDb(1000, rate) - 0.698)).toBeLessThan(0.03);
      // High shelf: ~+4 dB well above the corner.
      expect(kWeightingMagnitudeDb(10_000, rate)).toBeCloseTo(4.0, 1);
      // RLB high-pass: heavy attenuation at rumble frequencies.
      expect(kWeightingMagnitudeDb(20, rate)).toBeLessThan(-8);
    }
  });

  it("leaves the deliberate +0.043 dB of passband gain in the RLB stage", () => {
    // The standard's numerator is 1, −2, 1 — not normalised by the denominator.
    // Normalising it (the "obvious" fix) makes every reading 0.043 LU quiet.
    expect(biquadMagnitudeDb(designHighPass(48_000), 20_000, 48_000)).toBeCloseTo(0.0433, 3);
    expect(biquadMagnitudeDb(designHighPass(48_000), 1000, 48_000)).toBeCloseTo(0.0307, 3);
  });

  it("rejects sample rates outside the supported range", () => {
    expect(() => designPreFilter(0)).toThrow(RangeError);
    expect(() => designPreFilter(1e9)).toThrow(RangeError);
  });
});
