/**
 * The meter: K-weighting, gated integrated loudness, momentary/short-term
 * windows, loudness range and true peak — fed incrementally.
 *
 * Everything is derived from 100 ms sub-blocks. A 400 ms momentary block is
 * four of them and a 3 s short-term window is thirty, which is exactly the 75 %
 * overlap BS.1770 asks for and the 10 Hz measurement rate EBU Tech 3342 wants,
 * with one number stored per 100 ms instead of a copy of the audio.
 */

import { resolveWeights } from "./channels.js";
import {
  createBiquadState,
  designKWeighting,
  filterBiquadInPlace,
  type BiquadState,
  type Biquad,
} from "./kweighting.js";
import { TruePeakDetector, linearToDb, type TruePeakOptions } from "./truepeak.js";
import {
  LOUDNESS_FORMAT_VERSION,
  type ChannelLayoutName,
  type ChannelRole,
  type LoudnessResult,
} from "./types.js";

/** The calibration offset in BS.1770's loudness equation. */
export const LOUDNESS_OFFSET_DB = -0.691;
/** Absolute gate, BS.1770-4 §3. */
export const ABSOLUTE_GATE_LUFS = -70;
/** Relative gate below the absolute-gated loudness, BS.1770-4 §3. */
export const RELATIVE_GATE_LU = -10;
/** Relative gate used for loudness range, EBU Tech 3342. */
export const LRA_RELATIVE_GATE_LU = -20;

const SUB_BLOCKS_PER_MOMENTARY = 4; // 400 ms
const SUB_BLOCKS_PER_SHORT_TERM = 30; // 3 s

export interface MeterOptions {
  readonly sampleRateHz: number;
  /** Channel count. Defaults to 2. */
  readonly channels?: number;
  /** Explicit per-channel roles — required for anything but mono/stereo/5.1/7.1. */
  readonly channelRoles?: readonly ChannelRole[];
  /** Named layout, as a shorthand for `channelRoles`. */
  readonly layout?: ChannelLayoutName;
  /** True-peak measurement. `false` skips the oversampling entirely. */
  readonly truePeak?: boolean | TruePeakOptions;
}

/**
 * A streaming BS.1770-4 / EBU R128 meter.
 *
 * ```ts
 * const meter = new LoudnessMeter({ sampleRateHz: 48000, channels: 2 });
 * meter.push([left, right]);         // as many times as you like
 * meter.integratedLufs;              // -14.2
 * ```
 */
export class LoudnessMeter {
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly channelWeights: readonly number[];
  readonly subBlockFrames: number;

  private readonly preFilter: Biquad;
  private readonly highPass: Biquad;
  private readonly preFilterStates: BiquadState[];
  private readonly highPassStates: BiquadState[];
  private readonly truePeakDetectors: TruePeakDetector[] | null;
  private readonly scratch: Float64Array[];

  /** Σ_j G_j · Σ x² for each completed 100 ms sub-block. */
  private readonly subBlockSums: number[] = [];
  private readonly pendingSums: Float64Array;
  private pendingFrames = 0;

  private momentaryPowers: number[] = [];
  private shortTermPowers: number[] = [];
  private runningMomentary = 0;
  private runningShortTerm = 0;
  private totalFrames = 0;
  private channelSamplePeaks: Float64Array;

  constructor(options: MeterOptions) {
    const { sampleRateHz } = options;
    this.channels = options.channels ?? 2;
    if (!Number.isInteger(this.channels) || this.channels < 1) {
      throw new RangeError("channels must be a positive integer");
    }
    this.sampleRateHz = sampleRateHz;
    this.channelWeights = resolveWeights(this.channels, {
      ...(options.channelRoles ? { channelRoles: options.channelRoles } : {}),
      ...(options.layout ? { layout: options.layout } : {}),
    });
    this.subBlockFrames = Math.max(1, Math.round(sampleRateHz / 10));

    const [preFilter, highPass] = designKWeighting(sampleRateHz);
    this.preFilter = preFilter;
    this.highPass = highPass;
    this.preFilterStates = Array.from({ length: this.channels }, createBiquadState);
    this.highPassStates = Array.from({ length: this.channels }, createBiquadState);
    this.scratch = Array.from({ length: this.channels }, () => new Float64Array(0));
    this.pendingSums = new Float64Array(this.channels);
    this.channelSamplePeaks = new Float64Array(this.channels);

    const truePeak = options.truePeak ?? true;
    this.truePeakDetectors =
      truePeak === false
        ? null
        : Array.from(
            { length: this.channels },
            () => new TruePeakDetector(sampleRateHz, truePeak === true ? {} : truePeak),
          );
  }

