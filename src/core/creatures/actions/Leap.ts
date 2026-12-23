import { LeapSettings } from '../CreaturePresets';
import {
  BodyAction,
  GRAVITY,
  MovementSystem,
  WAVES_ACTION,
} from '../MovementSystem';

/** Metres of water under the surface a run up needs, at the least. */
export const MIN_RUN_DEPTH = 1.5;
/** Metres ahead that must be inside its habitat for it to leap. */
export const CLEAR_AHEAD = 30;
/** Metres between the points checked ahead. */
const CLEAR_STEP = 5;
/** Radians nose down it dives at to its run up. */
const DIVE_PITCH = 0.5;
/** Radians a second its pitch turns at, swimming. */
const PITCH_RATE = 1.2;
/** Times its own acceleration it speeds up at for a leap. */
const BURST = 2;
/** Seconds the dive and the run up may take before it gives up. */
const RUN_LIMIT = 8;
/** Seconds the water takes to stop its plunge. */
const ENTRY_TIME = 1.2;
/** Share of its plunge the water takes off each second, as e^-drag. */
const ENTRY_DRAG = 3;
/** m/s of climb or plunge under which it is back to swimming. */
const SETTLED = 0.5;
/** m/s up it must leave the water at, or it swims on instead. */
const MIN_LAUNCH = 1;
/** Seconds its stroke takes to fade in the air and come back after. */
const STROKE_EASE = 0.15;
/** Radians nose up and on its side a steep leap falls back at. */
export const FALL_PITCH = 0.3;
export const FALL_ROLL = 1.4;
/** Seconds a steep leap takes to tip over as it falls, and to right itself. */
const FALL_EASE = 0.35;
const RIGHT_EASE = 0.3;
/** Radians of roll under which it counts as upright again. */
const UPRIGHT = 0.05;

type LeapPhase = 'dive' | 'rise' | 'air' | 'enter';

/**
 * A leap out of the water: it dives to its run up, speeds up toward the
 * surface at its angle, flies a ballistic arc pitched along it with its body
 * still, and the water stops its plunge. By its `steep` chance it breaches
 * near straight up instead, holds its nose up as it rises, and tips over to
 * fall back on its side. It splashes as it breaks the surface and as it
 * comes back down. It holds its heading throughout, and leaps only where the
 * water ahead is its habitat. Aimed, it rises from where it is at the angle
 * it is given, as at prey at the surface.
 */
export class Leap implements BodyAction {
  phase: LeapPhase = 'dive';
  private timer = 0;
  private runDepth = 0;
  /** m/s along the heading and up, in the air and after. */
  private along = 0;
  private up = 0;
  /** This leap breaches near straight up. */
  steep = false;
  private angle = 0;
  /** The side a steep leap falls on, ±1. */
  private side = 1;
  /** Radians nose up the next start rises at from where it is. NaN: it runs
   *  up by its settings. */
  private aimAngle = NaN;
  private aimSteep = false;

  constructor(readonly settings: LeapSettings) {}

  /** Makes the next start rise from where it is at `angle` radians nose up,
   *  breaching steep with `steep`. */
  aim(angle: number, steep = false): void {
    this.aimAngle = angle;
    this.aimSteep = steep;
  }

  start(system: MovementSystem): boolean {
    const aimed = !Number.isNaN(this.aimAngle);
    const angle = this.aimAngle;
    this.aimAngle = NaN;
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    const ground = system.world.sampleHeight(system.x, system.z);
    if (surface == null || ground === null) return false;
    if (aimed) {
      if (system.y >= surface) return false;
    } else {
      const room = surface - ground - bedClearance(system);
      this.runDepth = Math.min(this.settings.depth, room);
      if (this.runDepth < MIN_RUN_DEPTH) return false;
    }
    const sin = Math.sin(system.heading);
    const cos = Math.cos(system.heading);
    const clear = this.settings.clear ?? CLEAR_AHEAD;
    const step = Math.min(CLEAR_STEP, clear);
    for (let d = step; d <= clear; d += step)
      if (!system.habitat.canBe(system.x + sin * d, system.z + cos * d))
        return false;
    const { steep } = this.settings;
    if (aimed) {
      this.steep = this.aimSteep;
      this.angle = angle;
    } else {
      this.steep = !!steep && system.random() < steep.chance;
      this.angle = this.steep ? steep!.angle : this.settings.angle;
    }
    this.side = system.random() < 0.5 ? -1 : 1;
    this.phase =
      !aimed && system.y > surface - this.runDepth + 0.5 ? 'dive' : 'rise';
    this.timer = RUN_LIMIT;
    system.wantWaves(WAVES_ACTION, true);
    return true;
  }

