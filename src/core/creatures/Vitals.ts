import { Vector3 } from 'rewild-common';
import { createWaterQuerySample } from 'rewild-renderer';
import { CreaturePreset, DeathSettings } from './CreaturePresets';
import { HIT_WATER_SPEED } from './CreatureSounds';
import { HeightRange } from './Habitat';
import { Damageable, DamageSource, Health, WORLD_DAMAGE } from './Health';
import { GRAVITY, MovementSystem, PROBE_RANGE } from './MovementSystem';
import { BODY_FLAIL, BODY_LIMP, BODY_STILL, BODY_SWIM } from './SwimGaits';
import { huntOf } from './modes/Hunt';

export const DEFAULT_HEALTH = 100;
export const DEFAULT_DEATH: DeathSettings = { drift: 'sink', despawn: 60 };
/** Part of its top speed a creature loses as its health runs out. */
export const HURT_SLOW = 0.3;
/** Share of its top speed it keeps while it keeps bleeding. */
export const BLEED_PACE = 0.7;

/** Share of its top speed a creature can reach at its health's `share` of
 *  the whole, slower again while it keeps bleeding. */
export function hurtPace(share: number, bleeding: boolean): number {
  const pace = 1 - HURT_SLOW * (1 - Math.max(0, Math.min(1, share)));
  return bleeding ? pace * BLEED_PACE : pace;
}

/** The action a creature plays as a blow lands and it lives. */
export const HURT_ACTION = 'hurt';
/** Seconds a hurt creature flees from what hurt it. */
export const HURT_FLEE = 4;
/** Metres from the player past which a body despawns at once. */
export const BODY_FAR = 80;
/** Metres below the surface at rest a floating body's pivot rides. */
export const FLOAT_DEPTH = 0.05;
/** m/s a body sinks at, at most. */
export const SINK_SPEED = 0.3;
/** m/s a body rises at, at most. */
export const FLOAT_SPEED = 0.2;
/** Metres from its place at the surface within which a floating body rides
 *  the waves rather than rising to them. */
const RIDE_REACH = 1;
/** Seconds a floating body takes to follow the waves. */
const RIDE_SMOOTHING = 0.1;
/** Metres above the surface a body riding the waves still counts as in the
 *  water, so a falling trough does not drop it from the air. */
const RIDE_MARGIN = 0.5;
/** Part of its body length a swimmer's pivot sits above the ground as it lies
 *  there, about half its thickness. */
export const LIE_LIFT = 0.08;
/** Metres more, so a small body clears the terrain's displacement. */
export const LIE_CLEARANCE = 0.03;
/** Metres above the bed over which a body's sway fades in. */
const SWAY_CLEARANCE = 0.2;
/** Seconds a body takes to settle on a new height or roll. */
const SETTLE = 0.5;
/** Radians a body in the water sways about its length and about Y. */
const SWAY_ROLL = 0.12;
const SWAY_YAW = 0.08;
/** Sways a second. */
const SWAY_RATE = 0.2;

const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;
const _range: HeightRange = { min: 0, max: 0 };
/** Death actions already warned about, so each warns once. */
const missingClips = new Set<string>();

/** The parts of the animation controller stranding and death use. */
export interface VitalsAnimator {
  play(meaning: string, loop?: boolean): boolean;
  stop(meaning: string): void;
  playToEnd(meaning: string): boolean;
  hold(): void;
  release(): void;
}

/**
 * One creature's health, what it does stranded, and its procedural death.
 * Stranded, it loses health and flails, holds its pose or plays a clip by
 * preset. Hurt by something with a place, it flees from it, or by its
 * preset's `retaliate` turns on it. Dead, it plays
 * its death clip or holds its pose, and sinks, floats or stays, until it is
 * `gone`; a swimmer also
 * goes limp and rolls belly up in the water, or onto its side on land.
 */
export class Vitals implements Damageable {
  readonly health: Health;
  /** A BODY_ constant, for the swim driver. */
  body = BODY_SWIM;
  /** Seconds since it died; 0 while alive. */
  deadFor = 0;
  /** It has been dead long enough, or far enough from the player, to despawn. */
  gone = false;

