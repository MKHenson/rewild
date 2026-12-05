import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { PlaySettings } from '../CreaturePresets';
import { IMovementMode, MovementSystem } from '../MovementSystem';
import { Prey, createPreySample } from '../Prey';
import { huntOf } from './Hunt';

/** Outscores roam and wander, and loses to hunt, seek, evade and an alarm. */
export const PLAY_SCORE = 1.6;
/** Seconds a called group mate takes to join, picked in this range. */
export const PLAY_ANSWER: [number, number] = [0.5, 3];
/** Seconds it follows one thing for, picked in this range. */
export const FOLLOW_TIME: [number, number] = [5, 10];
/** Leaps in a row, picked in this range. */
export const LEAPS: [number, number] = [1, 3];
/** Seconds it swims on between leaps in a row, picked in this range. */
const LEAP_GAP: [number, number] = [1.5, 3];
/** Seconds it swims on when it finds nothing to do. */
const CRUISE_TIME = 3;
/** Chances of each turn, as shares of their sum. */
const FOLLOW_WEIGHT = 0.4;
const LEAP_WEIGHT = 0.35;
const SLAP_WEIGHT = 0.25;
/** Body lengths it keeps beside what it follows. */
const FOLLOW_SIDE = 1.2;
/** Metres ahead it steers at while it swims on. */
const AHEAD = 10;
/** Share of its leash it comes back within before it plays on. */
const COME_BACK = 0.5;

export type PlayTurn = 'follow' | 'leap' | 'slap' | 'cruise' | 'return';

const _target = new Vector3();

/**
 * Bouts of play while it is calm and fed: turn by turn it follows a group
 * mate or something near, leaps one to a few times, or slaps its tail, as
 * its leap and tail slap allow. It keeps within its `leash` of home: past it
 * it swims back before it plays on. Starting a bout calls the group mates
 * near it, and each joins by chance. Between bouts it waits.
 */
export class Play implements IMovementMode {
  readonly name = 'play';
  /** Seconds left of its bout; 0 while it does not play. */
  bout = 0;
  turn: PlayTurn = 'cruise';
  /** What it follows: a group mate, or prey. */
  mate: MovementSystem | null = null;
  prey: Prey | null = null;
  /** Seconds until its next bout. NaN until its first step picks one. */
  wait = NaN;
  /** Seconds until it answers a group mate's call; NaN when not called. */
  private answer = NaN;
  /** Seconds left of its turn. */
  timer = 0;
  private leapsLeft = 0;
  private side = 1;
  private readonly sample = createPreySample();

  constructor(readonly settings: PlaySettings) {}

  get playing(): boolean {
    return this.bout > 0;
  }

  score(system: MovementSystem): number {
    const dt = system.dt;
    if (Number.isNaN(this.wait))
      this.wait = pick(this.settings.every, system.random()) * system.random();
    if (this.bout > 0) {
      this.bout -= dt;
      if (this.bout > 0 && this.calm(system)) return PLAY_SCORE;
      this.stop(system);
      return 0;
    }
    if (!Number.isNaN(this.answer)) {
      this.answer -= dt;
      if (this.answer > 0) return 0;
      this.answer = NaN;
      if (!this.calm(system)) return 0;
      this.begin(system);
      return PLAY_SCORE;
    }
    this.wait -= dt;
    if (this.wait > 0 || !this.calm(system)) return 0;
    this.begin(system);
    this.invite(system);
    return PLAY_SCORE;
  }

  /** Calls it to play, which it does a moment later if it is calm. */
  call(system: MovementSystem): void {
    if (this.bout > 0 || !Number.isNaN(this.answer)) return;
    this.answer = pick(PLAY_ANSWER, system.random());
  }

  enter(system: MovementSystem): void {
    this.next(system);
  }

  exit(): void {}

  update(dt: number, system: MovementSystem): void {
    this.timer -= dt;
    const { leash } = this.settings;
    if (this.turn === 'return' || this.fromHome(system) > leash) {
      if (this.fromHome(system) < leash * COME_BACK) this.next(system);
      else this.comeBack(system);
      return;
    }
    if (this.turn === 'follow') {
      if (this.timer <= 0 || !this.target()) this.next(system);
      else this.follow(system);
      return;
    }
    if (this.turn === 'leap') {
      this.ahead(system, this.settings.speed);
      if (this.timer > 0) return;
      if (this.leapsLeft > 0 && system.perform(system.leap)) {
        this.leapsLeft--;
        this.timer = pick(LEAP_GAP, system.random());
      } else this.next(system);
      return;
    }
    if (this.turn === 'slap' || this.timer <= 0) {
      this.next(system);
      return;
    }
    this.ahead(system, system.settings.walkSpeed);
  }

  serialize(): BehaviourState {
    return { wait: this.wait };
  }

  restore(state: BehaviourState): void {
    this.bout = 0;
    this.answer = NaN;
    if (typeof state.wait === 'number') this.wait = state.wait;
  }

  /** Not hurt, not hunting, and fed, with its group. */
  private calm(system: MovementSystem): boolean {
    if (system.alarmTime > 0 || system.group?.hungry) return false;
    const hunt = huntOf(system);
    if (!hunt) return true;
    return hunt.phase === 'rest' && 1 - hunt.hunger >= this.settings.fed;
  }

