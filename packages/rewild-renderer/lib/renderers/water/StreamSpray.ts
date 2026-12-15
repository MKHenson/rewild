import { smoothstep } from 'rewild-common';
import type { ParticleEmitter } from '../particles/ParticleEmitters';
import type { ParticleEffect } from '../particles/ParticlePool';
import { STREAM_SURFACE_SINK } from '../terrain/StreamMap';
import { CURTAIN_SPREAD, StreamFall, curtainHalfWidth } from './StreamCurtains';
import type { StreamWithFalls } from './StreamRibbons';

/** The layers of white water a stream throws, by where they rise. */
export interface StreamSprayEffects {
  footDroplets: ParticleEffect;
  footWhiteWater: ParticleEffect;
  footMist: ParticleEffect;
  lipDroplets: ParticleEffect;
  lipWhiteWater: ParticleEffect;
  lipMist: ParticleEffect;
  rapids: ParticleEffect;
}

type SprayLayer = keyof StreamSprayEffects;

/** Cubic metres a second over which spray grows from none to its most. */
const FLOW_NONE = 0.005;
const FLOW_FULL = 5;
/** Metres of drop over which a curtain's spray grows from its least to its
 *  most, and its least share. */
const DROP_LOW = 0.5;
const DROP_HIGH = 8;
const DROP_LEAST = 0.3;
/** Least share of a curtain's spray, however little flows over it. */
const FALL_FLOW_LEAST = 0.8;
/** Drop per metre over which steep water throws from none to its most
 *  (WHITE_DROP_START and WHITE_DROP_FULL in stream.wgsl). */
const RAPIDS_START = 0.08;
const RAPIDS_FULL = 0.5;
/** Metres between rapids emitters for the least flow and the most. */
const RAPIDS_SPACING_LEAST = 12;
const RAPIDS_SPACING_MOST = 3;
/** Least strength an emitter throws at. */
const LEAST_STRENGTH = 0.03;
/** Metres a second spray is carried downstream at, at most. */
const CARRY = 1.5;

/** Bursts a second, burst scale at strength 0 and 1, and metres from the eye
 *  it is thrown within, per layer. */
const LAYERS: Record<
  SprayLayer,
  { rate: number; scale: [number, number]; reach: number }
> = {
  footDroplets: { rate: 10, scale: [0.5, 1.6], reach: 120 },
  footWhiteWater: { rate: 5, scale: [0.6, 1.8], reach: 150 },
  footMist: { rate: 3, scale: [0.6, 2], reach: 250 },
  lipDroplets: { rate: 4, scale: [0.5, 1.2], reach: 80 },
  lipWhiteWater: { rate: 6, scale: [0.6, 1.4], reach: 150 },
  lipMist: { rate: 1.5, scale: [0.6, 1.5], reach: 150 },
  rapids: { rate: 2.5, scale: [0.5, 1.2], reach: 60 },
};

/** Metres of a curtain's width each lip or foot emitter's rate is for: a
 *  wider curtain throws more, as much per metre. */
const RATE_WIDTH = 2;
/** Least share of its widest a curtain draws at (SWELL_LEAST in
 *  curtain.wgsl): spray kept inside it does not hang in the air. */
const SHEET_LEAST = 0.7;

/** Metres across `fall`'s sheet at its lip that spray is thrown along: the
 *  narrowest the sheet draws there, with its margin and narrowing with the
 *  flow. */
export function fallSprayWidth(fall: StreamFall): number {
  return (
    2 *
    curtainHalfWidth(fall) *
    SHEET_LEAST *
    Math.sqrt(Math.max(fall.share, 0))
  );
}

/** A place a stream throws spray from, with one or more layers. */
export interface SprayEmitter {
  x: number;
  y: number;
  z: number;
  /** Metres a second the spray is carried over the ground. */
  carryX: number;
  carryZ: number;
  /** Half the line across the water bursts are spread along: each starts
   *  at a random point between (x, z) − span and (x, z) + span. */
  spanX: number;
  spanZ: number;
  /** 0..1. */
  strength: number;
  /** Times its layers' rates it throws at, for its width. */
  rate: number;
  layers: SprayLayer[];
}

/** 0..1: how much spray `flow` cubic metres a second throws, on a log scale. */
export function sprayFlowGain(flow: number): number {
  return smoothstep(
    Math.log10(Math.max(flow, 1e-9)),
    Math.log10(FLOW_NONE),
    Math.log10(FLOW_FULL)
  );
}

function emitter(
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  strength: number,
  layers: SprayLayer[],
  width = 0
): SprayEmitter {
  const carry = CARRY * strength;
  const half = width / 2;
  return {
    x,
    y,
    z,
    carryX: dx * carry,
    carryZ: dz * carry,
    spanX: -dz * half,
    spanZ: dx * half,
    strength,
    rate: Math.max(1, width / RATE_WIDTH),
    layers,
  };
}

/**
 * The emitters of `streams`: across the lip and the foot of each fall, at
 * any flow, more with more flow, a taller drop and a wider sheet, and along each run where its water is steep,
 * closer together and stronger with more flow. None lie under a fall.
 */
