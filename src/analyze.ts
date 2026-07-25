/** One-shot measurement for callers who already have the whole programme. */

import { LoudnessMeter, type MeterOptions } from "./meter.js";
import type { LoudnessResult } from "./types.js";

export interface AnalyzeOptions extends Omit<MeterOptions, "channels"> {
  /** Overridden by the number of channel arrays you pass. */
  readonly channels?: number;
}

/**
 * Measure planar audio in one call.
 *
 * ```ts
 * const result = analyzeLoudness([left, right], { sampleRateHz: 48000 });
 * // → { integratedLufs: -14.2, loudnessRangeLu: 6.1, truePeakDbtp: -0.8, … }
 * ```
 */
export function analyzeLoudness(
  channels: readonly ArrayLike<number>[],
  options: AnalyzeOptions,
): LoudnessResult {
  if (channels.length === 0) throw new RangeError("at least one channel is required");
  const meter = new LoudnessMeter({ ...options, channels: channels.length });
  // Chunked so a long programme never allocates a second copy of itself.
  const chunkFrames = Math.max(meter.subBlockFrames, 1 << 16);
  const frameCount = channels[0]?.length ?? 0;
  for (let offset = 0; offset < frameCount; offset += chunkFrames) {
    const take = Math.min(chunkFrames, frameCount - offset);
    meter.push(channels.map((channel) => sliceOf(channel, offset, take)));
  }
  return meter.result();
}

function sliceOf(channel: ArrayLike<number>, offset: number, length: number): ArrayLike<number> {
  if (ArrayBuffer.isView(channel) && "subarray" in channel) {
    return (channel as unknown as Float32Array).subarray(offset, offset + length);
  }
  const out = new Float64Array(length);
  for (let i = 0; i < length; i += 1) out[i] = channel[offset + i] as number;
  return out;
}
