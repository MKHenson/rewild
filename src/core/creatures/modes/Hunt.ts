import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { DEFAULT_SET } from '../../animation/AnimationController';
import { Attack } from '../Attack';
import { AttackSettings, HuntSettings } from '../CreaturePresets';
import { DamageSource } from '../Health';
import { IMovementMode, MovementSystem, wrapAngle } from '../MovementSystem';
import { Prey, closestMember, createPreySample } from '../Prey';

/** Outscores shoal and wander, and loses to seek, evade and an alarm, so a
 *  hunter that is itself hunted flees. */
export const HUNT_SCORE = 1.8;
/** Seconds between looks for prey while it rests. */
export const HUNT_SEARCH_INTERVAL = 0.5;
/** Radians off its heading it steers at most in one step, so it turns at
 *  full rate without slowing for the turn. */
const TURN_STEP = 0.5;
/** Metres ahead it steers at, past any arrival. */
const STEER_AHEAD = 10;
/** Radians off its prey it counts as facing it, and starts its run. */
const FACING = 0.2;
/** Radians off its prey within which it turns the short way to face it.
 *  Past this it turns either way by chance. */
const SHORT_TURN = Math.PI / 4;
/** Metres from its spot it counts as there. */
const AT_SPOT = 2;
/** Seconds over its move to its spot, or its turn, it allows before it
 *  gives up on it. */
const PHASE_SLACK = 2;
/** Spots round its prey it tries before it takes one outside its habitat. */
const SPOT_TRIES = 6;
/** Radians between the sides pack members take, so any number spreads
 *  round the prey without bunching. */
const PACK_SPREAD = Math.PI * (3 - Math.sqrt(5));
/** Radians either way a pack member's spot wanders from its side. */
const PACK_JITTER = Math.PI / 6;

/** A hunt members of one group share: the prey, and the side each takes. */
export class PackHunt {
  /** Members that have joined, so the next takes the next side. */
  size = 0;

  constructor(
    readonly prey: Prey,
    /** Radians round the prey of the first member's side. */
    readonly side: number
  ) {}
}

export type HuntPhase = 'rest' | 'place' | 'turn' | 'run';

/**
 * Hunts prey from the world's prey: after a rest it picks the prey it wants
 * most within reach and inside its habitat. Then, run by run, it moves fast to
 * a spot `standoff` metres from the prey on its own side, sweeps round to face
 * it, and charges the nearest member, attacking as it comes within reach. A
 * run ends on a bite, as it passes its target, or on time. A kill, its last
 * run or losing the prey ends the hunt and starts a rest.
 *
 * It digests as it goes, and a kill fills it by the meal its kind makes. Past
 * its rest, each look for prey starts a hunt by a chance that grows with its
 * hunger, and the hungrier it is the further it looks. A full one does not
 * hunt.
 *
 * With `pack` set, a member of a group that starts a hunt calls the others
 * near it, and each joins by a chance of its own hunger. Pack members run
 * from sides spread round the prey. One that strays from its group hunts
 * alone.
 */
export class Hunt implements IMovementMode {
  readonly name = 'hunt';
  phase: HuntPhase = 'rest';
  /** Seconds left of the phase. NaN until the first rest is picked. */
  timer = NaN;
  runsLeft = 0;
  /** Members it has killed. */
  kills = 0;
  /** 0 empty to 1 full. NaN until its first step picks one at random. */
  fullness = NaN;
  prey: Prey | null = null;
  readonly attack: Attack;

  /** The group hunt it is in, if any. */
  pack: PackHunt | null = null;

  private search = 0;
  private hurried = false;
  /** Its turn in its pack, which sets its side. */
  private slot = 0;
  private spotX = 0;
  private spotZ = 0;
  private turnSign = 1;
  /** Metres to the nearest member at the last step of a run. */
  private lastDistance = Infinity;
  private readonly sample = createPreySample();
  private readonly centre = new Vector3();

  constructor(
    readonly settings: HuntSettings,
    attack: AttackSettings,
    private readonly source: DamageSource
  ) {
    this.attack = new Attack(attack);
  }

  /** 1 empty to 0 full. */
  get hunger(): number {
    return Number.isNaN(this.fullness) ? 0 : 1 - this.fullness;
  }

  /** Ends its rest, and its next look for prey hunts whatever its hunger. */
  hurry(): void {
    if (this.phase === 'rest') this.timer = 0;
    this.search = 0;
    this.hurried = true;
  }

  score(system: MovementSystem): number {
    const dt = system.dt;
    if (Number.isNaN(this.fullness)) this.fullness = system.random();
    this.fullness = Math.max(0, this.fullness - dt / this.settings.digest);
    if (this.phase === 'rest') {
      if (Number.isNaN(this.timer)) this.rest(system);
      this.timer -= dt;
      this.search -= dt;
      if (this.timer > 0 || this.search > 0) return 0;
      this.search = HUNT_SEARCH_INTERVAL;
      if (!this.hurried && !this.eager(system)) return 0;
      if (!this.pick(system)) return 0;
      this.hurried = false;
      return HUNT_SCORE;
    }
    if (!this.follow(system)) {
      this.end(system);
      return 0;
    }
    return HUNT_SCORE;
  }

