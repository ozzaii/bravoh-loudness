import { describe, expect, it } from "vitest";

import { analyzeLoudness } from "../src/analyze.js";
import { COMPLIANCE_CASES } from "../src/ebu.js";

/**
 * The EBU conformance suite. Signals are generated from the standards'
 * definitions (see `src/ebu.ts`), so this runs everywhere without fixtures.
 */
describe("EBU Tech 3341 / 3342 compliance", () => {
  for (const testCase of COMPLIANCE_CASES) {
    it(`${testCase.id}: ${testCase.description}`, () => {
      const programme = testCase.build();
      const result = analyzeLoudness(programme.channels, {
        sampleRateHz: programme.sampleRateHz,
        ...(programme.channelRoles ? { channelRoles: programme.channelRoles } : {}),
        truePeak: false,
      });

      const { integratedLufs, loudnessRangeLu, toleranceLu } = testCase.expected;
      if (integratedLufs !== undefined) {
        expect(Math.abs(result.integratedLufs - integratedLufs)).toBeLessThanOrEqual(toleranceLu);
      }
      if (loudnessRangeLu !== undefined) {
        expect(Math.abs(result.loudnessRangeLu - loudnessRangeLu)).toBeLessThanOrEqual(toleranceLu);
      }
    });
  }

  it("holds at 44.1 kHz as well as 48 kHz", () => {
    for (const testCase of COMPLIANCE_CASES) {
      if (testCase.expected.integratedLufs === undefined) continue;
      const programme = testCase.build(44_100);
      const result = analyzeLoudness(programme.channels, {
        sampleRateHz: programme.sampleRateHz,
        ...(programme.channelRoles ? { channelRoles: programme.channelRoles } : {}),
        truePeak: false,
      });
      expect(Math.abs(result.integratedLufs - testCase.expected.integratedLufs)).toBeLessThanOrEqual(
        testCase.expected.toleranceLu,
      );
    }
  });
});
