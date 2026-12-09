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