  enter(): void {}

  exit(system: MovementSystem): void {
    if (this.settings.locomotion) system.animator?.setLocomotion(DEFAULT_SET);
  }

  update(dt: number, system: MovementSystem): void {
    if (this.attack.update(dt)) this.strike(system);
    if (!this.prey) return;
    this.timer -= dt;

    if (this.phase === 'place') this.place(system);
    else if (this.phase === 'turn') this.turn(system);
    else if (this.phase === 'run') this.run(system);
  }

  serialize(): BehaviourState {
    return {
      phase: 'rest',
      timer: this.phase === 'rest' ? this.timer : 0,
      fullness: this.fullness,
    };
  }

  restore(state: BehaviourState): void {
    this.phase = 'rest';
    this.prey = null;
    this.pack = null;
    if (typeof state.timer === 'number') this.timer = state.timer;
    if (typeof state.fullness === 'number') this.fullness = state.fullness;
  }

  /** Whether this look for prey starts a hunt: at `eagerness` a second at its
   *  hungriest, scaled by its hunger. */
  private eager(system: MovementSystem): boolean {
    const rate = this.settings.eagerness * this.hunger;
    return system.random() < 1 - Math.exp(-rate * HUNT_SEARCH_INTERVAL);
  }

  /** Picks prey to hunt. False when none is near. */
  private pick(system: MovementSystem): boolean {
    const { sample, settings } = this;
    if (
      !system.world.nearestPrey(
        system.x,
        system.y,
        system.z,
        settings.prey,
        settings.radius +
          this.hunger *
            ((settings.starvingRadius ?? settings.radius) - settings.radius),
        sample,
        system.habitat
      )
    )
      return false;
    this.prey = sample.prey;
    this.centre.set(sample.x, sample.y, sample.z);
    this.runsLeft = settings.runs;
    if (settings.pack && system.group) this.lead(system);
    this.startPlace(system);
    return true;
  }

