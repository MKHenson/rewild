import { Vector3 } from 'rewild-common';
import { createWaterQuerySample } from 'rewild-renderer';
import { CreatureWorld } from './Habitat';

/** Metres from the player past which no foam is churned. */
export const CHURN_RANGE = 60;
/** A body's radius, as a part of its length. */
export const CHURN_RADIUS = 0.12;
/** Foam a splat spreads over, as a multiple of the body's radius. */
export const CHURN_SPREAD = 1.5;
/** Foam each point leaves along its track at a slow swim; about 1 covers the
 *  water. */
export const CHURN_FOAM = 0.45;
/** m/s at which a point leaves twice CHURN_FOAM. */
export const CHURN_FAST = 4;
/** m/s below which a point churns nothing, and over which it comes in, so a
 *  body bobbing in place leaves none. */
export const CHURN_STILL = 0.4;
export const CHURN_MOVING = 1;
/** m/s past which a point is taken to have been moved, not to have swum. */
export const CHURN_TELEPORT = 25;
/** Points along the body, as parts of its length forward of the pivot. */
const POINTS = [0.4, 0, -0.4];

/** Takes the foam: SurfaceFoam in the renderer. */
export interface FoamSink {
  splat(x: number, z: number, radius: number, amount: number): void;
}

/** What a churning body is, each step. */
export interface ChurnBody {
  x: number;
  y: number;
  z: number;
  /** Radians about Y; 0 faces +Z. */
  heading: number;
  /** Radians nose up. */
  pitch: number;
}

/**
 * Foam a swimmer churns up near the player where its body cuts through the
 * surface: a trail from its nose, middle and tail, thicker the faster each
 * moves, so a breach churns more than a cruise along the top.
 */
export class SurfaceChurn {
  private readonly water = createWaterQuerySample();
  private readonly player = new Vector3();
  /** Each point's place the last step, world xyz. */
  private readonly last = new Float64Array(POINTS.length * 3);
  private hasLast = false;
  private readonly radius: number;

  constructor(
    private readonly world: CreatureWorld,
    /** Metres from nose to tail. */
    private readonly length: number
  ) {
    this.radius = CHURN_RADIUS * length;
  }

  /** Forgets where the body was, as it is placed anew. */
  reset(): void {
    this.hasLast = false;
  }

  update(dt: number, body: ChurnBody, sink: FoamSink): void {
    if (dt <= 0) return;
    const { world, player, water, last, radius } = this;
    const spread = radius * CHURN_SPREAD;
    if (
      !world.playerPosition(player) ||
      Math.hypot(player.x - body.x, player.z - body.z) > CHURN_RANGE ||
      !world.sampleWater(body.x, body.z, water) ||
      !water.wet
    ) {
      this.hasLast = false;
      return;
    }
    const level = water.level;
    const flat = Math.cos(body.pitch) * this.length;
    const fx = Math.sin(body.heading) * flat;
    const fz = Math.cos(body.heading) * flat;
    const fy = Math.sin(body.pitch) * this.length;
    for (let i = 0; i < POINTS.length; i++) {
      const along = POINTS[i];
      const x = body.x + fx * along;
      const y = body.y + fy * along;
      const z = body.z + fz * along;
      const o = i * 3;
      if (this.hasLast) {
        const speed =
          Math.hypot(x - last[o], y - last[o + 1], z - last[o + 2]) / dt;
        // Full while the surface lies within the body's thickness.
        const gap = Math.max(level - y - radius, y - radius - level, 0);
        const near = 1 - gap / radius;
        const moving = smoothstep(CHURN_STILL, CHURN_MOVING, speed);
        // The share of the splat it moved across this step, so the track
        // holds about CHURN_FOAM whatever the step.
        const across = (speed * dt) / spread;
        if (near > 0 && moving > 0 && speed < CHURN_TELEPORT)
          sink.splat(
            x,
            z,
            spread,
            CHURN_FOAM * (1 + speed / CHURN_FAST) * across * near * moving
          );
      }
      last[o] = x;
      last[o + 1] = y;
      last[o + 2] = z;
    }
    this.hasLast = true;
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}