  end(system: MovementSystem): void {
    system.wantWaves(WAVES_ACTION, false);
  }

  update(dt: number, system: MovementSystem): boolean {
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    const ground = system.world.sampleHeight(system.x, system.z);
    if (surface == null || ground === null) return false;
    this.timer -= dt;

    if (this.phase === 'dive' || this.phase === 'rise') {
      if (this.timer <= 0 || system.alarmTime > 0) return false;
      const diving = this.phase === 'dive';
      const { settings } = this;
      const goal = diving ? settings.speed * 0.6 : settings.speed;
      const acceleration = system.settings.acceleration * BURST;
      const change = acceleration * dt;
      system.speed =
        system.speed > goal
          ? Math.max(goal, system.speed - change)
          : Math.min(goal, system.speed + change);
      if (!diving && this.steep && settings.stroke) {
        system.strokeGain = settings.stroke;
        system.beat = Infinity;
      }
      const rate = settings.pitchRate ?? PITCH_RATE;
      turnPitch(system, diving ? -DIVE_PITCH : this.angle, rate * dt);
      swim(system, dt);
      const floor = ground + bedClearance(system);
      if (system.y < floor) system.y = floor;
      if (diving) {
        if (system.y <= surface - this.runDepth || system.y <= floor)
          this.phase = 'rise';
        return true;
      }
      if (system.y < surface) return true;
      const up = system.speed * Math.sin(system.pitch);
      if (up < MIN_LAUNCH) return false;
      this.along = system.speed * Math.cos(system.pitch);
      this.up = up;
      this.phase = 'air';
      system.onSplash?.(system.x, surface, system.z, system.speed);
      return true;
    }

    if (this.phase === 'air') {
      this.up -= GRAVITY * dt;
      this.fly(system, dt);
      if (!this.settings.stroke)
        system.strokeGain *= Math.exp(-dt / STROKE_EASE);
      if (system.y > surface || this.up >= 0) return true;
      system.onSplash?.(
        system.x,
        surface,
        system.z,
        Math.hypot(this.along, this.up)
      );
      this.phase = 'enter';
      this.timer = ENTRY_TIME;
      system.beat = NaN;
      return true;
    }

    this.up *= Math.exp(-ENTRY_DRAG * dt);
    const walk = system.settings.walkSpeed;
    if (this.along > walk)
      this.along = Math.max(walk, this.along * Math.exp(-dt));
    this.fly(system, dt);
    system.strokeGain +=
      (1 - system.strokeGain) * (1 - Math.exp(-dt / STROKE_EASE));
    const floor = ground + bedClearance(system);
    if (system.y < floor) {
      system.y = floor;
      this.up = 0;
    }
    const moving = this.timer > 0 && Math.abs(this.up) > SETTLED;
    if (moving || Math.abs(system.roll) > UPRIGHT) return true;
    system.roll = 0;
    return false;
  }

  /** Moves it at `along` and `up`, pitched along its path, or for a steep
   *  leap nose up as it rises, tipping onto its side as it falls. */
  private fly(system: MovementSystem, dt: number): void {
    system.x += Math.sin(system.heading) * this.along * dt;
    system.z += Math.cos(system.heading) * this.along * dt;
    system.y += this.up * dt;
    system.speed = this.along;
    system.verticalSpeed = this.up;
    if (!this.steep) {
      system.pitch = Math.atan2(this.up, this.along);
      return;
    }
    if (this.phase === 'enter') {
      const ease = 1 - Math.exp(-dt / RIGHT_EASE);
      system.pitch -= system.pitch * ease;
      system.roll -= system.roll * ease;
    } else if (this.up > 0) system.pitch = this.angle;
    else {
      const ease = 1 - Math.exp(-dt / FALL_EASE);
      system.pitch += (FALL_PITCH - system.pitch) * ease;
      system.roll += (FALL_ROLL * this.side - system.roll) * ease;
    }
  }
}

/** Metres it keeps its pivot over the bed through a leap. */
function bedClearance(system: MovementSystem): number {
  return Math.min(1, system.length * 0.5) + system.length * 0.25;
}

/** Turns its pitch toward `target` by `step` radians at most. */
function turnPitch(system: MovementSystem, target: number, step: number): void {
  const delta = target - system.pitch;
  system.pitch += Math.max(-step, Math.min(step, delta));
}

/** Swims along its heading and pitch at its speed. */
function swim(system: MovementSystem, dt: number): void {
  const flat = Math.cos(system.pitch) * system.speed;
  system.x += Math.sin(system.heading) * flat * dt;
  system.z += Math.cos(system.heading) * flat * dt;
  system.verticalSpeed = Math.sin(system.pitch) * system.speed;
  system.y += system.verticalSpeed * dt;
}
