/**
 * Delivery targets and what to do about them.
 *
 * Broadcast numbers come from published standards and don't move. Streaming
 * numbers are platform conventions that *do* move, so every entry carries its
 * source and you can pass your own target instead — see `README.md`.
 */

import { dbToLinear, linearToDb } from "./truepeak.js";
import type { LoudnessResult, LoudnessTarget, NormalizationPlan } from "./types.js";

export const TARGETS = {
  /** EBU R128 — European broadcast. */
  "ebu-r128": {
    label: "EBU R128",
    lufs: -23,
    truePeakDbtp: -1,
    source: "EBU R128 (2020): programme loudness −23 LUFS, max true peak −1 dBTP",
  },
  /** ATSC A/85 — North American broadcast. */
  "atsc-a85": {
    label: "ATSC A/85",
    lufs: -24,
    truePeakDbtp: -2,
    source: "ATSC A/85: anchor loudness −24 LKFS, max true peak −2 dBTP",
  },
  /** The de-facto music-streaming normalisation point. */
  streaming: {
    label: "Streaming (music)",
    lufs: -14,
    truePeakDbtp: -1,
    source: "Common playback-normalisation target across music streaming services",
  },
  /** Apple Music's Sound Check reference. */
  "apple-music": {
    label: "Apple Music",
    lufs: -16,
    truePeakDbtp: -1,
    source: "Apple Digital Masters guidance: −16 LUFS reference, −1 dBTP ceiling",
  },
  /** Spoken-word delivery. */
  podcast: {
    label: "Podcast",
    lufs: -16,
    truePeakDbtp: -1,
    source: "AES TD1004 recommends −16 LUFS for stereo podcast delivery",
  },
} as const satisfies Record<string, LoudnessTarget>;

export type TargetName = keyof typeof TARGETS;

export function resolveTarget(target: TargetName | LoudnessTarget): LoudnessTarget {
  if (typeof target === "string") {
    const found = TARGETS[target];
    if (!found) throw new RangeError(`unknown target: ${target}`);
    return found;
  }
  return target;
}

/**
 * What it would take to hit a target.
 *
 * Naive normalisation multiplies until the loudness matches and lets the peaks
 * land where they land — which is how a −14 LUFS master arrives at the encoder
 * clipping. This returns both numbers: the gain the loudness asks for, and the
 * gain you can actually apply without breaching the true-peak ceiling, plus the
 * gain reduction a limiter would have to absorb to get the rest of the way.
 */
export function planNormalization(
  result: Pick<LoudnessResult, "integratedLufs" | "truePeakDbtp">,
  target: TargetName | LoudnessTarget = "streaming",
): NormalizationPlan {
  const resolved = resolveTarget(target);
  const { integratedLufs, truePeakDbtp } = result;

  if (!Number.isFinite(integratedLufs)) {
    return {
      target: resolved,
      loudnessGainDb: 0,
      gainDb: 0,
      resultingTruePeakDbtp: truePeakDbtp,
      resultingLufs: integratedLufs,
      peakLimited: false,
      limiterGainReductionDb: 0,
      summary: "programme is silent — nothing to normalise",
    };
  }

  const loudnessGainDb = resolved.lufs - integratedLufs;
  const peakHeadroomDb = Number.isFinite(truePeakDbtp)
    ? resolved.truePeakDbtp - truePeakDbtp
    : Number.POSITIVE_INFINITY;
  const gainDb = Math.min(loudnessGainDb, peakHeadroomDb);
  const peakLimited = gainDb < loudnessGainDb - 1e-9;
  const limiterGainReductionDb = peakLimited ? loudnessGainDb - gainDb : 0;

  return {
    target: resolved,
    loudnessGainDb,
    gainDb,
    resultingTruePeakDbtp: truePeakDbtp + gainDb,
    resultingLufs: integratedLufs + gainDb,
    peakLimited,
    limiterGainReductionDb,
    summary: peakLimited
      ? `apply ${formatDb(gainDb)} to reach ${resolved.truePeakDbtp} dBTP; ` +
        `${formatDb(limiterGainReductionDb)} more needs a limiter to hit ${resolved.lufs} LUFS`
      : `apply ${formatDb(gainDb)} — lands on ${resolved.lufs} LUFS at ` +
        `${(truePeakDbtp + gainDb).toFixed(1)} dBTP`,
  };
}

/** Linear gain factor for a plan, ready to multiply into samples. */
export function planGainFactor(plan: NormalizationPlan): number {
  return dbToLinear(plan.gainDb);
}

/** Apply a plan's gain to planar audio, in place. Peaks above the ceiling are left alone. */
export function applyGain(channels: readonly Float32Array[], gainDb: number): void {
  const factor = dbToLinear(gainDb);
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i += 1) channel[i] = (channel[i] as number) * factor;
  }
}

export { linearToDb, dbToLinear };

function formatDb(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)} dB`;
}
