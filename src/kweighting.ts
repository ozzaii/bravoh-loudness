/**
 * K-frequency weighting — the two-stage filter at the heart of ITU-R BS.1770.
 *
 * Stage 1 is a high shelf that models the acoustic effect of the head; stage 2
 * is the RLB high-pass that discards rumble the ear barely weighs. BS.1770
 * tabulates both only at 48 kHz, so we derive them from the analog prototypes
 * with a bilinear transform and reproduce that table exactly (see
 * `test/kweighting.test.ts`) — which is what makes 44.1 kHz, 96 kHz and every
 * other rate correct rather than approximated.
 */

/** A direct-form biquad section, normalised so `a0 === 1`. */
export interface Biquad {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

/**
 * Analog prototype parameters for the BS.1770 pre-filter (high shelf). These
 * are the values that reproduce the standard's 48 kHz coefficient table; the
 * shelf's `Vb` exponent comes from the same derivation.
 */
const SHELF_F0_HZ = 1681.9744509555319;
const SHELF_GAIN_DB = 3.999843853973347;
const SHELF_Q = 0.7071752369554196;
const SHELF_VB_EXPONENT = 0.4996667741545416;

/** Analog prototype parameters for the BS.1770 RLB high-pass. */
const HIGHPASS_F0_HZ = 38.13547087602444;
const HIGHPASS_Q = 0.5003270373238773;

/** BS.1770's pre-filter (stage 1) for a given sample rate. */
export function designPreFilter(sampleRateHz: number): Biquad {
  assertSampleRate(sampleRateHz);
  const k = Math.tan((Math.PI * SHELF_F0_HZ) / sampleRateHz);
  const vh = 10 ** (SHELF_GAIN_DB / 20);
  const vb = vh ** SHELF_VB_EXPONENT;
  const denominator = 1 + k / SHELF_Q + k * k;
  return {
    b0: (vh + (vb * k) / SHELF_Q + k * k) / denominator,
    b1: (2 * (k * k - vh)) / denominator,
    b2: (vh - (vb * k) / SHELF_Q + k * k) / denominator,
    a1: (2 * (k * k - 1)) / denominator,
    a2: (1 - k / SHELF_Q + k * k) / denominator,
  };
}

/**
 * BS.1770's RLB high-pass (stage 2).
 *
 * The numerator stays `1, -2, 1` — *not* divided by the denominator. That is
 * how the standard tabulates it, it leaves a deliberate +0.043 dB of passband
 * gain, and the −0.691 LUFS offset was calibrated with it. Normalising the
 * numerator "correctly" makes every reading 0.043 LU quiet.
 */
export function designHighPass(sampleRateHz: number): Biquad {
  assertSampleRate(sampleRateHz);
  const k = Math.tan((Math.PI * HIGHPASS_F0_HZ) / sampleRateHz);
  const denominator = 1 + k / HIGHPASS_Q + k * k;
  return {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k * k - 1)) / denominator,
    a2: (1 - k / HIGHPASS_Q + k * k) / denominator,
  };
}

/** Both K-weighting stages, in application order. */
export function designKWeighting(sampleRateHz: number): [Biquad, Biquad] {
  return [designPreFilter(sampleRateHz), designHighPass(sampleRateHz)];
}

/** Mutable direct-form-I state for one biquad on one channel. */
export interface BiquadState {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export function createBiquadState(): BiquadState {
  return { x1: 0, x2: 0, y1: 0, y2: 0 };
}

/**
 * Filter `input` in place through `coefficients`, carrying `state` across
 * calls so a streaming meter can be fed in arbitrary chunks.
 */
export function filterBiquadInPlace(
  input: Float64Array,
  coefficients: Biquad,
  state: BiquadState,
): void {
  const { b0, b1, b2, a1, a2 } = coefficients;
  let { x1, x2, y1, y2 } = state;
  for (let i = 0; i < input.length; i += 1) {
    const x0 = input[i] as number;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    input[i] = y0;
  }
  state.x1 = x1;
  state.x2 = x2;
  state.y1 = y1;
  state.y2 = y2;
}

/** Magnitude response of a biquad at `frequencyHz`, in dB. */
export function biquadMagnitudeDb(
  coefficients: Biquad,
  frequencyHz: number,
  sampleRateHz: number,
): number {
  const w = (2 * Math.PI * frequencyHz) / sampleRateHz;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);
  const { b0, b1, b2, a1, a2 } = coefficients;
  const numeratorReal = b0 + b1 * cos1 + b2 * cos2;
  const numeratorImaginary = -(b1 * sin1 + b2 * sin2);
  const denominatorReal = 1 + a1 * cos1 + a2 * cos2;
  const denominatorImaginary = -(a1 * sin1 + a2 * sin2);
  const numerator = Math.hypot(numeratorReal, numeratorImaginary);
  const denominator = Math.hypot(denominatorReal, denominatorImaginary);
  return 20 * Math.log10(numerator / denominator);
}

/** Combined K-weighting response at `frequencyHz`, in dB. */
export function kWeightingMagnitudeDb(frequencyHz: number, sampleRateHz: number): number {
  const [preFilter, highPass] = designKWeighting(sampleRateHz);
  return (
    biquadMagnitudeDb(preFilter, frequencyHz, sampleRateHz) +
    biquadMagnitudeDb(highPass, frequencyHz, sampleRateHz)
  );
}

function assertSampleRate(sampleRateHz: number): void {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz < 3000 || sampleRateHz > 768_000) {
    throw new RangeError(`unsupported sample rate: ${sampleRateHz} Hz (expected 3000–768000)`);
  }
}
