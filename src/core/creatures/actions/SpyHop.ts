import { SpyHopSettings } from '../CreaturePresets';
import {
  BodyAction,
  MovementSystem,
  WAVES_ACTION,
  wrapAngle,
} from '../MovementSystem';

/** Seconds it may take to come up before it gives up. */
const RISE_LIMIT = 10;
/** Shares of its length its pivot sits under the surface as it comes up, and
 *  of its length its head stands out of the water. */
const RISE_DEPTH = 0.5;
export const HEAD_OUT = 0.25;
/** Metres from its place it counts as there. */
const AT_PLACE = 0.3;
/** m/s it climbs at when its preset has no climb speed. */
const CLIMB = 1.5;
/** m/s it slows to as it comes up. */
const DRIFT = 0.3;
/** Seconds it tips up over, and sinks back over. */
export const TIP_TIME = 1.5;
export const SINK_TIME = 2;
/** Times its stroke at rest it pumps its tail with as it stands, and the
 *  beats a second it pumps at. */
export const PUMP_GAIN = 5;
export const PUMP_BEAT = 1.3;
/** Share of its length each pump lifts it, and radians it rocks its pitch. */
const PUMP_LIFT = 0.04;
const PUMP_ROCK = 0.04;
/** rad/s it turns at as it stands, to what it looks at or round. */
const LOOK_TURN = 0.4;
/** Metres of water under its tail it needs. */
const BED_ROOM = 0.5;
/** The clip it plays through, to keep its mouth shut and fins in. */
export const SPY_HOP_CLIP = 'walk';
/** Seconds it takes to ride the surface's height. */
const RIDE_SMOOTHING = 0.2;

type SpyHopPhase = 'rise' | 'tip' | 'stand' | 'sink';

/**
 * A spy hop: it comes up under the surface, slows, tips nose up until its
 * head stands out of the water, pumps its tail to hold itself up, bobbing with
 * each beat, as it turns slowly to look round, or to turn the nearer of its
 * sides to (lookX, lookZ) when set, then sinks back level. It gives up if it
 * takes fright.
 */
export class SpyHop implements BodyAction {
  phase: SpyHopPhase = 'rise';
  /** Where it turns to look as it stands. NaN looks round. */
  lookX = NaN;
  lookZ = NaN;
  private timer = 0;
  private fromPitch = 0;
  private fromY = 0;
  private turnSign = 1;
  /** Its height without the bob of its pumps. */
  private ride = 0;
  /** Radians through its pump. */
  private pump = 0;

  constructor(readonly settings: SpyHopSettings) {}

  /** Metres of water a creature of `length` needs to stand in at `pitch`. */
  static depthFor(length: number, pitch: number): number {
    const tail = length * (Math.sin(pitch) - HEAD_OUT);
    return Math.max(tail, length * RISE_DEPTH) + BED_ROOM;
  }

  start(system: MovementSystem): boolean {
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    const ground = system.world.sampleHeight(system.x, system.z);
    if (surface == null || ground === null) return false;
    if (surface - ground < SpyHop.depthFor(system.length, this.settings.pitch))
      return false;
    this.phase = 'rise';
    this.timer = RISE_LIMIT;
    this.turnSign = system.random() < 0.5 ? -1 : 1;
    this.pump = 0;
    system.animator?.play(SPY_HOP_CLIP, true);
    system.wantWaves(WAVES_ACTION, true);
    return true;
  }

