/** Public result shapes. Kept in one file so the receipt is easy to read. */

export const LOUDNESS_FORMAT_VERSION = "loudness.v1" as const;

/**
 * BS.1770 channel roles. `lfe` is measured but weighted zero — the standard
 * excludes it from loudness, and silently folding it in is a classic way to
 * read a bass-heavy mix a decibel hot.
 */
export type ChannelRole =
  | "left"
  | "right"
  | "centre"
  | "lfe"
  | "leftSurround"
  | "rightSurround"
  | "leftBack"
  | "rightBack";

export type ChannelLayoutName = "mono" | "stereo" | "5.1" | "7.1";

export interface GatingReport {
  /** Absolute gate, always −70 LUFS. */
  readonly absoluteGateLufs: number;
  /** Relative gate: 10 LU below the absolute-gated loudness. `null` if nothing survived. */
  readonly relativeGateLufs: number | null;
  /** 400 ms blocks that passed both gates. */
  readonly blocksUsed: number;
  /** 400 ms blocks the programme contains in total. */
  readonly blocksTotal: number;
}

export interface LoudnessResult {
  readonly version: typeof LOUDNESS_FORMAT_VERSION;
  /** Gated integrated loudness (BS.1770-4 §3). `-Infinity` for silence. */
  readonly integratedLufs: number;
  /** EBU Tech 3342 loudness range, in LU. `0` when the programme is too short. */
  readonly loudnessRangeLu: number;
  /** Loudest 400 ms window. */
  readonly momentaryMaxLufs: number;
  /** Loudest 3 s window. */
  readonly shortTermMaxLufs: number;
  /** Inter-sample peak, in dBTP (oversampled). */
  readonly truePeakDbtp: number;
  /** Plain sample peak, in dBFS — the number a DAW's meter shows. */
  readonly samplePeakDbfs: number;
  /** Crest factor: true peak above integrated loudness, in dB. */
  readonly crestDb: number;
  /** Per-channel true peak, in dBTP, in input order. */
  readonly channelTruePeaksDbtp: readonly number[];
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly frameCount: number;
  readonly durationMs: number;
  readonly gating: GatingReport;
}

export interface LoudnessTarget {
  /** Human-facing name, e.g. `"EBU R128"`. */
  readonly label: string;
  /** Programme loudness target, in LUFS. */
  readonly lufs: number;
  /** Maximum true peak allowed after normalisation, in dBTP. */
  readonly truePeakDbtp: number;
  /** Where the numbers come from — read it before trusting them. */
  readonly source: string;
}

export interface NormalizationPlan {
  readonly target: LoudnessTarget;
  /** Gain that lands the programme exactly on the loudness target, in dB. */
  readonly loudnessGainDb: number;
  /** Gain actually recommended once the true-peak ceiling is respected, in dB. */
  readonly gainDb: number;
  /** True peak after applying `gainDb`, in dBTP. */
  readonly resultingTruePeakDbtp: number;
  /** Loudness after applying `gainDb`, in LUFS. */
  readonly resultingLufs: number;
  /** True the ceiling forced `gainDb` below `loudnessGainDb`. */
  readonly peakLimited: boolean;
  /** How much peak reduction a limiter must absorb to still hit the target, in dB. */
  readonly limiterGainReductionDb: number;
  /** Plain-language summary of what to do. */
  readonly summary: string;
}
