import { TailSlapSettings } from '../CreaturePresets';
import { BodyAction, MovementSystem, WAVES_ACTION } from '../MovementSystem';

/** Seconds it may take to reach the surface before it gives up. */
const RISE_LIMIT = 10;
/** Metres from its place at the surface within which it counts as there. */
const AT_SURFACE = 0.3;
/** m/s it climbs at when its preset has no climb speed. */
const CLIMB = 1.5;
/** m/s it drifts forward at while it slaps. */
const DRIFT = 0.5;
/** Seconds it takes to ride the surface's height. */
const RIDE_SMOOTHING = 0.15;
/** Seconds it lifts its flukes over, brings them down in, and settles in. */
export const LIFT_TIME = 0.8;
export const SLAP_TIME = 0.15;
export const SETTLE_TIME = 0.7;
/** Radians nose down it tips to lift its flukes. */
export const SLAP_PITCH = -0.35;
/** Radians its spine curves, tail up as it lifts and down as it slaps. */
export const BEND_UP = 0.9;
export const BEND_DOWN = -0.4;
/** Share of its length behind its pivot its flukes lie. */
const FLUKES_BACK = 0.45;
/** m/s its flukes meet the water at, which sizes the splash. Its flukes
 *  throw less water than a whole body landing from a leap. */
export const SLAP_SPEED = 6;

type SlapPhase = 'rise' | 'lift' | 'slap' | 'settle';

/**
 * Tail slaps at the surface: it comes up until its pivot sits `depth` under
 * the surface, then for each slap tips nose down, curves its flukes up out of
 * the water with its stroke still, and brings them down hard with a splash
 * where they land. It gives up if it takes fright.
 */
export class TailSlap implements BodyAction {
  phase: SlapPhase = 'rise';
  slapsLeft = 0;
  private timer = 0;
  private fromBend = 0;
  private fromPitch = 0;

  /** `scale` is the scale it is drawn at, which sizes its depth. */
  constructor(
    readonly settings: TailSlapSettings,
    private readonly scale = 1
  ) {}

  private get depth(): number {
    return this.settings.depth * this.scale;
  }

  start(system: MovementSystem): boolean {
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    const ground = system.world.sampleHeight(system.x, system.z);
    if (surface == null || ground === null) return false;
    if (surface - ground < this.depth + system.length * 0.3 + 0.5) return false;
    const [min, max] = this.settings.slaps;
    this.slapsLeft = Math.round(min + system.random() * (max - min));
    if (this.slapsLeft <= 0) return false;
    this.phase = 'rise';
    this.timer = RISE_LIMIT;
    system.wantWaves(WAVES_ACTION, true);
    return true;
  }

  end(system: MovementSystem): void {
    system.wantWaves(WAVES_ACTION, false);
  }

  update(dt: number, system: MovementSystem): boolean {
    if (system.alarmTime > 0) return false;
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    if (surface == null) return false;
    this.timer -= dt;

    const slowing = system.settings.acceleration * dt;
    system.speed = Math.max(DRIFT, system.speed - slowing);
    system.x += Math.sin(system.heading) * system.speed * dt;
    system.z += Math.cos(system.heading) * system.speed * dt;
    const target = surface - this.depth;
    const before = system.y;

    if (this.phase === 'rise') {
      const climb = (system.settings.climbSpeed ?? CLIMB) * dt;
      system.y += Math.max(-climb, Math.min(climb, target - system.y));
      system.verticalSpeed = (system.y - before) / dt;
      const limit = system.settings.pitch ?? 0;
      const pitch = Math.atan2(system.verticalSpeed, Math.max(system.speed, 1));
      system.pitch = Math.max(-limit, Math.min(limit, pitch));
      if (Math.abs(system.y - target) < AT_SURFACE) this.next(system, 'lift');
      return this.timer > 0;
    }

    system.y += (target - system.y) * (1 - Math.exp(-dt / RIDE_SMOOTHING));
    system.verticalSpeed = (system.y - before) / dt;

    if (this.phase === 'lift') {
      const t = this.progress(LIFT_TIME);
      system.pitch = mix(this.fromPitch, SLAP_PITCH, t);
      system.bend = mix(this.fromBend, BEND_UP, t);
      system.strokeGain = 1 - t;
      if (this.timer <= 0) this.next(system, 'slap');
      return true;
    }

    if (this.phase === 'slap') {
      system.bend = mix(BEND_UP, BEND_DOWN, this.progress(SLAP_TIME));
      if (this.timer > 0) return true;
      const back = system.length * FLUKES_BACK;
      system.onSplash?.(
        system.x - Math.sin(system.heading) * back,
        surface,
        system.z - Math.cos(system.heading) * back,
        SLAP_SPEED
      );
      this.slapsLeft--;
      this.next(system, 'settle');
      return true;
    }

    const t = this.progress(SETTLE_TIME);
    const last = this.slapsLeft <= 0;
    system.bend = mix(this.fromBend, last ? 0 : BEND_DOWN / 2, t);
    if (last) {
      system.pitch = mix(this.fromPitch, 0, t);
      system.strokeGain = t;
    }
    if (this.timer > 0) return true;
    if (last) return false;
    this.next(system, 'lift');
    return true;
  }

  /** 0 to 1 through the current phase of `length` seconds. */
  private progress(length: number): number {
    const t = Math.min(1, Math.max(0, 1 - this.timer / length));
    return t * t * (3 - 2 * t);
  }

  private next(system: MovementSystem, phase: SlapPhase): void {
    this.phase = phase;
    this.fromPitch = system.pitch;
    this.fromBend = Number.isNaN(system.bend) ? 0 : system.bend;
    this.timer =
      phase === 'lift' ? LIFT_TIME : phase === 'slap' ? SLAP_TIME : SETTLE_TIME;
  }
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
