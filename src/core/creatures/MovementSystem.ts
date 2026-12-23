import { LocomotionSetName } from 'models';
import { EulerRotationOrder, Quaternion, Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { BehaviourState } from 'rewild-routing';
import { MovementSettings } from './CreaturePresets';
import type { CreatureGroup } from './CreatureGroup';
import { CreatureSounds, HIT_WATER_SPEED } from './CreatureSounds';
import type { Captor } from './Grip';
import { CreatureWorld, Habitat, HeightRange } from './Habitat';
import { Threat } from './Threats';
import type { Leap } from './actions/Leap';
import type { SpyHop } from './actions/SpyHop';
import type { TailSlap } from './actions/TailSlap';

/** The parts of the animation controller movement modes use. */
export interface ICreatureAnimator {
  play(meaning: string, loop?: boolean): boolean;
  stop(meaning: string): void;
  setLocomotion(name: LocomotionSetName): void;
  /** Plays an overlay clip over the body, held on its last frame with
   *  `hold`. */
  overlay?(meaning: string, hold?: boolean): boolean;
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

/** A short script that takes the body over from its modes, as a leap. */
export interface BodyAction {
  /** Sets up to take the body over. False when it cannot now. */
  start(system: MovementSystem): boolean;
  /** Moves the body. False once done, and its modes take it back. */
  update(dt: number, system: MovementSystem): boolean;
  /** Lets go of the body, however it ends. */
  end?(system: MovementSystem): void;
}

/** Throws a splash where a body breaks the water at `speed` m/s. */
export type SplashListener = (
  x: number,
  y: number,
  z: number,
  speed: number
) => void;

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
/** Stamina under which its top speed starts to fall toward its easy speed. */
export const TIRING = 0.25;
/** m/s² a gliding creature slows at, at the least, so it comes to rest. */
const MIN_GLIDE_SLOWING = 0.1;
/** Part of its climb speed a still pitching creature keeps, fading out by its walk speed. */
const SLOW_CLIMB = 0.2;
/** Seconds a pitch takes to settle. */
const PITCH_SMOOTHING = 0.3;
/** Metres either side of a tilting creature its slope is measured over. */
const TILT_STEP = 0.25;

const TWO_PI = Math.PI * 2;
/** Multiples of its room within which it steers round a group mate ahead. */
const AVOID_LOOK = 1.5;
/** Radians a group mate right in its way turns it by, at most. */
const AVOID_TURN = 1.2;
/** Part of an overlap with a group mate pushed out each second. */
const AVOID_PUSH = 3;
/** Metres over the water's surface a swimmer must be before it falls. */
const AIR_MARGIN = 0.3;
/** Metres from its place at the surface within which it rides the swell. */
const RIDE_REACH = 1.5;
/** Seconds it takes to settle on the swell's height as it rides it. */
const RIDE_SMOOTHING = 0.15;
const _forward = new Vector3();
const _held = new Vector3();
const _range: HeightRange = { min: 0, max: 0 };
const _player = new Vector3();
/** Multiples of its `skittish` distance the player must go out to before
 *  coming close can fright it again. */
const SKITTISH_RESET = 1.5;
/** Radians a cruising creature with no way on toward its goal turns back by. */
const TURN_BACK_ANGLES = [(Math.PI * 3) / 4, Math.PI];

/** Share of its speed a body keeps as it lands a blow or takes one. */
export const BUMP_KEEP = 0.3;
/** Seconds a knock takes to die away by about two thirds. */
const KNOCK_FADE = 0.35;
/** Radians a knock rolls it by, at a knock of 1 m/s. */
const KNOCK_ROLL = 0.15;
/** Radians a knock rolls it by, at the most. */
const KNOCK_ROLL_MAX = 0.6;

/** Metres a body keeping clear keeps between its side and the player's eye. */
export const PLAYER_GAP = 1;
const _axis = new Vector3();
const _offset = new Vector3();

/** Metres from the player within which it reads the waves at its surface. */
export const PROBE_RANGE = 80;
/** What it reads the waves for, as bits: breathing, and an action. */
export const WAVES_BREATH = 1;
export const WAVES_ACTION = 2;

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
  /** Scale it is drawn at, which sizes what its presets give in model metres. */
  scale = 1;
  /** 0 for the smallest of its kind to 1 for the largest. */
  growth = 0.5;
  /** Keeps its `body` PLAYER_GAP clear of the player, as a mode sets it. */
  keepClear = false;
  /** The player is within its `skittish` distance. */
  private nearPlayer = false;
  /** Seconds left it ignores the player's touch. */
  untouched = 0;
  /** May slow below its cruise speed, to hang still, as a mode sets it. */
  hover = false;
  /** Metres from nose to tail, which sizes its splashes. */
  length = 0;
  /** Metres under the water's surface it keeps its pivot at, in place of its
   *  height range, as a whale does to breathe. NaN keeps to its range. */
  surfaceDepth = NaN;
  /** Metres under its swim band it may go, as it does while it hunts. */
  dive = 0;
  /** Metres over its swim band it may go, as it does while it hunts. */
  rise = 0;
  /** Metres off the bed it may come to, if under its bed margin, as it does
   *  to feed on a body there. */
  bedGap = Infinity;
  /** Goes anywhere its habitat lets it pass, not only inside it, as a
   *  swimmer does while it hunts. */
  wide = false;
  /** Changes height as steeply as its nose can point at its speed, past its
   *  climb speed, as it does while it hunts. */
  steep = false;
  /** 0..1 how fresh it is, with `settings.stamina`. */
  stamina = 1;
  /** Share of its top speed it can reach, below 1 while it is hurt. */
  pace = 1;
  /** The probe that reads the waves at its surface; -1 reads the water at rest. */
  probe = -1;
  /** WAVES_ bits of what wants the waves now. */
  private wavesWanted = 0;
  /** The action that has its body, if any. */
  action: BodyAction | null = null;
  /** Its leap, if its preset has one. */
  leap: Leap | null = null;
  /** Its tail slap, if its preset has one. */
  tailSlap: TailSlap | null = null;
  /** Its spy hop, if its preset has one. */
  spyHop: SpyHop | null = null;
  /** Share of its swim stroke the swim driver beats, as an action sets it. */
  strokeGain = 1;
  /** Radians the swim driver curves its spine up, as an action sets it, in
   *  place of the curve of its climb. NaN leaves it to the climb. */
  bend = NaN;
  /** Tail beats a second the swim driver holds to, as an action sets it. NaN
   *  leaves it to the gait. */
  beat = NaN;
  /** Hears an action's splashes. */
  onSplash: SplashListener | null = null;
  /** What holds it in its jaws, carrying it at its mouth. */
  captor: Captor | null = null;
  /** m/s it is knocked along by a blow, dying away. */
  knockX = 0;
  knockZ = 0;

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
    this.knockX = 0;
    this.knockZ = 0;
    this.pitch = 0;
    this.lie = 0;
    this.stamina = 1;
    this.dead = false;
    this.alarmTime = 0;
    this.blocked = false;
    this.stranded = false;
    this.captor = null;
    this.active = null;
    this.endAction();
    this.wavesWanted = 0;
    this.updateProbe();
    this.halt();
  }

  /** Hands its body to `action`, unless one has it or it cannot start. */
  perform(action: BodyAction | null): boolean {
    if (!action || this.action || this.dead || this.stranded) return false;
    if (!action.start(this)) return false;
    this.action = action;
    return true;
  }

  /** Gives its body back to its modes. */
  endAction(): void {
    const action = this.action;
    this.action = null;
    this.strokeGain = 1;
    this.bend = NaN;
    this.beat = NaN;
    action?.end?.(this);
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
    const { habitat, dive, rise, bedGap } = this;
    if (!habitat.heightRange?.(this.x, this.z, _range, dive, rise, bedGap))
      return;
    const span = _range.max - _range.min;
    this.goalLevel =
      span > 0 ? Math.max(0, Math.min(1, (y - _range.min) / span)) : 0.5;
  }

  /** A blow knocks it along (dirX, dirZ) at `speed` m/s: it loses most of
   *  its own speed, slides with the blow, and rolls from it. */
  knock(dirX: number, dirZ: number, speed: number): void {
    const length = Math.hypot(dirX, dirZ);
    if (length <= 0 || speed <= 0) return;
    this.knockX += (dirX / length) * speed;
    this.knockZ += (dirZ / length) * speed;
    this.speed *= BUMP_KEEP;
    const side =
      Math.cos(this.heading) * dirX - Math.sin(this.heading) * dirZ > 0
        ? 1
        : -1;
    this.roll += side * Math.min(KNOCK_ROLL_MAX, KNOCK_ROLL * speed);
  }

  /** Lands a blow: it loses most of its speed. */
  bump(): void {
    this.speed *= BUMP_KEEP;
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
    this.captor = null;
    this.stranded = false;
    this.alarmTime = 0;
    this.verticalSpeed = 0;
    this.endAction();
    this.wavesWanted = 0;
    this.updateProbe();
    this.group?.leave(this);
  }

  /**
   * Asks for the waves at its surface for `use`, a WAVES_ bit, or lets them
   * go. It reads them through `probe` while anything wants them and the
   * player is within PROBE_RANGE.
   */
  wantWaves(use: number, on: boolean): void {
    this.wavesWanted = on ? this.wavesWanted | use : this.wavesWanted & ~use;
    this.updateProbe();
  }

  private updateProbe(): void {
    const { world } = this;
    const near =
      this.wavesWanted !== 0 &&
      world.playerPosition(_player) &&
      Math.hypot(_player.x - this.x, _player.z - this.z) < PROBE_RANGE;
    if (near && this.probe < 0) this.probe = world.acquireProbe?.() ?? -1;
    else if (!near && this.probe >= 0) {
      world.releaseProbe?.(this.probe);
      this.probe = -1;
    }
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
    if (this.wavesWanted !== 0) this.updateProbe();
    this.alarmTime = Math.max(0, this.alarmTime - dt);
    if (this.carried()) return;
    this.stranded = this.habitat.stranded?.(this.x, this.z) ?? false;
    if (this.stranded) {
      this.endAction();
      this.release();
    } else if (this.action) {
      if (!this.action.update(dt, this)) this.endAction();
      return;
    } else {
      this.startle();
      this.touched(dt);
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

  /** Moves it to its captor's mouth while held, its modes and any action
   *  let go. False once nothing holds it. */
  private carried(): boolean {
    const { captor } = this;
    if (!captor) return false;
    if (!captor.mouth(_held)) {
      this.captor = null;
      return false;
    }
    if (this.active || this.action) {
      this.endAction();
      this.release();
    }
    this.x = _held.x;
    this.y = _held.y;
    this.z = _held.z;
    if (captor.across) this.heading = captor.across();
    this.speed = 0;
    this.verticalSpeed = 0;
    this.pitch = 0;
    this.halt();
    return true;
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
    const cruise = this.stranded || this.hover ? 0 : settings.cruiseSpeed ?? 0;
    const glide = this.stranded ? 0 : settings.glide ?? 0;
    const dx = this.goalX - this.x;
    const dz = this.goalZ - this.z;
    const distance = Math.hypot(dx, dz);
    // A creature that cannot slow down can only reach what is outside its turn.
    const arrive = Math.max(ARRIVE_DISTANCE, cruise / settings.turnRate);

    let target = 0;
    let desired = this.heading;
    this.blocked = false;
    const steering = distance > arrive && this.goalSpeed > 0;
    if (steering) {
      desired = this.clearDirection(
        this.avoid(Math.atan2(dx, dz)),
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
    target = Math.min(Math.max(target, cruise), this.topSpeed());
    if (target > 0 && !steering) {
      desired = this.avoid(this.heading);
      this.heading = turnToward(this.heading, desired, settings.turnRate * dt);
    }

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
    this.keepApart(dt);
    this.slide(dt);
    this.clearPlayer();
    this.tire(dt);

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
    if (!bank && (this.roll === 0 || this.habitat.tilts)) return;
    const turn = wrapAngle(this.heading - before) / (turnRate * dt);
    const target = bank ? -bank * Math.max(-1, Math.min(1, turn)) : 0;
    this.roll += (target - this.roll) * (1 - Math.exp(-dt / ROLL_SMOOTHING));
  }

  /** m/s it can reach now: its run speed fresh, falling to its easy speed
   *  as it tires, and by its `pace` while hurt. */
  topSpeed(): number {
    const { runSpeed, stamina } = this.settings;
    let top = Infinity;
    if (stamina) {
      const share = Math.min(1, this.stamina / TIRING);
      top = stamina.easy + (runSpeed - stamina.easy) * share;
    }
    return this.pace < 1 ? Math.min(top, runSpeed) * this.pace : top;
  }

  /** Spends stamina above its easy speed, the faster the quicker, and
   *  recovers it below. */
  private tire(dt: number): void {
    const { runSpeed, stamina } = this.settings;
    if (!stamina) return;
    const over = (this.speed - stamina.easy) / (runSpeed - stamina.easy);
    this.stamina =
      over > 0
        ? Math.max(0, this.stamina - (over * dt) / stamina.sprint)
        : Math.min(1, this.stamina + dt / stamina.recover);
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
    else if (
      habitat.heightRange?.(
        this.x,
        this.z,
        _range,
        this.dive,
        this.rise,
        this.bedGap
      )
    ) {
      min = _range.min;
      max = _range.max;
      const reach = this.speed * (habitat.lookAhead ?? 0);
      for (let i = 1; reach > 0 && i <= LOOK_AHEAD_SAMPLES; i++) {
        const ahead = (reach * i) / LOOK_AHEAD_SAMPLES;
        const x = this.x + Math.sin(this.heading) * ahead;
        const z = this.z + Math.cos(this.heading) * ahead;
        if (
          !habitat.heightRange(
            x,
            z,
            _range,
            this.dive,
            this.rise,
            this.bedGap
          ) ||
          _range.min <= min
        )
          continue;
        min = _range.min;
        max = Math.max(max, _range.max);
      }
    }

    let surfacing = false;
    if (!this.stranded && !Number.isNaN(this.surfaceDepth) && habitat.surface) {
      const surface = habitat.surface(this.x, this.z, this.probe);
      if (surface !== null) {
        max = surface - this.surfaceDepth;
        min = Math.min(min, max);
        surfacing = true;
      }
    }

    const climb = settings.climbSpeed ?? 0;
    const snap = climb > 0 ? 0 : SNAP_DISTANCE;
    // Once falling, it falls on into the water until it reaches its range.
    const falling = this.verticalSpeed < -Math.max(climb, SNAP_DISTANCE);
    if (!habitat.flies && this.y > max + snap && (falling || this.inAir())) {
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

    const target = surfacing ? max : min + this.goalLevel * (max - min);
    // Up at the surface, it rides the swell rather than climbing to it.
    if (surfacing && Math.abs(target - this.y) < RIDE_REACH) {
      const before = this.y;
      this.y += (target - this.y) * (1 - Math.exp(-dt / RIDE_SMOOTHING));
      this.verticalSpeed = (this.y - before) / dt;
      return;
    }
    if (climb <= 0) {
      this.y = target;
      this.verticalSpeed = 0;
      return;
    }

    // A creature that pitches climbs no steeper than its nose can point.
    const steepest = settings.pitch
      ? Math.min(
          this.steep ? Infinity : climb,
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
    // Above its range in the water, as after a breath, it swims back down.
    if (
      !habitat.flies &&
      this.y > max &&
      this.y - this.verticalSpeed * dt <= max
    ) {
      this.y = max;
      this.verticalSpeed = Math.min(this.verticalSpeed, 0);
    }
  }

  /** Whether it is above the water, for a swimmer that knows the surface;
   *  above its height range, for any other. */
  private inAir(): boolean {
    const { habitat } = this;
    if (!habitat.swims || !habitat.surface) return true;
    const surface = habitat.surface(this.x, this.z, this.probe);
    return surface === null || this.y > surface + AIR_MARGIN;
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

    // One that cannot stop turns back rather than stalling.
    if (!this.hover && (this.settings.cruiseSpeed ?? 0) > 0)
      for (let i = 0; i < TURN_BACK_ANGLES.length; i++)
        for (let side = 0; side < 2; side++) {
          const sign = side === 0 ? this.detourSign : -this.detourSign;
          const direction = toGoal + TURN_BACK_ANGLES[i] * sign;
          if (!this.canStep(direction, probe)) continue;
          this.detourSign = sign;
          return direction;
        }

    this.blocked = true;
    return this.heading;
  }

  /** Alarms it at the player by its `skittish` chance as they come close. */
  private startle(): void {
    const { skittish } = this.settings;
    if (!skittish || !this.world.playerSeen(_player)) return;
    const distance = this.distanceTo(_player.x, _player.y, _player.z);
    if (distance > skittish.distance) {
      if (distance > skittish.distance * SKITTISH_RESET)
        this.nearPlayer = false;
      return;
    }
    if (this.nearPlayer) return;
    this.nearPlayer = true;
    if (this.random() >= skittish.chance * (1 - this.growth)) return;
    const [least, most] = skittish.time;
    this.alarm(
      _player.x,
      _player.y,
      _player.z,
      least + (most - least) * this.random()
    );
  }

  /** Alarms it at the player as they touch its body, by its `touch`. */
  private touched(dt: number): void {
    const { touch } = this.settings;
    if (!touch) return;
    if (this.untouched > 0) {
      this.untouched = Math.max(0, this.untouched - dt);
      return;
    }
    if (!this.world.playerSeen(_player)) return;
    const gap = this.bodyOffset(_player);
    if (gap < 0) return;
    const body = this.settings.body!;
    if (gap > body.radius * this.scale + touch.gap) return;
    const [least, most] = touch.time;
    this.alarm(
      _player.x,
      _player.y,
      _player.z,
      least + (most - least) * this.random()
    );
  }

  /**
   * Puts the offset from the nearest point of its `body`'s middle line to
   * `point` into `_offset`, and returns its length. −1 without a body.
   */
  private bodyOffset(point: Vector3): number {
    const body = this.settings.body;
    if (!body) return -1;
    const { scale } = this;
    const flat = Math.cos(this.pitch);
    _axis.set(
      Math.sin(this.heading) * flat,
      Math.sin(this.pitch),
      Math.cos(this.heading) * flat
    );
    const px = point.x - this.x;
    const py = point.y - this.y;
    const pz = point.z - this.z;
    const along = Math.max(
      -body.tail * scale,
      Math.min(body.nose * scale, px * _axis.x + py * _axis.y + pz * _axis.z)
    );
    _offset.set(
      px - _axis.x * along,
      py - _axis.y * along,
      pz - _axis.z * along
    );
    return _offset.length();
  }

  /** Metres it keeps from a group mate of length `length`. 0 keeps none. */
  private room(length: number): number {
    const space = this.settings.space;
    return space ? (space * (this.length + length)) / 2 : 0;
  }

  /** Turns `direction` aside from group mates close ahead of it. */
  private avoid(direction: number): number {
    const group = this.group;
    if (!group || !this.settings.space) return direction;
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    let turn = 0;
    const { members } = group;
    for (let i = 0; i < members.length; i++) {
      const mate = members[i];
      if (mate === this) continue;
      const look = this.room(mate.length) * AVOID_LOOK;
      const ox = mate.x - this.x;
      const oz = mate.z - this.z;
      const ahead = ox * sin + oz * cos;
      if (ahead <= 0) continue;
      const d = this.distanceTo(mate.x, mate.y, mate.z);
      if (d >= look) continue;
      const side = ox * cos - oz * sin;
      turn -= (side < 0 ? -1 : 1) * (1 - d / look);
    }
    return direction + Math.max(-1, Math.min(1, turn)) * AVOID_TURN;
  }

  /** Moves it with its knock, as far as its habitat allows, and lets the
   *  knock die away. */
  private slide(dt: number): void {
    const { knockX, knockZ } = this;
    if (knockX === 0 && knockZ === 0) return;
    const x = this.x + knockX * dt;
    const z = this.z + knockZ * dt;
    if (this.habitat.canBe(x, z)) {
      this.x = x;
      this.z = z;
    }
    const fade = Math.exp(-dt / KNOCK_FADE);
    this.knockX = Math.abs(knockX * fade) < 0.01 ? 0 : knockX * fade;
    this.knockZ = Math.abs(knockZ * fade) < 0.01 ? 0 : knockZ * fade;
  }

  /** Pushes its body out to PLAYER_GAP from the player's eye while
   *  `keepClear` is set, as far as its habitat allows. */
  private clearPlayer(): void {
    const body = this.settings.body;
    if (!this.keepClear || !body || !this.world.playerSeen(_player)) return;
    let gap = this.bodyOffset(_player);
    let ox = _offset.x;
    const oy = _offset.y;
    let oz = _offset.z;
    const need = body.radius * this.scale + PLAYER_GAP;
    if (gap >= need) return;
    if (gap < 1e-4) {
      ox = _axis.z;
      oz = -_axis.x;
      gap = 1;
    }
    const push = (need - gap) / gap;
    const x = this.x - ox * push;
    const z = this.z - oz * push;
    if (!this.habitat.canBe(x, z)) return;
    this.x = x;
    this.z = z;
    if (this.habitat.swims) this.y -= oy * push;
  }

  /** Eases it out of any group mate it overlaps, as far as its habitat allows. */
  private keepApart(dt: number): void {
    const group = this.group;
    if (!group || !this.settings.space) return;
    const share = Math.min(1, AVOID_PUSH * dt) / 2;
    const { members } = group;
    for (let i = 0; i < members.length; i++) {
      const mate = members[i];
      if (mate === this) continue;
      const room = this.room(mate.length);
      const d = this.distanceTo(mate.x, mate.y, mate.z);
      if (d >= room) continue;
      const ox = this.x - mate.x;
      const oz = this.z - mate.z;
      const flat = Math.hypot(ox, oz);
      if (flat < 1e-3) continue;
      const push = ((room - d) * share) / flat;
      const x = this.x + ox * push;
      const z = this.z + oz * push;
      if (!this.habitat.canBe(x, z)) continue;
      this.x = x;
      this.z = z;
    }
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
    return (this.outside || this.wide) && this.habitat.canPass
      ? this.habitat.canPass(x, z)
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