  /** Joins its group's pack hunt if one is on near it, else starts one and
   *  calls the members within `pack` metres. */
  private lead(system: MovementSystem): void {
    const group = system.group!;
    const on = group.pack;
    const reach = this.settings.pack!;
    if (on && on.prey.count > 0 && packNear(group.members, on, system, reach)) {
      this.enterPack(on);
      this.prey = on.prey;
      on.prey.centre(this.centre);
      return;
    }
    const { centre } = this;
    const pack = new PackHunt(
      this.prey!,
      Math.atan2(system.x - centre.x, system.z - centre.z)
    );
    group.pack = pack;
    this.enterPack(pack);
    const { members } = group;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      if (member === system) continue;
      const hunt = huntOf(member);
      if (!hunt || hunt.phase !== 'rest') continue;
      if (member.distanceTo(system.x, system.y, system.z) > reach) continue;
      if (member.random() >= hunt.hunger) continue;
      hunt.join(member, pack);
    }
  }

  /** Answers a pack mate's call: hunts its prey from the next side. */
  join(system: MovementSystem, pack: PackHunt): void {
    if (!pack.prey.centre(this.centre)) return;
    this.prey = pack.prey;
    this.runsLeft = this.settings.runs;
    this.hurried = false;
    this.enterPack(pack);
    this.startPlace(system);
  }

  private enterPack(pack: PackHunt): void {
    this.pack = pack;
    this.slot = pack.size++;
  }

  /** Reads where the prey is. False once it is gone or out of reach. */
  private follow(system: MovementSystem): boolean {
    const { prey, centre } = this;
    if (!prey || prey.count <= 0 || !prey.centre(centre)) return false;
    const distance =
      prey.count === 1
        ? prey.distance(0, system.x, system.y, system.z)
        : system.distanceTo(centre.x, centre.y, centre.z);
    return distance < this.settings.release;
  }

  private place(system: MovementSystem): void {
    const { spotX, spotZ } = this;
    system.aimAt(this.centre.y);
    this.head(system, this.bearing(system, spotX, spotZ), this.settings.speed);
    const there = Math.hypot(system.x - spotX, system.z - spotZ) < AT_SPOT;
    if (there || this.timer <= 0) this.startTurn(system);
  }

  private turn(system: MovementSystem): void {
    const { centre } = this;
    const bearing = this.bearing(system, centre.x, centre.z);
    if (Math.abs(bearing) < FACING || this.timer <= 0) {
      this.startRun(system);
      return;
    }
    system.aimAt(centre.y);
    this.head(system, this.turnSign * Math.PI, this.settings.speed);
  }

  /** Charges the nearest member without slowing, and starts its attack so
   *  the blow lands as the gap, closing at the rate measured, reaches its
   *  reach. */
  private run(system: MovementSystem): void {
    const { sample, attack } = this;
    if (!closestMember(this.prey!, system.x, system.y, system.z, sample)) {
      this.end(system);
      return;
    }
    const dt = system.dt;
    const closing =
      dt > 0 && this.lastDistance < Infinity
        ? Math.max(
            0,
            Math.min(system.speed, (this.lastDistance - sample.distance) / dt)
          )
        : 0;
    this.lastDistance = sample.distance;
    const bearing = this.bearing(system, sample.x, sample.z);
    system.aimAt(sample.y);
    this.head(system, bearing, system.settings.runSpeed);
    const { reach, hitAt } = attack.settings;
    if (attack.ready && sample.distance - closing * hitAt <= reach)
      attack.start(system.animator);
    const passed = Math.abs(bearing) > Math.PI / 2 && sample.distance > reach;
    if ((passed || this.timer <= 0) && !attack.attacking)
      this.startPlace(system);
  }

  /** The blow lands on the member nearest, if it is still within reach. */
  private strike(system: MovementSystem): void {
    const { prey, sample } = this;
    if (!prey) return;
    const { reach, damage } = this.attack.settings;
    if (!closestMember(prey, system.x, system.y, system.z, sample)) return;
    if (sample.distance > reach) return;
    system.sounds?.bite(sample.x, sample.y, sample.z);
    if (prey.damage(sample.index, damage, this.source)) {
      this.kills++;
      this.fullness = Math.min(
        1,
        this.fullness + (this.settings.meals[prey.kind] ?? 0)
      );
      this.end(system);
    } else this.startPlace(system);
  }

  /** Radians from its heading to (x, z), positive toward its +X. */
  private bearing(system: MovementSystem, x: number, z: number): number {
    return wrapAngle(Math.atan2(x - system.x, z - system.z) - system.heading);
  }

  /** Turns toward `bearing` at its full turn rate, keeping `speed`. */
  private head(system: MovementSystem, bearing: number, speed: number): void {
    const step = Math.max(-TURN_STEP, Math.min(TURN_STEP, bearing));
    const heading = system.heading + step;
    system.steerTo(
      system.x + Math.sin(heading) * STEER_AHEAD,
      system.z + Math.cos(heading) * STEER_AHEAD,
      speed,
      false
    );
  }

  /** Picks a spot `standoff` from its prey on its own side, inside its
   *  habitat if it can, and heads for it. Ends the hunt after its last run. */
  private startPlace(system: MovementSystem): void {
    if (this.settings.locomotion) system.animator?.setLocomotion(DEFAULT_SET);
    if (this.runsLeft <= 0) {
      this.end(system);
      return;
    }
    const { centre, settings, pack } = this;
    const side = pack
      ? pack.side + this.slot * PACK_SPREAD
      : Math.atan2(system.x - centre.x, system.z - centre.z);
    const spread = pack ? PACK_JITTER * 2 : Math.PI;
    for (let i = 0; i < SPOT_TRIES; i++) {
      const angle = side + (system.random() - 0.5) * spread;
      this.spotX = centre.x + Math.sin(angle) * settings.standoff;
      this.spotZ = centre.z + Math.cos(angle) * settings.standoff;
      if (system.habitat.canBe(this.spotX, this.spotZ)) break;
    }
    const distance = Math.hypot(system.x - this.spotX, system.z - this.spotZ);
    this.phase = 'place';
    this.timer = distance / settings.speed + PHASE_SLACK;
  }

  /** Turns the short way when its prey is near ahead, else either way by
   *  chance. */
  private startTurn(system: MovementSystem): void {
    const { centre } = this;
    const bearing = this.bearing(system, centre.x, centre.z);
    this.turnSign =
      Math.abs(bearing) < SHORT_TURN
        ? Math.sign(bearing) || 1
        : system.random() < 0.5
        ? -1
        : 1;
    this.phase = 'turn';
    this.timer = (Math.PI * 2) / system.settings.turnRate + PHASE_SLACK;
  }

  private startRun(system: MovementSystem): void {
    this.phase = 'run';
    this.timer = this.settings.runTime;
    this.lastDistance = Infinity;
    this.runsLeft--;
    if (this.settings.locomotion)
      system.animator?.setLocomotion(this.settings.locomotion);
  }

  private end(system: MovementSystem): void {
    if (this.phase === 'run' && this.settings.locomotion)
      system.animator?.setLocomotion(DEFAULT_SET);
    this.prey = null;
    this.pack = null;
    this.rest(system);
  }

  private rest(system: MovementSystem): void {
    const [min, max] = this.settings.rest;
    this.phase = 'rest';
    this.timer = min + system.random() * (max - min);
    this.search = 0;
  }
}

/** The hunt mode of a movement system, if it has one. */
function huntOf(system: MovementSystem): Hunt | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Hunt) return modes[i] as Hunt;
  return null;
}

/** Whether any of `members` within `reach` metres of `system` still hunts
 *  in `pack`. */
function packNear(
  members: MovementSystem[],
  pack: PackHunt,
  system: MovementSystem,
  reach: number
): boolean {
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    if (member === system || huntOf(member)?.pack !== pack) continue;
    if (member.distanceTo(system.x, system.y, system.z) <= reach) return true;
  }
  return false;
}