  /** Feed one block of planar (per-channel) samples. */
  push(channels: readonly ArrayLike<number>[]): void {
    if (channels.length !== this.channels) {
      throw new RangeError(`expected ${this.channels} channels, received ${channels.length}`);
    }
    const frameCount = channels[0]?.length ?? 0;
    for (const channel of channels) {
      if (channel.length !== frameCount) {
        throw new RangeError("all channels must contain the same number of frames");
      }
    }
    if (frameCount === 0) return;

    for (let channel = 0; channel < this.channels; channel += 1) {
      const source = channels[channel] as ArrayLike<number>;
      const buffer = this.ensureScratch(channel, frameCount);
      for (let i = 0; i < frameCount; i += 1) buffer[i] = source[i] as number;
      this.truePeakDetectors?.[channel]?.push(buffer);
      let peak = this.channelSamplePeaks[channel] as number;
      for (let i = 0; i < frameCount; i += 1) {
        const magnitude = Math.abs(buffer[i] as number);
        if (magnitude > peak) peak = magnitude;
      }
      this.channelSamplePeaks[channel] = peak;
      filterBiquadInPlace(buffer, this.preFilter, this.preFilterStates[channel] as BiquadState);
      filterBiquadInPlace(buffer, this.highPass, this.highPassStates[channel] as BiquadState);
    }

    this.accumulate(frameCount);
    this.totalFrames += frameCount;
  }

  /** Feed interleaved samples (`L R L R …`), the shape most decoders hand back. */
  pushInterleaved(samples: ArrayLike<number>): void {
    const frameCount = Math.floor(samples.length / this.channels);
    if (frameCount === 0) return;
    const planar: Float64Array[] = [];
    for (let channel = 0; channel < this.channels; channel += 1) {
      const buffer = new Float64Array(frameCount);
      for (let frame = 0; frame < frameCount; frame += 1) {
        buffer[frame] = samples[frame * this.channels + channel] as number;
      }
      planar.push(buffer);
    }
    this.push(planar);
  }

  private ensureScratch(channel: number, frameCount: number): Float64Array {
    let buffer = this.scratch[channel] as Float64Array;
    if (buffer.length < frameCount) {
      buffer = new Float64Array(frameCount);
      this.scratch[channel] = buffer;
    }
    return buffer.length === frameCount ? buffer : buffer.subarray(0, frameCount);
  }

  /** Roll the filtered scratch buffers into 100 ms sub-block energies. */
  private accumulate(frameCount: number): void {
    let offset = 0;
    while (offset < frameCount) {
      const take = Math.min(this.subBlockFrames - this.pendingFrames, frameCount - offset);
      for (let channel = 0; channel < this.channels; channel += 1) {
        const buffer = this.scratch[channel] as Float64Array;
        let sum = 0;
        for (let i = offset; i < offset + take; i += 1) {
          const value = buffer[i] as number;
          sum += value * value;
        }
        this.pendingSums[channel] = (this.pendingSums[channel] as number) + sum;
      }
      this.pendingFrames += take;
      offset += take;
      if (this.pendingFrames === this.subBlockFrames) this.closeSubBlock();
    }
  }

  private closeSubBlock(): void {
    let weighted = 0;
    for (let channel = 0; channel < this.channels; channel += 1) {
      weighted += (this.channelWeights[channel] as number) * (this.pendingSums[channel] as number);
      this.pendingSums[channel] = 0;
    }
    this.pendingFrames = 0;

    this.subBlockSums.push(weighted);
    this.runningMomentary += weighted;
    this.runningShortTerm += weighted;

    const count = this.subBlockSums.length;
    if (count > SUB_BLOCKS_PER_MOMENTARY) {
      this.runningMomentary -= this.subBlockSums[count - 1 - SUB_BLOCKS_PER_MOMENTARY] as number;
    }
    if (count > SUB_BLOCKS_PER_SHORT_TERM) {
      this.runningShortTerm -= this.subBlockSums[count - 1 - SUB_BLOCKS_PER_SHORT_TERM] as number;
    }
    if (count >= SUB_BLOCKS_PER_MOMENTARY) {
      this.momentaryPowers.push(
        this.runningMomentary / (SUB_BLOCKS_PER_MOMENTARY * this.subBlockFrames),
      );
    }
    if (count >= SUB_BLOCKS_PER_SHORT_TERM) {
      this.shortTermPowers.push(
        this.runningShortTerm / (SUB_BLOCKS_PER_SHORT_TERM * this.subBlockFrames),
      );
    }
  }

  /** Loudness of the most recent complete 400 ms block. */
  get momentaryLufs(): number {
    const last = this.momentaryPowers.at(-1);
    return last === undefined ? Number.NEGATIVE_INFINITY : powerToLufs(last);
  }

  /** Loudness of the most recent complete 3 s window. */
  get shortTermLufs(): number {
    const last = this.shortTermPowers.at(-1);
    return last === undefined ? Number.NEGATIVE_INFINITY : powerToLufs(last);
  }

  get momentaryMaxLufs(): number {
    return powerToLufs(maxOf(this.momentaryPowers));
  }

  get shortTermMaxLufs(): number {
    return powerToLufs(maxOf(this.shortTermPowers));
  }

  /** Gated integrated loudness over everything pushed so far. */
  get integratedLufs(): number {
    return this.gatedIntegrated().lufs;
  }

