import type { ParticleEffect } from './ParticlePool';

/** Most bursts all emitters throw in one frame. */
export const MOST_EMITTED_BURSTS = 32;

/** A place that throws bursts of one effect over and over. */
export interface ParticleEmitter {
  effect: ParticleEffect;
  /** World position of its middle. */
  x: number;
  y: number;
  z: number;
  /** Half the line its bursts are spread along: each starts at a random
   *  point between the middle − span and the middle + span. 0 for a point. */
  spanX: number;
  spanY: number;
  spanZ: number;
  /** Bursts a second. */
  rate: number;
  /** Times the effect's size, count, spread and speed. */
  scale: number;
  /** Metres a second each particle sets off at over the ground. */
  carryX: number;
  carryZ: number;
  /** Metres from the eye within which it throws. */
  reach: number;
}

/** Where emitters throw their bursts. */
export interface BurstTarget {
  burst(
    effect: ParticleEffect,
    x: number,
    y: number,
    z: number,
    scale?: number,
    carryX?: number,
    carryZ?: number
  ): void;
}

interface Running {
  emitter: ParticleEmitter;
  /** Bursts owed; one is thrown each time it reaches 1. */
  owed: number;
}

/**
 * Emitters that throw bursts at their rate while the eye is within their
 * reach. Out of reach they owe nothing, so they do not throw a backlog on
 * coming back into it. At most MOST_EMITTED_BURSTS are thrown a frame; the
 * rest wait, starting from a different emitter each frame so none starves.
 */
export class ParticleEmitters {
  private readonly running = new Map<number, Running>();
  private order: Running[] = [];
  private changed = false;
  private nextId = 1;
  private first = 0;

  constructor(private readonly random: () => number = Math.random) {}

  /** How many emitters are running. */
  get count(): number {
    return this.running.size;
  }

  /** Starts `emitter`; returns its ID, for `remove`. */
  add(emitter: ParticleEmitter): number {
    const id = this.nextId++;
    this.running.set(id, { emitter, owed: this.random() });
    this.changed = true;
    return id;
  }

  /** Stops emitter `id`. Its particles live on. */
  remove(id: number): void {
    if (this.running.delete(id)) this.changed = true;
  }

  /** Throws the bursts that came due over `seconds` into `target`, for an
   *  eye at (eyeX, eyeY, eyeZ). */
  update(
    target: BurstTarget,
    seconds: number,
    eyeX: number,
    eyeY: number,
    eyeZ: number
  ): void {
    if (this.changed) {
      this.order = [...this.running.values()];
      this.changed = false;
      this.first = 0;
    }
    const order = this.order;
    const count = order.length;
    if (count === 0) return;
    this.first = (this.first + 1) % count;
    let budget = MOST_EMITTED_BURSTS;
    for (let n = 0; n < count; n++) {
      const running = order[(this.first + n) % count];
      const e = running.emitter;
      const dx = e.x - eyeX;
      const dy = e.y - eyeY;
      const dz = e.z - eyeZ;
      if (dx * dx + dy * dy + dz * dz > e.reach * e.reach) {
        running.owed = Math.min(running.owed, 1);
        continue;
      }
      const due = e.rate * seconds;
      running.owed = Math.min(running.owed + due, due + 1);
      while (running.owed >= 1 && budget > 0) {
        running.owed -= 1;
        budget--;
        const t = 2 * this.random() - 1;
        target.burst(
          e.effect,
          e.x + e.spanX * t,
          e.y + e.spanY * t,
          e.z + e.spanZ * t,
          e.scale,
          e.carryX,
          e.carryZ
        );
      }
    }
  }
}
