/**
 * bravoh-loudness — ITU-R BS.1770-4 / EBU R128 loudness measurement,
 * in pure TypeScript with no runtime dependencies.
 *
 * @packageDocumentation
 */

export { analyzeLoudness, type AnalyzeOptions } from "./analyze.js";
export {
  ABSOLUTE_GATE_LUFS,
  LOUDNESS_OFFSET_DB,
  LRA_RELATIVE_GATE_LU,
  LoudnessMeter,
  RELATIVE_GATE_LU,
  powerToLufs,
  type MeterOptions,
} from "./meter.js";
export {
  CHANNEL_LAYOUTS,
  CHANNEL_WEIGHTS,
  defaultRolesFor,
  resolveWeights,
  weightsFor,
} from "./channels.js";
export {
  biquadMagnitudeDb,
  designHighPass,
  designKWeighting,
  designPreFilter,
  kWeightingMagnitudeDb,
  type Biquad,
} from "./kweighting.js";
export {
  TruePeakDetector,
  dbToLinear,
  defaultOversampleFactor,
  designPolyphaseInterpolator,
  linearToDb,
  type TruePeakOptions,
} from "./truepeak.js";
export {
  TARGETS,
  applyGain,
  planGainFactor,
  planNormalization,
  resolveTarget,
  type TargetName,
} from "./targets.js";
export { decodeWav, encodeWav, loudnessFromWav, type DecodedWav } from "./wav.js";
export {
  COMPLIANCE_CASES,
  levelSteppedSine,
  steadySine,
  type ComplianceCase,
  type GeneratedProgramme,
  type LevelSegment,
} from "./ebu.js";
export {
  LOUDNESS_FORMAT_VERSION,
  type ChannelLayoutName,
  type ChannelRole,
  type GatingReport,
  type LoudnessResult,
  type LoudnessTarget,
  type NormalizationPlan,
} from "./types.js";
