import { Vector3 } from 'rewild-common';
import { createWaterQuerySample } from 'rewild-renderer';
import { CreatureWorld } from './Habitat';

/** Metres below the surface a fish's pivot may be and still break it. */
export const SPLASH_DEPTH = 0.3;
/** Part of its body length added to SPLASH_DEPTH. */
export const SPLASH_DEPTH_PER_LENGTH = 0.25;
/** Metres from the player past which no splash is made. */
export const SPLASH_RANGE = 30;
/** m/s at which a fish at the surface splashes at its full rate. */
export const SPLASH_SPEED = 1;
/** Splashes a second while startled. */
export const STARTLE_RATE = 8;
/** Seconds a startle lasts. */
export const STARTLE_TIME = 0.6;

/**
 * When a fish near the surface and near the player breaks it: by chance, at
 * a rate the caller gives, and at once when startled. A school runs one for
 * all its members, testing a member each step.
 */
export class SurfaceSplash {
  /** The water level at the last splash. */
  level = 0;
  private wait = 0;
  private startled = 0;
  private readonly water = createWaterQuerySample();
  private readonly player = new Vector3();
  private readonly depth: number;

  constructor(
    private readonly world: CreatureWorld,
    /** Metres from nose to tail. */
    length: number,
    /** Seconds between splashes, at least. */
    private readonly gap: number,
    private readonly random: () => number = Math.random
  ) {
    this.depth = SPLASH_DEPTH + SPLASH_DEPTH_PER_LENGTH * length;
  }

  /** Splashes at STARTLE_RATE for STARTLE_TIME. */
  startle(): void {
    this.startled = STARTLE_TIME;
  }

  /** True on the step a fish at (x, y, z) splashes. `rate` is splashes a
   *  second at the surface. */
  update(dt: number, x: number, y: number, z: number, rate: number): boolean {
    this.wait -= dt;
    this.startled -= dt;
    if (this.startled > 0) rate = Math.max(rate, STARTLE_RATE);
    if (this.wait > 0 || rate <= 0) return false;
    if (this.random() >= 1 - Math.exp(-rate * dt)) return false;
    const { world, player, water } = this;
    if (!world.playerPosition(player)) return false;
    if (Math.hypot(player.x - x, player.y - y, player.z - z) > SPLASH_RANGE)
      return false;
    if (!world.sampleWater(x, z, water) || !water.wet) return false;
    const below = water.level - y;
    if (below < 0 || below > this.depth) return false;
    this.level = water.level;
    this.wait = this.gap;
    return true;
  }
}

/** Rate scaled by speed, up to full at SPLASH_SPEED. */
export function splashRate(rate: number, speed: number): number {
  return rate * Math.min(1, speed / SPLASH_SPEED);
}