  private readonly preset: CreaturePreset;
  private readonly death: DeathSettings;
  private readonly movement: MovementSystem;
  private readonly animator: VitalsAnimator | null;
  private readonly random: () => number;
  private readonly water = createWaterQuerySample();
  private readonly point = new Vector3();
  private wasStranded = false;
  /** The way it rolls, ±1. */
  private side = 1;
  /** Radians it lies at before any sway. */
  private turned = 0;
  private sway = 0;
  private heading = 0;
  /** Metres its pivot sits above the ground as it lies there. */
  private readonly lift: number;
  /** The water probe a floating body near the player reads the waves with;
   *  -1 reads the water at rest. */
  private probe = -1;

  /** `length` is its body's length in metres. */
  constructor(
    preset: CreaturePreset,
    movement: MovementSystem,
    length: number,
    animator: VitalsAnimator | null = null,
    random: () => number = Math.random
  ) {
    this.preset = preset;
    this.death = preset.death ?? DEFAULT_DEATH;
    this.movement = movement;
    this.animator = animator;
    this.random = random;
    this.health = new Health(preset.health ?? DEFAULT_HEALTH);
    this.lift =
      preset.stranded?.lift ??
      (this.swims ? LIE_LIFT * length + LIE_CLEARANCE : 0);
    movement.groundLift = this.lift;
  }

  private get swims(): boolean {
    return this.preset.driver === 'swim';
  }

  get dead(): boolean {
    return this.movement.dead;
  }

  /** Back to full health and alive. Call after the movement is placed. */
  reset(): void {
    this.health.reset();
    this.body = BODY_SWIM;
    this.deadFor = 0;
    this.gone = false;
    this.turned = 0;
    this.movement.lie = 0;
    if (this.wasStranded) this.strand(false);
    this.wasStranded = false;
    this.animator?.release();
    this.release();
  }

  /** Lets go of its water probe, as it is removed. */
  release(): void {
    if (this.probe < 0) return;
    this.movement.world.releaseProbe?.(this.probe);
    this.probe = -1;
  }

  damage(amount: number, source: DamageSource): void {
    if (this.dead || amount <= 0) return;
    if (this.health.damage(amount, source)) {
      this.die();
      return;
    }
    if (source.kind !== 'world' && !this.movement.stranded)
      this.animator?.play(HURT_ACTION);
    const surge = this.movement.settings.stamina?.surge;
    if (surge && source.kind !== 'world')
      this.movement.stamina = Math.min(1, this.movement.stamina + surge);
    const { point } = this;
    if (!source.position(point)) return;
    if (this.turnOn(source)) this.movement.alarmTime = 0;
    else this.movement.alarm(point.x, point.y, point.z, HURT_FLEE);
  }

  /** Whether it turns on what hurt it, by its preset's `retaliate`, in
   *  place of fleeing. */
  private turnOn(source: DamageSource): boolean {
    const settings = this.preset.retaliate;
    const { prey } = source;
    if (!settings || !prey || this.health.share < settings.below) return false;
    if (!settings.against.includes(prey.kind)) return false;
    const hunt = huntOf(this.movement);
    if (!hunt || this.random() >= settings.chance) return false;
    return hunt.retaliate(this.movement, prey);
  }

  /** Runs after the movement's update and before its `applyTo`. */
  update(dt: number): void {
    if (dt <= 0) return;
    this.health.update(dt);
    if (this.dead) {
      this.drift(dt);
      return;
    }

    const { movement } = this;
    const stranded = movement.stranded;
    if (stranded !== this.wasStranded) {
      this.wasStranded = stranded;
      this.strand(stranded);
    }
    const settings = this.preset.stranded;
    if (stranded && settings) this.damage(settings.damage * dt, WORLD_DAMAGE);
    if (this.dead) return;

    const flails = this.flails;
    this.body = !stranded ? BODY_SWIM : flails ? BODY_FLAIL : BODY_STILL;
    this.roll(stranded && flails ? HALF_PI * this.side : 0, dt);
    movement.lie = this.turned;
  }

  private get flails(): boolean {
    return this.swims && this.preset.stranded?.act === 'flail';
  }

  private strand(on: boolean): void {
    const settings = this.preset.stranded;
    if (!settings) return;
    if (on) this.side = this.random() < 0.5 ? -1 : 1;
    if (settings.act === 'pose') {
      if (on) this.animator?.hold();
      else this.animator?.release();
    } else if (settings.act === 'clip' && settings.clip) {
      if (on) this.animator?.play(settings.clip, true);
      else this.animator?.stop(settings.clip);
    }
  }

