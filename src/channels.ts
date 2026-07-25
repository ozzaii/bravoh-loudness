/**
 * Channel roles and their BS.1770 weights.
 *
 * Front channels count fully, surrounds get +1.5 dB (a factor of 1.41 in the
 * power sum), and the LFE is excluded outright.
 */

import type { ChannelLayoutName, ChannelRole } from "./types.js";

export const CHANNEL_WEIGHTS: Readonly<Record<ChannelRole, number>> = Object.freeze({
  left: 1,
  right: 1,
  centre: 1,
  lfe: 0,
  leftSurround: 1.41,
  rightSurround: 1.41,
  leftBack: 1.41,
  rightBack: 1.41,
});

/** Standard channel orders, matching the usual WAV/interleaved conventions. */
export const CHANNEL_LAYOUTS: Readonly<Record<ChannelLayoutName, readonly ChannelRole[]>> =
  Object.freeze({
    mono: ["centre"],
    stereo: ["left", "right"],
    "5.1": ["left", "right", "centre", "lfe", "leftSurround", "rightSurround"],
    "7.1": [
      "left",
      "right",
      "centre",
      "lfe",
      "leftSurround",
      "rightSurround",
      "leftBack",
      "rightBack",
    ],
  });

/**
 * Best-effort layout for a bare channel count. Anything above 8 channels — or
 * any film-style order that isn't L R C LFE Ls Rs — should pass explicit roles
 * instead; guessing there is how surrounds end up weighted like fronts.
 */
export function defaultRolesFor(channelCount: number): ChannelRole[] {
  if (channelCount === 1) return [...CHANNEL_LAYOUTS.mono];
  if (channelCount === 2) return [...CHANNEL_LAYOUTS.stereo];
  if (channelCount === 6) return [...CHANNEL_LAYOUTS["5.1"]];
  if (channelCount === 8) return [...CHANNEL_LAYOUTS["7.1"]];
  if (channelCount < 1) throw new RangeError("at least one channel is required");
  // Unknown wide layout: weight everything as a front channel rather than
  // inventing surrounds. Callers who know better pass `channelRoles`.
  return Array.from({ length: channelCount }, () => "left" as ChannelRole);
}

export function weightsFor(roles: readonly ChannelRole[]): number[] {
  return roles.map((role) => {
    const weight = CHANNEL_WEIGHTS[role];
    if (weight === undefined) throw new RangeError(`unknown channel role: ${String(role)}`);
    return weight;
  });
}

/** Resolve the weights for a channel count plus optional explicit roles/layout. */
export function resolveWeights(
  channelCount: number,
  options: { channelRoles?: readonly ChannelRole[]; layout?: ChannelLayoutName } = {},
): number[] {
  if (options.channelRoles) {
    if (options.channelRoles.length !== channelCount) {
      throw new RangeError(
        `channelRoles has ${options.channelRoles.length} entries for ${channelCount} channels`,
      );
    }
    return weightsFor(options.channelRoles);
  }
  if (options.layout) {
    const roles = CHANNEL_LAYOUTS[options.layout];
    if (!roles) throw new RangeError(`unknown layout: ${String(options.layout)}`);
    if (roles.length !== channelCount) {
      throw new RangeError(`layout ${options.layout} expects ${roles.length} channels`);
    }
    return weightsFor(roles);
  }
  return weightsFor(defaultRolesFor(channelCount));
}
