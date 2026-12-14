import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { InspectSettings } from '../CreaturePresets';
import { IMovementMode, MovementSystem, wrapAngle } from '../MovementSystem';
import { Appetite, PLAYER_PREY, createPreySample } from '../Prey';
import { huntOf } from './Hunt';

/** Outscores play and roam, and loses to hunt, seek, evade and an alarm. */
export const INSPECT_SCORE = 1.7;
/** Seconds between looks for a player to visit while it is curious. */
const SEARCH_INTERVAL = 1;
/** Seconds the player's speed is smoothed over. */
const PLAYER_EASE = 1;
/** Seconds it may take to come up to the player before it turns to them. */
const APPROACH_LIMIT = 20;
/** Seconds it circles for, and hangs still for, picked in these ranges. */
export const CIRCLE_TIME: [number, number] = [4, 7];
export const HANG_TIME: [number, number] = [3, 5];
/** Chance a turn with the player under water is a watch, and seconds it
 *  watches for, picked in this range. */
export const WATCH_CHANCE = 0.3;
export const WATCH_TIME: [number, number] = [5, 10];
/** Body lengths off the player it hangs, picked in this range. */
const HANG_BODIES: [number, number] = [1, 2];
/** Metres off the player it hangs, at the least. */
const HANG_MIN = 4;
/** Radians off facing the player it hangs at, so its head turns to them. */
export const HANG_ANGLE = 0.35;
/** m/s it drifts at as it hangs. */
export const HANG_DRIFT = 0.3;
/** Metres from its spot it counts as there. */
const AT_SPOT = 2;
/** Metres ahead it steers at as it hangs. */
const AHEAD = 5;
/** Chance it opens its mouth as it hangs, without `hover`. */
const MOUTH_CHANCE = 0.5;
/** Seconds between its bites at the player while it hovers still. */
export const MOUTH_EVERY: [number, number] = [2, 4];
/** m/s under which a hovering creature counts as still. */
const MOUTH_STILL = 1;
/** Radians ahead of itself on the circle it steers at. */
const CIRCLE_LEAD = 0.3;
/** Places round the player it tries for a spot. */
const SPOT_TRIES = 8;
/** Metres between the spots tried out from the player. */
const SPOT_STEP = 3;
/** Multiples of its radius past which a visit ends. */
const LEAVE_FAR = 1.5;
/** Metres under the surface the player counts as above the water within. */
const ABOVE_WATER = 0.3;
/** Chances of each turn, as shares of their sum. */
const CIRCLE_WEIGHT = 1;
const HANG_WEIGHT = 1;
const SPY_HOP_WEIGHT = 1.2;

const PLAYER_ONLY: Appetite = { [PLAYER_PREY]: 1 };
const _sample = createPreySample();

export type InspectTurn = 'approach' | 'circle' | 'hang' | 'watch' | 'spyhop';

/**
 * Visits a still player while it is curious. Its curiosity rises while it is
 * calm toward a level of its own. A visit leaves a share of it, and it rests a
 * while before it rises again. Fright takes it all. In a group, the group's
 * average curiosity decides: the member that finds the player brings every
 * calm mate near along. Through a visit it circles the player, hangs a body
 * length or two off three-quarters on, opening its mouth now and then, and
 * spy hops while they are above the water. With `hover`, while they are
 * under it, it may stop still where it is and watch them; without, it keeps
 * swimming and its hang is a slow pass. It keeps its body clear of them. By
 * its `strike` chance, a visit it sees through ends with it hunting them.
 */
export class Inspect implements IMovementMode {
  readonly name = 'inspect';
  /** 0 to 1. NaN until its first step picks it. */
  curiosity = NaN;
  /** The curiosity it rises toward. NaN until its first step picks it. */
  level = NaN;
  /** Seconds left of its visit; 0 while it does not visit. */
  visit = 0;
  turn: InspectTurn = 'approach';
  /** Seconds left of its turn. */
  timer = 0;
  /** m/s the player is moving at, smoothed. */
  playerSpeed = 0;
  /** Seconds left before its curiosity rises again. */
  rest = 0;
  /** Visits the next still player near it, whatever its group's curiosity. */
  private provoked = false;
  private readonly player = new Vector3();
  private readonly last = new Vector3();
  /** Seconds it has watched the player for without losing them. */
  private watched = 0;
  private search = 0;
  private radius = 0;
  private sign = 1;
  private angle = 0;
  private spotX = 0;
  private spotZ = 0;
  /** Seconds into its hang it opens its mouth at. NaN when it does not. */
  private mouthAt = NaN;
  /** Seconds until it next bites at the player while it hovers still. */
  private mouthTimer = 0;

