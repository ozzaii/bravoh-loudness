/**
 * True-peak (inter-sample peak) detection by polyphase oversampling.
 *
 * A sample peak is only ever the highest *sample*; the analog waveform between
 * two samples routinely goes higher, and that is what clips a converter or a
 * lossy encoder. BS.1770-4 Annex 2 asks for at least 4× oversampling at 48 kHz
 * before the peak is read.
 *
 * We build the interpolator from a Kaiser-windowed sinc rather than shipping
 * the standard's tabulated 48-tap filter, so the same code is correct at every
 * sample rate. The reading is clamped from below by the plain sample peak — an
 * interpolated peak can never legitimately be lower than a sample it passes
 * through.
 */

export interface TruePeakOptions {
  /** Oversampling factor. Defaults to 4 below 96 kHz, 2 below 192 kHz, 1 above. */
  readonly oversampleFactor?: number;
  /**
   * Taps per polyphase branch. The default of 16 reads within ~0.02 dB up to
   * 18 kHz; BS.1770-4's own tabulated filter is 12. Raising it costs time
   * linearly and buys very little above 18 kHz — that ceiling is the 4× grid,
   * not the filter (pass `oversampleFactor: 8` if you need it).
   */
  readonly tapsPerPhase?: number;
}

/** BS.1770-4's oversampling factor for a given rate. */
export function defaultOversampleFactor(sampleRateHz: number): number {
  if (sampleRateHz < 96_000) return 4;
  if (sampleRateHz < 192_000) return 2;
  return 1;
}

