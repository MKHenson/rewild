import { smoothstep } from 'rewild-common';

/** Metres from a stream within which it plays at full gain. */
export const STREAM_NEAR = 3;
/** Metres over which a stream fades out to nothing. */
export const STREAM_FADE_FROM = 25;
export const STREAM_FADE_TO = 50;
/** Cubic metres a second over which a stream grows from a trickle to its full gain. */
const STREAM_FLOW_QUIET = 0.01;
const STREAM_FLOW_LOUD = 5;
/** A trickle's gain, as a share of a full stream's. */
const STREAM_QUIET_LEVEL = 0.35;

/** A stream's gain `distance` metres from it. */
export function streamDistanceGain(distance: number): number {
  const near = STREAM_NEAR / Math.max(distance, STREAM_NEAR);
  return near * (1 - smoothstep(distance, STREAM_FADE_FROM, STREAM_FADE_TO));
}

/** A stream's gain beside it, louder as more flows, from a trickle to a torrent on a log scale. */
export function streamLevel(flow: number): number {
  const loud = smoothstep(
    Math.log10(Math.max(flow, 1e-6)),
    Math.log10(STREAM_FLOW_QUIET),
    Math.log10(STREAM_FLOW_LOUD)
  );
  return STREAM_QUIET_LEVEL + (1 - STREAM_QUIET_LEVEL) * loud;
}

/** Metres a curtain falls from which it sounds as a waterfall. */
export const FALL_LEAST_DROP = 3;
/** Metres from a waterfall's foot within which it plays at full gain. */
export const FALL_NEAR = 6;
/** Metres over which a waterfall fades out to nothing. */
export const FALL_FADE_FROM = 100;
export const FALL_FADE_TO = 200;
/** Metres of drop over which a waterfall grows from half to its full gain. */
const FALL_DROP_LOUD = 15;
/** Cubic metres a second over which a waterfall grows from a trickle to its full gain. */
const FALL_FLOW_QUIET = 0.005;
const FALL_FLOW_LOUD = 5;
/** A trickle's gain, as a share of a full waterfall's. */
const FALL_QUIET_LEVEL = 0.25;

/**
 * A waterfall's gain `distance` metres from its foot. It falls off as the
 * square root of distance, slower than a stream, so it carries further.
 */
export function fallDistanceGain(distance: number): number {
  const near = Math.sqrt(FALL_NEAR / Math.max(distance, FALL_NEAR));
  return near * (1 - smoothstep(distance, FALL_FADE_FROM, FALL_FADE_TO));
}

/** A waterfall's gain at its foot: none under FALL_LEAST_DROP, louder with more flow and a taller drop. */
export function fallLevel(flow: number, drop: number): number {
  if (drop < FALL_LEAST_DROP) return 0;
  const loud = smoothstep(
    Math.log10(Math.max(flow, 1e-9)),
    Math.log10(FALL_FLOW_QUIET),
    Math.log10(FALL_FLOW_LOUD)
  );
  const tall = 0.5 + 0.5 * smoothstep(drop, FALL_LEAST_DROP, FALL_DROP_LOUD);
  return FALL_QUIET_LEVEL + (1 - FALL_QUIET_LEVEL) * loud * tall;
}