  /** `youth` is 0 for the largest of its kind to 1 for the smallest. */
  constructor(
    readonly settings: InspectSettings,
    private readonly youth = 0.5
  ) {}

  get visiting(): boolean {
    return this.visit > 0;
  }

  score(system: MovementSystem): number {
    const dt = system.dt;
    const { settings } = this;
    if (Number.isNaN(this.level)) {
      const [min, max] = settings.level;
      const t = (this.youth + system.random()) / 2;
      this.level = min + t * (max - min);
      if (Number.isNaN(this.curiosity))
        this.curiosity = this.level * system.random();
    }
    const seen = this.watch(dt, system);
    if (system.alarmTime > 0) {
      this.curiosity = 0;
      if (this.visiting) this.end(system, false);
      return 0;
    }
    const calm = this.calm(system);
    if (this.visiting) {
      this.visit -= dt;
      const far = settings.radius * LEAVE_FAR;
      if (this.visit <= 0 || !seen || !calm || this.distance(system) > far) {
        const done = this.visit <= 0 && seen && calm;
        this.end(system, true);
        if (done) this.strike(system);
        return 0;
      }
      return INSPECT_SCORE;
    }
    if (!calm) return 0;
    if (this.rest > 0) this.rest -= dt;
    else if (this.curiosity < this.level)
      this.curiosity = Math.min(
        this.level,
        this.curiosity + (this.level * dt) / settings.rise
      );
    this.search -= dt;
    if (this.search > 0) return 0;
    this.search = SEARCH_INTERVAL;
    if (!this.provoked && !(curiosityOf(system) >= settings.threshold))
      return 0;
    if (!seen || this.watched < PLAYER_EASE) return 0;
    if (this.playerSpeed > settings.still) return 0;
    if (this.distance(system) > settings.radius) return 0;
    if (!this.findCircleSpot(system, settings.circle[1])) return 0;
    this.start(system);
    const members = system.group?.members;
    if (members)
      for (let i = 0; i < members.length; i++)
        if (members[i] !== system) inspectOf(members[i])?.join(members[i]);
    return INSPECT_SCORE;
  }

  /** Comes along on a mate's visit, if it is calm and near enough the
   *  player. */
  join(system: MovementSystem): void {
    if (this.visiting || this.watched <= 0 || !this.calm(system)) return;
    if (this.distance(system) > this.settings.radius * LEAVE_FAR) return;
    this.start(system);
  }

  enter(system: MovementSystem): void {
    system.keepClear = true;
  }

  exit(system: MovementSystem): void {
    system.keepClear = false;
    system.hover = false;
  }

  update(dt: number, system: MovementSystem): void {
    this.timer -= dt;
    const { player } = this;
    const surface = system.habitat.surface?.(player.x, player.z, -1);
    system.aimAt(surface == null ? player.y : Math.min(player.y, surface));
    system.hover =
      !!this.settings.hover && (this.turn === 'hang' || this.turn === 'watch');
    if (this.turn === 'approach') this.approach(system);
    else if (this.turn === 'circle') this.circle(dt, system);
    else if (this.turn === 'hang') this.hang(system);
    else if (this.turn === 'watch') this.watchPlayer(system);
    else this.next(system);
    if (system.hover && system.speed < MOUTH_STILL) this.mouth(dt, system);
  }

  /** Bites at the player now and then, so a still look is not a gape. */
  private mouth(dt: number, system: MovementSystem): void {
    this.mouthTimer -= dt;
    if (this.mouthTimer > 0) return;
    this.mouthTimer = pick(MOUTH_EVERY, system.random());
    system.animator?.play('bite');
  }

  serialize(): BehaviourState {
    return { curiosity: this.curiosity, level: this.level };
  }

  restore(state: BehaviourState): void {
    this.visit = 0;
    if (typeof state.curiosity === 'number') this.curiosity = state.curiosity;
    if (typeof state.level === 'number') this.level = state.level;
  }

  /** Makes it as curious as can be, and look for the player at its next
   *  step. */
  provoke(): void {
    this.curiosity = 1;
    this.search = 0;
    this.rest = 0;
    this.provoked = true;
  }