  private die(): void {
    const { movement } = this;
    movement.die();
    this.body = BODY_LIMP;
    this.deadFor = 0;
    this.heading = movement.heading;
    this.sway = this.random() * TWO_PI;
    if (this.turned === 0) this.side = this.random() < 0.5 ? -1 : 1;
    const { animator } = this;
    if (!animator) return;
    animator.release();
    const clip = this.death.clip;
    if (clip && animator.playToEnd(clip)) return;
    if (clip && !missingClips.has(clip)) {
      missingClips.add(clip);
      console.warn(
        `No clip for the death action '${clip}', so the body holds its pose. Is the model up to date?`
      );
    }
    animator.hold();
  }

  /** Moves the body: drifting in the water, falling through the air, lying
   *  on land. */
  private drift(dt: number): void {
    const { movement, water, death, point } = this;
    const { world } = movement;
    this.deadFor += dt;
    if (
      this.deadFor >= death.despawn ||
      (world.playerPosition(point) &&
        movement.distanceTo(point.x, point.y, point.z) > BODY_FAR)
    )
      this.gone = true;

    const ground = world.sampleHeight(movement.x, movement.z);
    if (ground === null) return;
    const floats = death.drift === 'float';
    const probe = floats ? this.updateProbe() : -1;
    const wet =
      world.sampleWater(movement.x, movement.z, water, probe) &&
      water.wet &&
      water.level > ground;
    const surface = water.surface;
    // A body above the water, as a bird's, falls to the surface first.
    const inWater =
      wet && movement.y <= surface + (probe >= 0 ? RIDE_MARGIN : 0);
    const settle = 1 - Math.exp(-dt / SETTLE);

    let sway = 0;
    if (inWater) {
      let bottom = ground;
      const floor = movement.habitat.floor?.(movement.x, movement.z);
      if (floor != null) bottom = Math.min(floor, water.level);
      else if (movement.habitat.heightRange?.(movement.x, movement.z, _range))
        bottom = Math.min(_range.min, water.level);
      const afloat = surface - (death.floatDepth ?? FLOAT_DEPTH);
      if (floats && Math.abs(afloat - movement.y) < RIDE_REACH)
        movement.y +=
          (afloat - movement.y) * (1 - Math.exp(-dt / RIDE_SMOOTHING));
      else if (death.drift !== 'stay') {
        const target = floats ? afloat : bottom;
        const most = (floats ? FLOAT_SPEED : SINK_SPEED) * dt;
        movement.y += clamp((target - movement.y) * settle, -most, most);
      }
      movement.y = Math.max(movement.y, ground);
      movement.verticalSpeed = 0;
      // A body resting on the bed lies still.
      const free = clamp((movement.y - bottom) / SWAY_CLEARANCE, 0, 1);
      this.sway = (this.sway + TWO_PI * SWAY_RATE * dt) % TWO_PI;
      sway = Math.sin(this.sway) * SWAY_ROLL * free;
      movement.heading =
        this.heading + Math.sin(this.sway * 0.5) * SWAY_YAW * free;
      if (this.swims) this.roll(Math.PI * this.side, dt);
    } else {
      const rest = wet ? surface : ground + this.lift;
      movement.verticalSpeed -= GRAVITY * dt;
      movement.y += movement.verticalSpeed * dt;
      if (movement.y <= rest) {
        const speed = -movement.verticalSpeed;
        if (wet && speed > HIT_WATER_SPEED)
          movement.sounds?.hitWater(
            movement.x,
            rest,
            movement.z,
            movement.length,
            speed
          );
        movement.y = rest;
        movement.verticalSpeed = 0;
      }
      if (this.swims) this.roll(HALF_PI * this.side, dt);
    }
    movement.pitch *= 1 - settle;
    movement.lie = this.turned + sway;
  }

  /** Holds a probe while the body is near the player, so it rides the
   *  waves there. */
  private updateProbe(): number {
    const { movement, point } = this;
    const { world } = movement;
    const near =
      !this.gone &&
      world.playerPosition(point) &&
      Math.hypot(point.x - movement.x, point.z - movement.z) < PROBE_RANGE;
    if (near && this.probe < 0) this.probe = world.acquireProbe?.() ?? -1;
    else if (!near) this.release();
    return this.probe;
  }

  private roll(target: number, dt: number): void {
    this.turned += (target - this.turned) * (1 - Math.exp(-dt / SETTLE));
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
