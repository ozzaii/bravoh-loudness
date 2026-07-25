import { describe, expect, it } from "vitest";

import { analyzeLoudness } from "../src/analyze.js";
import { steadySine } from "../src/ebu.js";
import { TARGETS, applyGain, planGainFactor, planNormalization, resolveTarget } from "../src/targets.js";

describe("normalisation planning", () => {
  it("computes the gain that lands on the target", () => {
    const plan = planNormalization({ integratedLufs: -20, truePeakDbtp: -9 }, "streaming");
    expect(plan.loudnessGainDb).toBeCloseTo(6, 9);
    expect(plan.gainDb).toBeCloseTo(6, 9);
    expect(plan.resultingLufs).toBeCloseTo(-14, 9);
    expect(plan.resultingTruePeakDbtp).toBeCloseTo(-3, 9);
    expect(plan.peakLimited).toBe(false);
  });

  it("stops at the true-peak ceiling instead of quietly clipping", () => {
    // −18 LUFS with peaks already at −2 dBTP: reaching −14 needs +4 dB, but
    // only +1 dB fits under the −1 dBTP ceiling.
    const plan = planNormalization({ integratedLufs: -18, truePeakDbtp: -2 }, "streaming");
    expect(plan.loudnessGainDb).toBeCloseTo(4, 9);
    expect(plan.gainDb).toBeCloseTo(1, 9);
    expect(plan.peakLimited).toBe(true);
    expect(plan.limiterGainReductionDb).toBeCloseTo(3, 9);
    expect(plan.resultingTruePeakDbtp).toBeCloseTo(-1, 9);
    expect(plan.summary).toContain("limiter");
  });

  it("turns the gain down when a programme is too loud", () => {
    const plan = planNormalization({ integratedLufs: -8, truePeakDbtp: -0.2 }, "ebu-r128");
    expect(plan.gainDb).toBeCloseTo(-15, 9);
    expect(plan.peakLimited).toBe(false);
    expect(plan.resultingLufs).toBeCloseTo(-23, 9);
  });

  it("says nothing to do for silence rather than dividing by zero", () => {
    const plan = planNormalization(
      { integratedLufs: Number.NEGATIVE_INFINITY, truePeakDbtp: Number.NEGATIVE_INFINITY },
      "podcast",
    );
    expect(plan.gainDb).toBe(0);
    expect(plan.summary).toContain("silent");
  });

  it("accepts a custom target as well as a named one", () => {
    const custom = { label: "club", lufs: -9, truePeakDbtp: -0.3, source: "house style" };
    const plan = planNormalization({ integratedLufs: -14, truePeakDbtp: -8 }, custom);
    expect(plan.target.label).toBe("club");
    expect(plan.gainDb).toBeCloseTo(5, 9);
    expect(resolveTarget(custom)).toBe(custom);
    expect(() => resolveTarget("nope" as never)).toThrow(RangeError);
  });

  it("documents where every built-in target's numbers come from", () => {
    for (const target of Object.values(TARGETS)) {
      expect(target.source.length).toBeGreaterThan(20);
      expect(target.lufs).toBeLessThan(0);
      expect(target.truePeakDbtp).toBeLessThanOrEqual(0);
    }
  });

  it("actually hits the target when the plan's gain is applied", () => {
    const sampleRateHz = 48_000;
    const { channels } = steadySine(-30, 6, { sampleRateHz });
    const before = analyzeLoudness(channels, { sampleRateHz });
    const plan = planNormalization(before, "ebu-r128");
    expect(planGainFactor(plan)).toBeCloseTo(10 ** (plan.gainDb / 20), 12);

    applyGain(channels, plan.gainDb);
    const after = analyzeLoudness(channels, { sampleRateHz });
    expect(after.integratedLufs).toBeCloseTo(-23, 1);
    expect(after.truePeakDbtp).toBeLessThanOrEqual(-1 + 1e-6);
  });
});