  /** Whether the player is above the water, or out of it. */
  playerAbove(system: MovementSystem): boolean {
    const { player } = this;
    const surface = system.habitat.surface?.(player.x, player.z, -1);
    return surface == null || player.y > surface - ABOVE_WATER;
  }

  /** Reads the player and how fast they move. False when there is none. */
  private watch(dt: number, system: MovementSystem): boolean {
    const { player, last } = this;
    if (!system.world.playerPosition(player)) {
      this.watched = 0;
      return false;
    }
    if (this.watched > 0 && dt > 0) {
      const speed = player.distanceTo(last) / dt;
      this.playerSpeed +=
        (speed - this.playerSpeed) * (1 - Math.exp(-dt / PLAYER_EASE));
    }
    last.copy(player);
    this.watched += dt;
    return true;
  }

  /** Not frightened, not hunting, and its group not hungry. */
  private calm(system: MovementSystem): boolean {
    if (system.alarmTime > 0 || system.group?.hungry) return false;
    const hunt = huntOf(system);
    return !hunt || hunt.phase === 'rest';
  }

  private distance(system: MovementSystem): number {
    const { player } = this;
    return system.distanceTo(player.x, player.y, player.z);
  }

  private start(system: MovementSystem): void {
    this.visit = pick(this.settings.visit, system.random());
    this.turn = 'approach';
    this.timer = APPROACH_LIMIT;
    this.provoked = false;
  }

  private end(system: MovementSystem, satisfied: boolean): void {
    this.visit = 0;
    if (!satisfied) return;
    this.curiosity *= this.settings.after;
    this.rest = pick(this.settings.rest, system.random());
  }

  /** Turns on the player by its `strike` chance, whatever its hunger. */
  private strike(system: MovementSystem): void {
    const { strike, radius } = this.settings;
    if (!strike || system.random() >= strike) return;
    const hunt = huntOf(system);
    if (!hunt) return;
    const { x, y, z } = system;
    const reach = radius * LEAVE_FAR;
    if (!system.world.nearestPrey(x, y, z, PLAYER_ONLY, reach, _sample)) return;
    hunt.retaliate(system, _sample.prey!);
  }

  /** Picks its next turn by their weights, from those it can take. */
  private next(system: MovementSystem): void {
    if (
      this.settings.hover &&
      !this.playerAbove(system) &&
      system.random() < WATCH_CHANCE
    ) {
      this.turn = 'watch';
      this.timer = pick(WATCH_TIME, system.random());
      return;
    }
    const hop = system.spyHop && this.playerAbove(system) ? SPY_HOP_WEIGHT : 0;
    const roll = system.random() * (CIRCLE_WEIGHT + HANG_WEIGHT + hop);
    if (roll >= CIRCLE_WEIGHT + HANG_WEIGHT) {
      const spyHop = system.spyHop!;
      spyHop.lookX = this.player.x;
      spyHop.lookZ = this.player.z;
      if (system.perform(spyHop)) {
        this.turn = 'spyhop';
        return;
      }
      spyHop.lookX = NaN;
      spyHop.lookZ = NaN;
    }
    if (roll < CIRCLE_WEIGHT) this.startCircle(system);
    else this.startHang(system);
  }

  /** Comes up to a spot on its circle round the player. */
  private approach(system: MovementSystem): void {
    const { player, settings } = this;
    const near = this.distance(system) <= settings.circle[1] + AT_SPOT;
    if (near || this.timer <= 0) {
      this.next(system);
      return;
    }
    if (!this.findCircleSpot(system, settings.circle[1])) {
      system.steerTo(player.x, player.z, settings.speed);
      return;
    }
    system.steerTo(this.spotX, this.spotZ, settings.speed);
  }

  private startCircle(system: MovementSystem): void {
    const { player, settings } = this;
    const [min, max] = settings.circle;
    this.radius = min + system.random() * (max - min);
    this.angle = Math.atan2(system.x - player.x, system.z - player.z);
    this.sign = system.random() < 0.5 ? -1 : 1;
    this.turn = 'circle';
    this.timer = pick(CIRCLE_TIME, system.random());
  }

