/**
 * The EBU compliance signals, as code.
 *
 * EBU Tech 3341 and Tech 3342 define test programmes a conforming loudness
 * meter must land on within a stated tolerance. They are pure tones and level
 * steps, so they can be *generated* rather than downloaded — which means the
 * whole conformance suite runs in-process, at any sample rate, with nothing
 * committed to the repo.
 *
 * These are exported because they are useful to anyone testing a meter, not
 * just to us. The expected values below are the standards'; the tolerances are
 * the standards' too.
 */

import type { ChannelRole } from "./types.js";

export interface LevelSegment {
  readonly seconds: number;
  /** Sine peak level in dBFS, or `null` for silence. */
  readonly peakDbfs: number | null;
}

export interface GeneratedProgramme {
  readonly channels: Float32Array[];
  readonly sampleRateHz: number;
  readonly channelRoles?: readonly ChannelRole[];
}

/**
 * A continuous sine at `frequencyHz` whose level steps through `segments`.
 * Phase runs unbroken across steps, so the only thing that changes is level.
 */
export function levelSteppedSine(
  segments: readonly LevelSegment[],
  options: { sampleRateHz?: number; frequencyHz?: number; channels?: number } = {},
): GeneratedProgramme {
  const sampleRateHz = options.sampleRateHz ?? 48_000;
  const frequencyHz = options.frequencyHz ?? 1000;
  const channelCount = options.channels ?? 2;
  const totalFrames = segments.reduce(
    (frames, segment) => frames + Math.round(segment.seconds * sampleRateHz),
    0,
  );

  const mono = new Float32Array(totalFrames);
  const step = (2 * Math.PI * frequencyHz) / sampleRateHz;
  let frame = 0;
  for (const segment of segments) {
    const frames = Math.round(segment.seconds * sampleRateHz);
    const amplitude = segment.peakDbfs === null ? 0 : 10 ** (segment.peakDbfs / 20);
    for (let i = 0; i < frames; i += 1, frame += 1) {
      mono[frame] = amplitude * Math.sin(step * frame);
    }
  }

  const channels = Array.from({ length: channelCount }, () => mono.slice());
  return { channels, sampleRateHz };
}

/** A steady sine of one level — the shape most of the 3341 cases use. */
export function steadySine(
  peakDbfs: number,
  seconds: number,
  options: { sampleRateHz?: number; frequencyHz?: number; channels?: number } = {},
): GeneratedProgramme {
  return levelSteppedSine([{ seconds, peakDbfs }], options);
}

export interface ComplianceCase {
  readonly id: string;
  readonly standard: "EBU Tech 3341" | "EBU Tech 3342";
  readonly description: string;
  /** Expected reading, and the tolerance the standard allows. */
  readonly expected: {
    readonly integratedLufs?: number;
    readonly loudnessRangeLu?: number;
    readonly toleranceLu: number;
  };
  build(sampleRateHz?: number): GeneratedProgramme;
}

const FIVE_ONE: ChannelRole[] = [
  "left",
  "right",
  "centre",
  "lfe",
  "leftSurround",
  "rightSurround",
];

/**
 * EBU Tech 3341 integrated-loudness cases 1–6 and Tech 3342 loudness-range
 * cases 1–2. Every case here is one this package is tested against; nothing is
 * listed that isn't checked (see `test/compliance.test.ts`).
 */
export const COMPLIANCE_CASES: readonly ComplianceCase[] = [
  {
    id: "3341-1",
    standard: "EBU Tech 3341",
    description: "stereo 1 kHz sine at −23 dBFS, 20 s",
    expected: { integratedLufs: -23, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) => steadySine(-23, 20, { sampleRateHz }),
  },
  {
    id: "3341-2",
    standard: "EBU Tech 3341",
    description: "stereo 1 kHz sine at −33 dBFS, 20 s",
    expected: { integratedLufs: -33, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) => steadySine(-33, 20, { sampleRateHz }),
  },
  {
    id: "3341-3",
    standard: "EBU Tech 3341",
    description: "−36 dBFS 10 s, −23 dBFS 60 s, −36 dBFS 10 s (relative gate keeps the loud part)",
    expected: { integratedLufs: -23, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) =>
      levelSteppedSine(
        [
          { seconds: 10, peakDbfs: -36 },
          { seconds: 60, peakDbfs: -23 },
          { seconds: 10, peakDbfs: -36 },
        ],
        { sampleRateHz },
      ),
  },
  {
    id: "3341-4",
    standard: "EBU Tech 3341",
    description: "−72 dBFS 10 s, −23 dBFS 60 s, −72 dBFS 10 s (absolute gate drops the quiet part)",
    expected: { integratedLufs: -23, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) =>
      levelSteppedSine(
        [
          { seconds: 10, peakDbfs: -72 },
          { seconds: 60, peakDbfs: -23 },
          { seconds: 10, peakDbfs: -72 },
        ],
        { sampleRateHz },
      ),
  },
  {
    id: "3341-5",
    standard: "EBU Tech 3341",
    description: "−26 dBFS 20 s, −20 dBFS 20.1 s, −26 dBFS 20 s",
    expected: { integratedLufs: -23, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) =>
      levelSteppedSine(
        [
          { seconds: 20, peakDbfs: -26 },
          { seconds: 20.1, peakDbfs: -20 },
          { seconds: 20, peakDbfs: -26 },
        ],
        { sampleRateHz },
      ),
  },
  {
    id: "3341-6",
    standard: "EBU Tech 3341",
    description: "5.1: L/R −28 dBFS, C −24 dBFS, LFE silent, Ls/Rs −30 dBFS (surround weighting)",
    expected: { integratedLufs: -23, toleranceLu: 0.1 },
    build: (sampleRateHz = 48_000) => {
      const levels = [-28, -28, -24, null, -30, -30] as const;
      const channels = levels.map((peakDbfs) => {
        const programme = levelSteppedSine([{ seconds: 20, peakDbfs }], {
          sampleRateHz,
          channels: 1,
        });
        return programme.channels[0] as Float32Array;
      });
      return { channels, sampleRateHz, channelRoles: FIVE_ONE };
    },
  },
  {
    id: "3342-1",
    standard: "EBU Tech 3342",
    description: "20 s at −20 LUFS then 20 s at −30 LUFS → 10 LU of range",
    expected: { loudnessRangeLu: 10, toleranceLu: 1 },
    build: (sampleRateHz = 48_000) =>
      levelSteppedSine(
        [
          { seconds: 20, peakDbfs: -20 },
          { seconds: 20, peakDbfs: -30 },
        ],
        { sampleRateHz },
      ),
  },
  {
    id: "3342-2",
    standard: "EBU Tech 3342",
    description: "20 s at −20 LUFS then 20 s at −15 LUFS → 5 LU of range",
    expected: { loudnessRangeLu: 5, toleranceLu: 1 },
    build: (sampleRateHz = 48_000) =>
      levelSteppedSine(
        [
          { seconds: 20, peakDbfs: -20 },
          { seconds: 20, peakDbfs: -15 },
        ],
        { sampleRateHz },
      ),
  },
];
