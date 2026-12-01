import { LocomotionSetName } from 'models';
import { EulerRotationOrder, Quaternion, Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { BehaviourState } from 'rewild-routing';
import { MovementSettings } from './CreaturePresets';
import type { CreatureGroup } from './CreatureGroup';
import { CreatureSounds, HIT_WATER_SPEED } from './CreatureSounds';
import { CreatureWorld, Habitat, HeightRange } from './Habitat';
import { Threat } from './Threats';

/** The parts of the animation controller movement modes use. */
export interface ICreatureAnimator {
  play(meaning: string, loop?: boolean): boolean;
  stop(meaning: string): void;
  setLocomotion(name: LocomotionSetName): void;
}

/** One way of moving. The system gives control to the mode that scores highest. */
export interface IMovementMode {
  readonly name: string;
  /** How much the mode wants control this frame. 0 never takes it. */
  score(system: MovementSystem): number;
  enter(system: MovementSystem): void;
  exit(system: MovementSystem): void;
  /** Sets the goal with `steerTo` or `halt`. */
  update(dt: number, system: MovementSystem): void;
  serialize(): BehaviourState;
  restore(state: BehaviourState): void;
}

/** Metres from the goal at which the creature counts as there. */
export const ARRIVE_DISTANCE = 0.3;
/** Turns tried, in radians, when the step ahead leaves the habitat. */
export const DETOUR_ANGLES = [Math.PI / 4, Math.PI / 2];
/** Metres ahead checked for leaving the habitat, at the least. */
const PROBE_DISTANCE = 0.5;
/** The stable id movement modes save in place of the player. */
export const PLAYER_ID = 'player';
/** m/s². */
export const GRAVITY = 9.8;
/** Metres above the ground a walking creature still counts as on it. */
export const SNAP_DISTANCE = 0.5;
/** Points checked along the path for rising ground. */
const LOOK_AHEAD_SAMPLES = 2;
/** m/s of height change for each metre from the target height. */
const HEIGHT_RESPONSE = 1;
/** Seconds a roll takes to settle. */
const ROLL_SMOOTHING = 0.4;
/** m/s² a gliding creature slows at, at the least, so it comes to rest. */
const MIN_GLIDE_SLOWING = 0.1;
/** Part of its climb speed a still pitching creature keeps, fading out by its walk speed. */
const SLOW_CLIMB = 0.2;
/** Seconds a pitch takes to settle. */
const PITCH_SMOOTHING = 0.3;
/** Metres either side of a tilting creature its slope is measured over. */
const TILT_STEP = 0.25;

const TWO_PI = Math.PI * 2;
const _forward = new Vector3();
const _range: HeightRange = { min: 0, max: 0 };

/**
 * Moves one creature kinematically. Modes set a goal; the system turns toward
 * it at the turn rate, eases its speed, and keeps each step inside the habitat.
 * A creature in the wrong medium falls to the ground and stays still.
 */
export class MovementSystem {
  x = 0;
  y = 0;
  z = 0;
  /** Radians about Y. 0 faces +Z. */
  heading = 0;
  /** m/s along the heading. */
  speed = 0;
  homeX = 0;
  homeZ = 0;
  /** The last step found no direction inside the habitat. */
  blocked = false;
  /** The creature is at its goal. */
  arrived = true;
  /** m/s up. */
  verticalSpeed = 0;
  /** Radians about the creature's forward axis. */
  roll = 0;
  /** Radians nose up. */
  pitch = 0;
  /** Radians about its forward axis on top of `roll`, as a body on its side or
   *  belly up lies. */
  lie = 0;
  /** Metres its pivot sits above the ground while stranded. */
  groundLift = 0;
  /** It no longer moves itself. Whatever moves the body sets its place. */
  dead = false;
  /** Seconds left it flees from the alarm point, as a hurt creature does. */
  alarmTime = 0;
  alarmX = 0;
  alarmY = 0;
  alarmZ = 0;
  /** Where in its height range it aims, 0 lowest to 1 highest. */
  goalLevel = 0.5;
  /** It is in the wrong medium. */
  stranded = false;
  /** Seconds the current update covers. Modes read it while they score. */
  dt = 0;
  /** The group it spawned with, if any. */
  group: CreatureGroup | null = null;
  /** How others see it as a threat, so it does not fear itself. */
  threat: Threat | null = null;
  /** Its template name, so it fears only the threats that hunt its kind. Null
   *  fears every threat. */
  kind: string | null = null;
  /** Plays its splashes and bites. Null where nothing is heard. */
  sounds: CreatureSounds | null = null;
  /** Metres from nose to tail, which sizes its splashes. */
  length = 0;

  readonly settings: MovementSettings;
  readonly habitat: Habitat;
  readonly world: CreatureWorld;
  readonly animator: ICreatureAnimator | null;
  readonly random: () => number;
  readonly modes: IMovementMode[];

  private active: IMovementMode | null = null;
  private goalX = 0;
  private goalZ = 0;
  private goalSpeed = 0;
  private goalBrake = true;
  private detourSign = 1;
  /** Set each step: it is outside its habitat, so steps check `canPass`. */
  private outside = false;

  constructor(
    settings: MovementSettings,
    habitat: Habitat,
    world: CreatureWorld,
    modes: IMovementMode[],
    animator: ICreatureAnimator | null = null,
    random: () => number = Math.random
  ) {
    this.settings = settings;
    this.habitat = habitat;
    this.world = world;
    this.modes = modes;
    this.animator = animator;
    this.random = random;
  }

  get activeMode(): string | null {
    return this.active?.name ?? null;
  }

  /** m/s a flying creature is climbing. */
  get climb(): number {
    return this.habitat.flies ? Math.max(0, this.verticalSpeed) : 0;
  }

  /** Metres to a point: in 3D for a creature whose habitat `swims`, else flat. */
  distanceTo(x: number, y: number, z: number): number {
    const dx = x - this.x;
    const dz = z - this.z;
    if (!this.habitat.swims) return Math.hypot(dx, dz);
    return Math.hypot(dx, y - this.y, dz);
  }

  /** Puts the creature at rest at a point, which becomes its home. */
  place(x: number, y: number, z: number, heading: number): void {
    this.x = this.homeX = x;
    this.y = y;
    this.z = this.homeZ = z;
    this.heading = heading;
    this.speed = 0;
    this.verticalSpeed = 0;
    this.roll = 0;
    this.pitch = 0;
    this.lie = 0;
    this.dead = false;
    this.alarmTime = 0;
    this.blocked = false;
    this.stranded = false;
    this.active = null;
    this.halt();
  }

  /** Places the creature from a transform's position and facing. */
  placeAt(position: Vector3, rotation: Quaternion): void {
    _forward.set(0, 0, 1).applyQuaternion(rotation);
    this.place(
      position.x,
      position.y,
      position.z,
      Math.atan2(_forward.x, _forward.z)
    );
  }

  /** Heads for (x, z) at `speed`. With `brake` false it does not slow to stop
   *  there, as a predator lunging through its prey. */
  steerTo(x: number, z: number, speed: number, brake = true): void {
    if (x !== this.goalX || z !== this.goalZ) {
      this.arrived = false;
      this.blocked = false;
    }
    this.goalX = x;
    this.goalZ = z;
    this.goalSpeed = speed;
    this.goalBrake = brake;
  }

  /** Aims its height at world `y`, as far as its height range allows. */
  aimAt(y: number): void {
    if (!this.habitat.heightRange?.(this.x, this.z, _range)) return;
    const span = _range.max - _range.min;
    this.goalLevel =
      span > 0 ? Math.max(0, Math.min(1, (y - _range.min) / span)) : 0.5;
  }

  /** Makes it flee from a point for `seconds`, if it has a mode that flees. */
  alarm(x: number, y: number, z: number, seconds: number): void {
    this.alarmX = x;
    this.alarmY = y;
    this.alarmZ = z;
    this.alarmTime = Math.max(this.alarmTime, seconds);
  }

  /** Stops it for good. Lets go of its mode and its group. */
  die(): void {
    this.release();
    this.dead = true;
    this.stranded = false;
    this.alarmTime = 0;
    this.verticalSpeed = 0;
    this.group?.leave(this);
  }

  halt(): void {
    this.goalX = this.x;
    this.goalZ = this.z;
    this.goalSpeed = 0;
    this.goalBrake = true;
    this.arrived = true;
  }

  /** Does nothing until the ground under the creature is loaded. */
  update(dt: number): void {
    if (this.dead || this.world.sampleHeight(this.x, this.z) === null) return;
    this.dt = dt;
    this.alarmTime = Math.max(0, this.alarmTime - dt);
    this.stranded = this.habitat.stranded?.(this.x, this.z) ?? false;
    if (this.stranded) this.release();
    else {
      this.arbitrate();
      if (this.active) this.active.update(dt, this);
      else this.halt();
    }
    this.step(dt);
  }

  applyTo(transform: Transform): void {
    transform.position.set(this.x, this.y, this.z);
    transform.rotation.set(
      -this.pitch,
      this.heading,
      this.roll + this.lie,
      EulerRotationOrder.YXZ
    );
  }

  serialize(): BehaviourState {
    const modes: BehaviourState = {};
    for (let i = 0; i < this.modes.length; i++)
      modes[this.modes[i].name] = this.modes[i].serialize();
    return {
      active: this.activeMode,
      x: this.x,
      y: this.y,
      z: this.z,
      heading: this.heading,
      speed: this.speed,
      modes,
    };
  }

  restore(state: BehaviourState): void {
    if (typeof state.x === 'number') this.x = state.x;
    if (typeof state.y === 'number') this.y = state.y;
    if (typeof state.z === 'number') this.z = state.z;
    if (typeof state.heading === 'number') this.heading = state.heading;
    if (typeof state.speed === 'number') this.speed = state.speed;

    const modes = state.modes;
    if (modes && typeof modes === 'object' && !Array.isArray(modes))
      for (let i = 0; i < this.modes.length; i++) {
        const saved = modes[this.modes[i].name];
        if (saved && typeof saved === 'object' && !Array.isArray(saved))
          this.modes[i].restore(saved);
      }

    if (typeof state.active === 'string')
      this.active = this.modes.find((m) => m.name === state.active) ?? null;
    this.halt();
  }

  private arbitrate(): void {
    let best: IMovementMode | null = null;
    let bestScore = 0;
    for (let i = 0; i < this.modes.length; i++) {
      const score = this.modes[i].score(this);
      if (score > bestScore) {
        best = this.modes[i];
        bestScore = score;
      }
    }
    if (best === this.active) return;
    this.active?.exit(this);
    this.active = best;
    best?.enter(this);
  }

  private release(): void {
    this.active?.exit(this);
    this.active = null;
    this.speed = 0;
    this.halt();
  }

  private step(dt: number): void {
    const { settings } = this;
    const before = this.heading;
    const cruise = this.stranded ? 0 : settings.cruiseSpeed ?? 0;
    const glide = this.stranded ? 0 : settings.glide ?? 0;
    const dx = this.goalX - this.x;
    const dz = this.goalZ - this.z;
    const distance = Math.hypot(dx, dz);
    // A creature that cannot slow down can only reach what is outside its turn.
    const arrive = Math.max(ARRIVE_DISTANCE, cruise / settings.turnRate);

    let target = 0;
    let desired = this.heading;
    this.blocked = false;
    if (distance > arrive && this.goalSpeed > 0) {
      desired = this.clearDirection(
        Math.atan2(dx, dz),
        Math.max(this.speed * dt, PROBE_DISTANCE)
      );
      this.heading = turnToward(this.heading, desired, settings.turnRate * dt);
      const facing = Math.cos(wrapAngle(desired - this.heading));
      // The fastest it can go and still stop at the goal.
      const stopping = glide
        ? distance / glide
        : Math.sqrt(2 * settings.acceleration * distance);
      target = this.goalSpeed * Math.max(0, facing);
      if (this.goalBrake) target = Math.min(target, stopping);
    } else if (this.goalSpeed > 0) {
      this.arrived = true;
      if (!this.goalBrake) target = this.goalSpeed;
    }
    target = Math.max(target, cruise);

    if (this.speed < target)
      this.speed = Math.min(target, this.speed + settings.acceleration * dt);
    else {
      const slowing = glide
        ? Math.max(this.speed / glide, MIN_GLIDE_SLOWING)
        : settings.acceleration;
      this.speed = Math.max(target, this.speed - slowing * dt);
    }

    if (this.blocked) this.speed = 0;
    else if (this.speed > 0) this.move(this.speed * dt, desired);

    this.updateRoll(before, dt);
    this.updateHeight(dt);
    if (this.habitat.tilts) this.updateTilt(dt);
    else this.updatePitch(dt);
  }

  /** Leans nose up the slope ahead and rolls its +X side up the slope across. */
  private updateTilt(dt: number): void {
    const { world, x, z } = this;
    const ground = world.sampleHeight(x, z);
    if (ground === null) return;
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    const ahead = world.sampleHeight(x + sin * TILT_STEP, z + cos * TILT_STEP);
    const behind = world.sampleHeight(x - sin * TILT_STEP, z - cos * TILT_STEP);
    const left = world.sampleHeight(x + cos * TILT_STEP, z - sin * TILT_STEP);
    const right = world.sampleHeight(x - cos * TILT_STEP, z + sin * TILT_STEP);
    const pitch = Math.atan(
      ((ahead ?? ground) - (behind ?? ground)) / (2 * TILT_STEP)
    );
    const roll = Math.atan(
      ((left ?? ground) - (right ?? ground)) / (2 * TILT_STEP)
    );
    const blend = 1 - Math.exp(-dt / PITCH_SMOOTHING);
    this.pitch += (pitch - this.pitch) * blend;
    this.roll += (roll - this.roll) * blend;
  }

  private updatePitch(dt: number): void {
    const limit = this.settings.pitch;
    if (!limit) return;
    // A slow creature rises or sinks level, so it lies flat as it stops.
    const level = Math.min(1, this.speed / this.settings.walkSpeed);
    const climb = Math.atan2(this.verticalSpeed, this.speed) * level;
    const target = this.stranded ? 0 : Math.max(-limit, Math.min(limit, climb));
    this.pitch += (target - this.pitch) * (1 - Math.exp(-dt / PITCH_SMOOTHING));
  }

  private updateRoll(before: number, dt: number): void {
    const { bank, turnRate } = this.settings;
    if (!bank) return;
    const turn = wrapAngle(this.heading - before) / (turnRate * dt);
    const target = -bank * Math.max(-1, Math.min(1, turn));
    this.roll += (target - this.roll) * (1 - Math.exp(-dt / ROLL_SMOOTHING));
  }

  private updateHeight(dt: number): void {
    const { habitat, settings } = this;
    const ground = this.world.sampleHeight(this.x, this.z);
    if (ground === null) {
      this.verticalSpeed = 0;
      return;
    }

    let min = ground;
    let max = ground;
    if (this.stranded) min = max = ground + this.groundLift;
    else if (habitat.heightRange?.(this.x, this.z, _range)) {
      min = _range.min;
      max = _range.max;
      const reach = this.speed * (habitat.lookAhead ?? 0);
      for (let i = 1; reach > 0 && i <= LOOK_AHEAD_SAMPLES; i++) {
        const ahead = (reach * i) / LOOK_AHEAD_SAMPLES;
        const x = this.x + Math.sin(this.heading) * ahead;
        const z = this.z + Math.cos(this.heading) * ahead;
        if (!habitat.heightRange(x, z, _range) || _range.min <= min) continue;
        min = _range.min;
        max = Math.max(max, _range.max);
      }
    }

    const climb = settings.climbSpeed ?? 0;
    const snap = climb > 0 ? 0 : SNAP_DISTANCE;
    if (!habitat.flies && this.y > max + snap) {
      this.verticalSpeed = Math.min(this.verticalSpeed, 0) - GRAVITY * dt;
      this.y = Math.max(max, this.y + this.verticalSpeed * dt);
      if (
        this.y === max &&
        habitat.swims &&
        !this.stranded &&
        -this.verticalSpeed > HIT_WATER_SPEED
      )
        this.sounds?.hitWater(
          this.x,
          this.y,
          this.z,
          this.length,
          -this.verticalSpeed
        );
      return;
    }

    const target = min + this.goalLevel * (max - min);
    if (climb <= 0) {
      this.y = target;
      this.verticalSpeed = 0;
      return;
    }

    // A creature that pitches climbs no steeper than its nose can point.
    const steepest = settings.pitch
      ? Math.min(
          climb,
          this.speed * Math.tan(settings.pitch) +
            climb *
              SLOW_CLIMB *
              Math.max(0, 1 - this.speed / settings.walkSpeed)
        )
      : climb;
    const desired = Math.max(
      -steepest,
      Math.min(steepest, (target - this.y) * HEIGHT_RESPONSE)
    );
    const change = settings.acceleration * dt;
    this.verticalSpeed =
      this.verticalSpeed < desired
        ? Math.min(desired, this.verticalSpeed + change)
        : Math.max(desired, this.verticalSpeed - change);
    this.y += this.verticalSpeed * dt;

    if (this.y < min && this.stranded) {
      this.y = min;
      this.verticalSpeed = Math.max(this.verticalSpeed, 0);
    }
    if (this.y < ground) {
      this.y = ground;
      this.verticalSpeed = Math.max(this.verticalSpeed, 0);
    }
    if (!habitat.flies && this.y > max) {
      this.y = max;
      this.verticalSpeed = Math.min(this.verticalSpeed, 0);
    }
  }

  /**
   * The direction to the goal, or the nearest detour from it whose step stays
   * inside the habitat. A moving creature takes no detour that turns it back,
   * since that only paces at the point nearest the goal. Sets `blocked` and
   * keeps the heading when nothing is left.
   */
  private clearDirection(toGoal: number, probe: number): number {
    // Outside its habitat it keeps only to where it can pass, so it can find
    // its way back.
    this.outside = !this.habitat.canBe(this.x, this.z);
    if (this.outside && !this.habitat.canPass) return toGoal;
    if (this.canStep(toGoal, probe)) return toGoal;

    const moving = this.speed > 0;
    for (let i = 0; i < DETOUR_ANGLES.length; i++)
      for (let side = 0; side < 2; side++) {
        const sign = side === 0 ? this.detourSign : -this.detourSign;
        const direction = toGoal + DETOUR_ANGLES[i] * sign;
        if (moving && Math.cos(direction - this.heading) < 0) continue;
        if (!this.canStep(direction, probe)) continue;
        this.detourSign = sign;
        return direction;
      }

    this.blocked = true;
    return this.heading;
  }

  /** Steps along the heading, or along `desired` while still turning to it. */
  private move(distance: number, desired: number): void {
    this.outside = !this.habitat.canBe(this.x, this.z);
    if (this.outside && !this.habitat.canPass) {
      this.x += Math.sin(this.heading) * distance;
      this.z += Math.cos(this.heading) * distance;
      return;
    }
    if (this.tryStep(this.heading, distance)) return;
    if (this.tryStep(desired, distance)) return;
    this.speed = 0;
    this.blocked = true;
  }

  private canStep(direction: number, distance: number): boolean {
    const x = this.x + Math.sin(direction) * distance;
    const z = this.z + Math.cos(direction) * distance;
    return this.outside
      ? this.habitat.canPass!(x, z)
      : this.habitat.canBe(x, z);
  }

  private tryStep(direction: number, distance: number): boolean {
    if (!this.canStep(direction, distance)) return false;
    this.x += Math.sin(direction) * distance;
    this.z += Math.cos(direction) * distance;
    return true;
  }
}

/** An angle in -π to π. */
export function wrapAngle(angle: number): number {
  angle = (angle + Math.PI) % TWO_PI;
  if (angle < 0) angle += TWO_PI;
  return angle - Math.PI;
}

function turnToward(from: number, to: number, maxStep: number): number {
  const delta = wrapAngle(to - from);
  if (Math.abs(delta) <= maxStep) return wrapAngle(to);
  return wrapAngle(from + Math.sign(delta) * maxStep);
}