export function streamEmitters(
  streams: readonly StreamWithFalls[]
): SprayEmitter[] {
  const out: SprayEmitter[] = [];
  for (const { stream, falls } of streams) {
    const { points, shares, runs } = stream;
    for (let r = 0; r + 1 < runs.length; r++) {
      const start = runs[r];
      const end = runs[r + 1];
      if (end - start < 2) continue;
      const direction = (k: number) => {
        const a = Math.max(k - 1, start);
        const b = Math.min(k + 1, end - 1);
        const dx = points[b * 3] - points[a * 3];
        const dz = points[b * 3 + 1] - points[a * 3 + 1];
        const length = Math.hypot(dx, dz) || 1;
        return [dx / length, dz / length, length] as const;
      };
      const runFalls = falls.filter((f) => f.start === start);

      for (const fall of runFalls) {
        const flow =
          FALL_FLOW_LEAST + (1 - FALL_FLOW_LEAST) * sprayFlowGain(fall.flow);
        const drop = smoothstep(fall.drop, DROP_LOW, DROP_HIGH);
        const strength = flow * (DROP_LEAST + (1 - DROP_LEAST) * drop);
        const [lx, lz] = direction(nearest(points, start, end, fall.x, fall.z));
        const [fx, fz] = direction(
          nearest(points, start, end, fall.footX, fall.footZ)
        );
        out.push(
          emitter(
            fall.x,
            fall.y,
            fall.z,
            lx,
            lz,
            strength,
            ['lipDroplets', 'lipWhiteWater', 'lipMist'],
            fallSprayWidth(fall)
          ),
          emitter(
            fall.footX,
            fall.footY,
            fall.footZ,
            fx,
            fz,
            strength,
            ['footDroplets', 'footWhiteWater', 'footMist'],
            fallSprayWidth(fall) * (1 + CURTAIN_SPREAD)
          )
        );
      }

      let along = 0;
      let last = -Infinity;
      for (let k = start; k < end; k++) {
        if (k > start)
          along += Math.hypot(
            points[k * 3] - points[(k - 1) * 3],
            points[k * 3 + 1] - points[(k - 1) * 3 + 1]
          );
        if (runFalls.some((f) => along >= f.lipAlong && along <= f.footAlong))
          continue;
        const [dx, dz, span] = direction(k);
        const a = Math.max(k - 1, start);
        const b = Math.min(k + 1, end - 1);
        const slope = (points[a * 3 + 2] - points[b * 3 + 2]) / span;
        const flow = sprayFlowGain(stream.flow * shares[k]);
        const strength = smoothstep(slope, RAPIDS_START, RAPIDS_FULL) * flow;
        if (strength < LEAST_STRENGTH) continue;
        const spacing =
          RAPIDS_SPACING_LEAST +
          (RAPIDS_SPACING_MOST - RAPIDS_SPACING_LEAST) * flow;
        if (along - last < spacing) continue;
        last = along;
        out.push(
          emitter(
            points[k * 3],
            points[k * 3 + 2] - STREAM_SURFACE_SINK,
            points[k * 3 + 1],
            dx,
            dz,
            strength,
            ['rapids']
          )
        );
      }
    }
  }
  return out;
}

// The point of start..end nearest world (x, z).
function nearest(
  points: Float32Array,
  start: number,
  end: number,
  x: number,
  z: number
): number {
  let best = start;
  let bestD = Infinity;
  for (let k = start; k < end; k++) {
    const d = (points[k * 3] - x) ** 2 + (points[k * 3 + 1] - z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

/** The particle system's emitters for `place`, one per layer, throwing
 *  `effects`. */
export function particleEmitters(
  place: SprayEmitter,
  effects: StreamSprayEffects
): ParticleEmitter[] {
  return place.layers.map((layer) => {
    const { rate, scale, reach } = LAYERS[layer];
    const [least, most] = scale;
    return {
      effect: effects[layer],
      x: place.x,
      y: place.y,
      z: place.z,
      spanX: place.spanX,
      spanY: 0,
      spanZ: place.spanZ,
      rate: rate * place.rate * place.strength,
      scale: least + (most - least) * place.strength,
      carryX: place.carryX,
      carryZ: place.carryZ,
      reach,
    };
  });
}

/** Where StreamSpray runs its emitters: the particle system. */
export interface SprayParticles {
  addEmitter(emitter: ParticleEmitter): number;
  removeEmitter(id: number): void;
}

/**
 * White water off the streams: keeps the particle system's emitters in step
 * with the streams and their falls, replacing them all when either changes.
 */
export class StreamSpray {
  /** The particles thrown. None are while unset. */
  effects: StreamSprayEffects | null = null;
  private ids: number[] = [];
  private version = -1;
  private synced: StreamSprayEffects | null = null;
  private _places: SprayEmitter[] = [];

  /** The places spray is thrown from now. */
  get places(): readonly SprayEmitter[] {
    return this._places;
  }

  /** Brings `particles`' stream emitters in step with `streams`, once per
   *  `version` of them or change of `effects`. */
  sync(
    particles: SprayParticles,
    streams: readonly StreamWithFalls[],
    version: number
  ): void {
    if (version === this.version && this.effects === this.synced) return;
    this.version = version;
    this.synced = this.effects;
    this.clear(particles);
    const effects = this.effects;
    if (!effects) return;
    this._places = streamEmitters(streams);
    for (const place of this._places)
      for (const emitter of particleEmitters(place, effects))
        this.ids.push(particles.addEmitter(emitter));
  }

  /** Stops every stream emitter in `particles`. */
  clear(particles: SprayParticles): void {
    for (const id of this.ids) particles.removeEmitter(id);
    this.ids = [];
    this._places = [];
  }
}