  /** Swims round the player at its radius, turning back where its way
   *  round leaves where it can be. */
  private circle(dt: number, system: MovementSystem): void {
    if (this.timer <= 0) {
      this.next(system);
      return;
    }
    const { player, radius, settings } = this;
    this.angle = wrapAngle(
      this.angle + (this.sign * settings.speed * dt) / radius
    );
    for (let tries = 0; tries < 2; tries++) {
      const lead = this.angle + this.sign * CIRCLE_LEAD;
      const x = player.x + Math.sin(lead) * radius;
      const z = player.z + Math.cos(lead) * radius;
      if (system.habitat.canBe(x, z)) {
        system.steerTo(x, z, settings.speed, false);
        return;
      }
      this.sign = -this.sign;
    }
    this.startHang(system);
  }

  /** Picks a spot a body length or two off the player on its own side, as
   *  near them as it can be. */
  private startHang(system: MovementSystem): void {
    const { player, settings } = this;
    const bodies = pick(HANG_BODIES, system.random());
    const near = Math.max(HANG_MIN, system.length * bodies);
    const bearing = Math.atan2(system.x - player.x, system.z - player.z);
    this.spotX = system.x;
    this.spotZ = system.z;
    for (let d = near; d <= settings.circle[1]; d += SPOT_STEP) {
      const x = player.x + Math.sin(bearing) * d;
      const z = player.z + Math.cos(bearing) * d;
      if (!system.habitat.canBe(x, z)) continue;
      this.spotX = x;
      this.spotZ = z;
      break;
    }
    this.sign = system.random() < 0.5 ? -1 : 1;
    this.turn = 'hang';
    this.timer = pick(HANG_TIME, system.random());
    this.mouthAt =
      !this.settings.hover && system.random() < MOUTH_CHANCE
        ? this.timer * system.random()
        : NaN;
  }

  /** Goes to its spot, then drifts there three-quarters on to the player,
   *  opening its mouth once if it is to. */
  private hang(system: MovementSystem): void {
    if (this.timer <= 0) {
      this.next(system);
      return;
    }
    const { player, spotX, spotZ, settings } = this;
    if (Math.hypot(spotX - system.x, spotZ - system.z) > AT_SPOT) {
      system.steerTo(spotX, spotZ, settings.speed);
      return;
    }
    const facing =
      Math.atan2(player.x - system.x, player.z - system.z) +
      HANG_ANGLE * this.sign;
    system.steerTo(
      system.x + Math.sin(facing) * AHEAD,
      system.z + Math.cos(facing) * AHEAD,
      HANG_DRIFT,
      false
    );
    if (this.timer < this.mouthAt) {
      system.animator?.play('bite');
      this.mouthAt = NaN;
    }
  }

  /** Stops still where it is, its head turned to the player. */
  private watchPlayer(system: MovementSystem): void {
    if (this.timer <= 0) this.next(system);
    else system.halt();
  }

  /** Finds the spot on a circle of `radius` round the player nearest it
   *  that it can be at. False when there is none. */
  private findCircleSpot(system: MovementSystem, radius: number): boolean {
    const { player } = this;
    const bearing = Math.atan2(system.x - player.x, system.z - player.z);
    for (let i = 0; i < SPOT_TRIES; i++) {
      const turn = Math.ceil(i / 2) * (i & 1 ? 1 : -1);
      const angle = bearing + (turn * Math.PI) / (SPOT_TRIES / 2);
      const x = player.x + Math.sin(angle) * radius;
      const z = player.z + Math.cos(angle) * radius;
      if (!system.habitat.canBe(x, z)) continue;
      this.spotX = x;
      this.spotZ = z;
      return true;
    }
    return false;
  }
}

/** The inspect mode of a movement system, if it has one. */
export function inspectOf(system: MovementSystem): Inspect | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Inspect) return modes[i] as Inspect;
  return null;
}

/** The average curiosity of the members that have one. NaN with none. */
export function groupCuriosity(members: readonly MovementSystem[]): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < members.length; i++) {
    const curiosity = inspectOf(members[i])?.curiosity ?? NaN;
    if (Number.isNaN(curiosity)) continue;
    sum += curiosity;
    count++;
  }
  return count > 0 ? sum / count : NaN;
}

/** Its group's average curiosity, or its own alone. */
function curiosityOf(system: MovementSystem): number {
  const members = system.group?.members;
  if (members) return groupCuriosity(members);
  return inspectOf(system)?.curiosity ?? NaN;
}

function pick([min, max]: [number, number], t: number): number {
  return min + t * (max - min);
}