  update(dt: number, system: MovementSystem): boolean {
    if (system.alarmTime > 0) return false;
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    if (surface == null) return false;
    this.timer -= dt;
    const { length } = system;
    const before = system.y;

    if (this.phase === 'rise') {
      const slowing = system.settings.acceleration * dt;
      system.speed = Math.max(DRIFT, system.speed - slowing);
      system.x += Math.sin(system.heading) * system.speed * dt;
      system.z += Math.cos(system.heading) * system.speed * dt;
      const target = surface - length * RISE_DEPTH;
      const climb = (system.settings.climbSpeed ?? CLIMB) * dt;
      system.y += Math.max(-climb, Math.min(climb, target - system.y));
      system.verticalSpeed = (system.y - before) / dt;
      const limit = system.settings.pitch ?? 0;
      const pitch = Math.atan2(system.verticalSpeed, Math.max(system.speed, 1));
      system.pitch = Math.max(-limit, Math.min(limit, pitch));
      if (Math.abs(system.y - target) < AT_PLACE) this.next(system, 'tip');
      else if (this.timer <= 0) return false;
      return true;
    }

    system.speed = 0;
    const stand = this.standY(surface, length);

    if (this.phase === 'tip') {
      const t = this.progress(TIP_TIME);
      this.ride = mix(this.fromY, stand, t);
      this.pumpBody(dt, system, t, mix(this.fromPitch, this.settings.pitch, t));
      system.strokeGain = mix(1, PUMP_GAIN, t);
      system.bend = 0;
      system.verticalSpeed = (system.y - before) / dt;
      if (this.timer <= 0) this.next(system, 'stand');
      return true;
    }

    if (this.phase === 'stand') {
      this.ride += (stand - this.ride) * (1 - Math.exp(-dt / RIDE_SMOOTHING));
      this.pumpBody(dt, system, 1, this.settings.pitch);
      system.verticalSpeed = (system.y - before) / dt;
      this.look(dt, system);
      if (this.timer <= 0) this.next(system, 'sink');
      return true;
    }

    const t = this.progress(SINK_TIME);
    system.pitch = mix(this.fromPitch, 0, t);
    system.y = mix(this.fromY, surface - length * RISE_DEPTH, t);
    system.strokeGain = mix(PUMP_GAIN, 1, t);
    system.verticalSpeed = (system.y - before) / dt;
    return this.timer > 0;
  }

  /** Beats its tail at PUMP_BEAT, lifting and rocking it with each beat by
   *  `weight` of its full pump, about its ride height and `pitch`. */
  private pumpBody(
    dt: number,
    system: MovementSystem,
    weight: number,
    pitch: number
  ): void {
    this.pump = (this.pump + 2 * Math.PI * PUMP_BEAT * dt) % (2 * Math.PI);
    const wave = Math.sin(this.pump) * weight;
    system.beat = PUMP_BEAT;
    system.y = this.ride + wave * PUMP_LIFT * system.length;
    system.pitch = pitch + Math.cos(this.pump) * weight * PUMP_ROCK;
  }

  /** Its pivot's height with its head out of the water. */
  private standY(surface: number, length: number): number {
    return surface + length * (HEAD_OUT - 0.5 * Math.sin(this.settings.pitch));
  }

  /** Turns its nearer side to (lookX, lookZ), or on round when it is not
   *  set. Standing nose up, its heading is the way its belly faces, and its
   *  eyes are on its sides. */
  private look(dt: number, system: MovementSystem): void {
    const step = LOOK_TURN * dt;
    if (Number.isNaN(this.lookX)) {
      system.heading = wrapAngle(system.heading + step * this.turnSign);
      return;
    }
    const bearing = wrapAngle(
      Math.atan2(this.lookX - system.x, this.lookZ - system.z) - system.heading
    );
    const turn = sideOnTurn(bearing);
    system.heading = wrapAngle(
      system.heading + Math.max(-step, Math.min(step, turn))
    );
  }

  end(system: MovementSystem): void {
    this.pump = 0;
    this.lookX = NaN;
    this.lookZ = NaN;
    system.animator?.stop(SPY_HOP_CLIP);
    system.wantWaves(WAVES_ACTION, false);
  }

  /** 0 to 1 through the current phase of `length` seconds. */
  private progress(length: number): number {
    const t = Math.min(1, Math.max(0, 1 - this.timer / length));
    return t * t * (3 - 2 * t);
  }

  private next(system: MovementSystem, phase: SpyHopPhase): void {
    this.phase = phase;
    this.fromPitch = system.pitch;
    this.fromY = system.y;
    if (phase === 'tip') this.timer = TIP_TIME;
    else if (phase === 'sink') {
      this.timer = SINK_TIME;
      system.beat = NaN;
    } else {
      const [min, max] = this.settings.stand;
      this.timer = min + system.random() * (max - min);
    }
  }
}

/** Radians to turn to bring a point at `bearing` from its heading square to
 *  its nearer side. */
export function sideOnTurn(bearing: number): number {
  const half = Math.PI / 2;
  return bearing >= 0 ? bearing - half : bearing + half;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