  private begin(system: MovementSystem): void {
    this.bout = pick(this.settings.length, system.random());
  }

  private stop(system: MovementSystem): void {
    this.bout = 0;
    this.mate = null;
    this.prey = null;
    this.wait = pick(this.settings.every, system.random());
  }

  /** Calls the group mates within `joinRadius`, each by `join`'s chance. */
  private invite(system: MovementSystem): void {
    const members = system.group?.members;
    if (!members) return;
    const { join, joinRadius } = this.settings;
    for (let i = 0; i < members.length; i++) {
      const mate = members[i];
      if (mate === system || mate.dead) continue;
      if (mate.distanceTo(system.x, system.y, system.z) > joinRadius) continue;
      if (system.random() >= join) continue;
      playOf(mate)?.call(mate);
    }
  }

  /** Picks its next turn by their weights, from those it can take. */
  private next(system: MovementSystem): void {
    this.mate = null;
    this.prey = null;
    const canFollow = this.pickTarget(system);
    const follow = canFollow ? FOLLOW_WEIGHT : 0;
    const leap = system.leap ? LEAP_WEIGHT : 0;
    const slap = system.tailSlap ? SLAP_WEIGHT : 0;
    const roll = system.random() * (follow + leap + slap);
    if (roll < follow) {
      this.turn = 'follow';
      this.timer = pick(FOLLOW_TIME, system.random());
      this.side = system.random() < 0.5 ? -1 : 1;
      return;
    }
    this.mate = null;
    this.prey = null;
    if (roll < follow + leap) {
      this.turn = 'leap';
      this.leapsLeft = Math.round(pick(LEAPS, system.random()));
      this.timer = 0;
      return;
    }
    if (slap > 0 && system.perform(system.tailSlap)) {
      this.turn = 'slap';
      return;
    }
    this.turn = 'cruise';
    this.timer = CRUISE_TIME;
  }

  /** Picks a group mate or prey near it to follow. False when none is. */
  private pickTarget(system: MovementSystem): boolean {
    const { settings, sample } = this;
    const radius = settings.followRadius;
    const members = system.group?.members;
    let count = 0;
    if (members)
      for (let i = 0; i < members.length; i++)
        if (near(system, members[i], radius)) count++;
    const found = system.world.nearestPrey(
      system.x,
      system.y,
      system.z,
      settings.follows,
      radius,
      sample,
      system.habitat
    );
    const inReach =
      found &&
      Math.hypot(sample.x - system.homeX, sample.z - system.homeZ) <=
        settings.leash;
    if (inReach && (count === 0 || system.random() < 0.5)) {
      this.prey = sample.prey;
      return true;
    }
    if (count === 0 || !members) return false;
    let n = Math.floor(system.random() * count);
    for (let i = 0; i < members.length; i++) {
      if (!near(system, members[i], radius)) continue;
      if (n-- > 0) continue;
      this.mate = members[i];
      return true;
    }
    return false;
  }

  /** Where what it follows is now, into _target. False once it is gone. */
  private target(): boolean {
    const { mate, prey } = this;
    if (mate) {
      if (mate.dead) return false;
      _target.set(mate.x, mate.y, mate.z);
      return true;
    }
    return !!prey && prey.count > 0 && prey.centre(_target);
  }

  /** Keeps beside what it follows, square to a mate's heading or its own,
   *  slowing as it comes alongside. */
  private follow(system: MovementSystem): void {
    const heading = this.mate ? this.mate.heading : system.heading;
    const offset = system.length * FOLLOW_SIDE * this.side;
    const x = _target.x + Math.cos(heading) * offset;
    const z = _target.z - Math.sin(heading) * offset;
    const distance = Math.hypot(x - system.x, z - system.z);
    const { walkSpeed } = system.settings;
    const speed = Math.max(
      walkSpeed * 0.5,
      Math.min(this.settings.speed, distance / 2)
    );
    system.aimAt(_target.y);
    system.steerTo(x, z, speed);
  }

  /** Metres from its home. */
  private fromHome(system: MovementSystem): number {
    return Math.hypot(system.x - system.homeX, system.z - system.homeZ);
  }

  /** Swims back toward its home. */
  private comeBack(system: MovementSystem): void {
    this.turn = 'return';
    this.mate = null;
    this.prey = null;
    system.steerTo(system.homeX, system.homeZ, this.settings.speed, false);
  }

  /** Swims straight on at `speed`. */
  private ahead(system: MovementSystem, speed: number): void {
    system.steerTo(
      system.x + Math.sin(system.heading) * AHEAD,
      system.z + Math.cos(system.heading) * AHEAD,
      speed,
      false
    );
  }
}

/** The play mode of a movement system, if it has one. */
export function playOf(system: MovementSystem): Play | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Play) return modes[i] as Play;
  return null;
}

function near(system: MovementSystem, mate: MovementSystem, radius: number) {
  return (
    mate !== system &&
    !mate.dead &&
    mate.distanceTo(system.x, system.y, system.z) <= radius
  );
}

function pick([min, max]: [number, number], t: number): number {
  return min + t * (max - min);
}