  /** EBU Tech 3342 loudness range, in LU. */
  get loudnessRangeLu(): number {
    const values = this.shortTermPowers;
    if (values.length < 2) return 0;
    const aboveAbsolute = values.filter((power) => powerToLufs(power) > ABSOLUTE_GATE_LUFS);
    if (aboveAbsolute.length < 2) return 0;
    const relativeGate = powerToLufs(mean(aboveAbsolute)) + LRA_RELATIVE_GATE_LU;
    const gated = aboveAbsolute
      .map(powerToLufs)
      .filter((lufs) => lufs >= relativeGate)
      .sort((a, b) => a - b);
    if (gated.length < 2) return 0;
    return percentile(gated, 0.95) - percentile(gated, 0.1);
  }

  get truePeakDbtp(): number {
    if (!this.truePeakDetectors) return Number.NaN;
    let peak = 0;
    for (const detector of this.truePeakDetectors) peak = Math.max(peak, detector.linearPeak);
    return linearToDb(peak);
  }

  get samplePeakDbfs(): number {
    let peak = 0;
    for (const value of this.channelSamplePeaks) peak = Math.max(peak, value);
    return linearToDb(peak);
  }

  get channelTruePeaksDbtp(): number[] {
    if (!this.truePeakDetectors) {
      return Array.from(this.channelSamplePeaks, (value) => linearToDb(value));
    }
    return this.truePeakDetectors.map((detector) => linearToDb(detector.linearPeak));
  }

  get frameCount(): number {
    return this.totalFrames;
  }

  /** Everything the meter knows, as one self-describing receipt. */
  result(): LoudnessResult {
    const { lufs, blocksUsed, relativeGateLufs } = this.gatedIntegrated();
    const truePeakDbtp = this.truePeakDbtp;
    return {
      version: LOUDNESS_FORMAT_VERSION,
      integratedLufs: lufs,
      loudnessRangeLu: this.loudnessRangeLu,
      momentaryMaxLufs: this.momentaryMaxLufs,
      shortTermMaxLufs: this.shortTermMaxLufs,
      truePeakDbtp,
      samplePeakDbfs: this.samplePeakDbfs,
      crestDb: Number.isFinite(truePeakDbtp) && Number.isFinite(lufs) ? truePeakDbtp - lufs : NaN,
      channelTruePeaksDbtp: this.channelTruePeaksDbtp,
      sampleRateHz: this.sampleRateHz,
      channels: this.channels,
      frameCount: this.totalFrames,
      durationMs: (this.totalFrames / this.sampleRateHz) * 1000,
      gating: {
        absoluteGateLufs: ABSOLUTE_GATE_LUFS,
        relativeGateLufs,
        blocksUsed,
        blocksTotal: this.momentaryPowers.length,
      },
    };
  }

  reset(): void {
    this.subBlockSums.length = 0;
    this.pendingSums.fill(0);
    this.pendingFrames = 0;
    this.momentaryPowers = [];
    this.shortTermPowers = [];
    this.runningMomentary = 0;
    this.runningShortTerm = 0;
    this.totalFrames = 0;
    this.channelSamplePeaks = new Float64Array(this.channels);
    for (let channel = 0; channel < this.channels; channel += 1) {
      this.preFilterStates[channel] = createBiquadState();
      this.highPassStates[channel] = createBiquadState();
      this.truePeakDetectors?.[channel]?.reset();
    }
  }

  private gatedIntegrated(): {
    lufs: number;
    blocksUsed: number;
    relativeGateLufs: number | null;
  } {
    const powers = this.momentaryPowers;
    if (powers.length === 0) {
      return { lufs: Number.NEGATIVE_INFINITY, blocksUsed: 0, relativeGateLufs: null };
    }
    const aboveAbsolute = powers.filter((power) => powerToLufs(power) > ABSOLUTE_GATE_LUFS);
    if (aboveAbsolute.length === 0) {
      return { lufs: Number.NEGATIVE_INFINITY, blocksUsed: 0, relativeGateLufs: null };
    }
    const relativeGateLufs = powerToLufs(mean(aboveAbsolute)) + RELATIVE_GATE_LU;
    const gated = aboveAbsolute.filter((power) => powerToLufs(power) > relativeGateLufs);
    if (gated.length === 0) {
      return { lufs: Number.NEGATIVE_INFINITY, blocksUsed: 0, relativeGateLufs };
    }
    return { lufs: powerToLufs(mean(gated)), blocksUsed: gated.length, relativeGateLufs };
  }
}

/** BS.1770's loudness equation: `−0.691 + 10·log₁₀(Σ G_j · z_j)`. */
export function powerToLufs(power: number): number {
  if (!(power > 0)) return Number.NEGATIVE_INFINITY;
  return LOUDNESS_OFFSET_DB + 10 * Math.log10(power);
}

function maxOf(values: readonly number[]): number {
  let max = 0;
  for (const value of values) if (value > max) max = value;
  return max;
}

function mean(values: readonly number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** Nearest-rank percentile over an ascending array — the Tech 3342 convention. */
function percentile(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] as number;
}