function besselI0(x: number): number {
  // Series expansion; converges quickly for the β values used by windows.
  let sum = 1;
  let term = 1;
  const half = x / 2;
  for (let k = 1; k < 64; k += 1) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

function sinc(x: number): number {
  if (x === 0) return 1;
  const piX = Math.PI * x;
  return Math.sin(piX) / piX;
}

/** Kaiser shape parameter: flat to ~18 kHz, stopband down ~60 dB. */
const KAISER_BETA = 7;

/**
 * Kaiser-windowed sinc interpolator, split into `factor` polyphase branches
 * and normalised so each branch has unity DC gain.
 *
 * The sinc is centred on a tap index that is an exact multiple of `factor`, so
 * the whole filter delays by a whole number of input samples and branch 0 comes
 * out a pure impulse. Centring it "symmetrically" at `(totalTaps − 1) / 2`
 * instead leaves a fractional delay, which shifts the oversampled grid off the
 * waveform's crests: a half-Nyquist tone then reads 0.17 dB light no matter how
 * many taps you throw at it. That bug is easy to write and hard to see.
 */
export function designPolyphaseInterpolator(factor: number, tapsPerPhase: number): Float64Array[] {
  const totalTaps = factor * tapsPerPhase;
  const centre = factor * (tapsPerPhase >> 1);
  const halfWidth = centre + 0.5;
  const denominator = besselI0(KAISER_BETA);
  const prototype = new Float64Array(totalTaps);
  for (let n = 0; n < totalTaps; n += 1) {
    const ratio = (n - centre) / halfWidth;
    const window = besselI0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / denominator;
    prototype[n] = sinc((n - centre) / factor) * window;
  }

  const phases: Float64Array[] = [];
  for (let phase = 0; phase < factor; phase += 1) {
    const branch = new Float64Array(tapsPerPhase);
    let sum = 0;
    for (let k = 0; k < tapsPerPhase; k += 1) {
      const tap = prototype[phase + k * factor] as number;
      branch[k] = tap;
      sum += tap;
    }
    // Unity DC gain per branch: a constant signal must interpolate to itself.
    if (sum !== 0) for (let k = 0; k < tapsPerPhase; k += 1) branch[k] = (branch[k] as number) / sum;
    phases.push(branch);
  }
  return phases;
}

/**
 * Streaming single-channel true-peak detector.
 *
 * Chunks whose maximum can't possibly beat the running peak are skipped
 * without convolving — bounded by the branch's L1 norm, so the shortcut is
 * exact rather than a heuristic.
 */
export class TruePeakDetector {
  readonly oversampleFactor: number;
  readonly tapsPerPhase: number;

  private readonly phases: Float64Array[];
  private readonly l1Norm: number;
  private readonly history: Float64Array;
  private peak = 0;
  private samplePeak = 0;

  constructor(sampleRateHz: number, options: TruePeakOptions = {}) {
    this.oversampleFactor = options.oversampleFactor ?? defaultOversampleFactor(sampleRateHz);
    this.tapsPerPhase = options.tapsPerPhase ?? 16;
    if (!Number.isInteger(this.oversampleFactor) || this.oversampleFactor < 1) {
      throw new RangeError("oversampleFactor must be a positive integer");
    }
    if (!Number.isInteger(this.tapsPerPhase) || this.tapsPerPhase < 2) {
      throw new RangeError("tapsPerPhase must be an integer >= 2");
    }
    this.phases = designPolyphaseInterpolator(this.oversampleFactor, this.tapsPerPhase);
    let l1 = 0;
    for (const branch of this.phases) {
      let branchL1 = 0;
      for (const tap of branch) branchL1 += Math.abs(tap);
      l1 = Math.max(l1, branchL1);
    }
    this.l1Norm = l1;
    this.history = new Float64Array(this.tapsPerPhase);
  }

  push(samples: ArrayLike<number>): void {
    const length = samples.length;
    if (length === 0) return;

    let chunkPeak = 0;
    for (let i = 0; i < length; i += 1) {
      const magnitude = Math.abs(samples[i] as number);
      if (magnitude > chunkPeak) chunkPeak = magnitude;
    }
    if (chunkPeak > this.samplePeak) this.samplePeak = chunkPeak;

    if (this.oversampleFactor === 1) {
      if (chunkPeak > this.peak) this.peak = chunkPeak;
      return;
    }

    const history = this.history;
    const taps = this.tapsPerPhase;
    // Bound over the whole convolution window, including the carried history.
    let historyPeak = 0;
    for (let k = 0; k < taps; k += 1) {
      const magnitude = Math.abs(history[k] as number);
      if (magnitude > historyPeak) historyPeak = magnitude;
    }
    const bound = Math.max(chunkPeak, historyPeak) * this.l1Norm;

    if (bound <= this.peak) {
      // Cannot beat the running peak — still carry the tail into history.
      if (length >= taps) {
        for (let k = 0; k < taps; k += 1) history[k] = samples[length - taps + k] as number;
      } else {
        history.copyWithin(0, length);
        for (let k = 0; k < length; k += 1) history[taps - length + k] = samples[k] as number;
      }
      return;
    }

    const phases = this.phases;
    const factor = this.oversampleFactor;
    let peak = this.peak;
    for (let i = 0; i < length; i += 1) {
      // Slide the newest sample in; `history` holds the filter's input window.
      history.copyWithin(0, 1);
      history[taps - 1] = samples[i] as number;
      for (let phase = 0; phase < factor; phase += 1) {
        const branch = phases[phase] as Float64Array;
        let accumulator = 0;
        for (let k = 0; k < taps; k += 1) {
          accumulator += (branch[k] as number) * (history[taps - 1 - k] as number);
        }
        const magnitude = Math.abs(accumulator);
        if (magnitude > peak) peak = magnitude;
      }
    }
    this.peak = peak;
  }

  /** Linear true peak — never below the sample peak. */
  get linearPeak(): number {
    return Math.max(this.peak, this.samplePeak);
  }

  get linearSamplePeak(): number {
    return this.samplePeak;
  }

  reset(): void {
    this.peak = 0;
    this.samplePeak = 0;
    this.history.fill(0);
  }
}

/** Linear amplitude → dB, with a floor so silence reports `-Infinity` cleanly. */
export function linearToDb(value: number): number {
  if (value <= 0) return Number.NEGATIVE_INFINITY;
  return 20 * Math.log10(value);
}

export function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}
