import { Vector3 } from 'rewild-common';
import type { Captor } from './Grip';
import { DamageSource } from './Health';
import type { HeightRange } from './Habitat';

/** The kind the player is hunted as. */
export const PLAYER_PREY = 'player';

/**
 * Something a predator may hunt: a creature, the player, or a school, which
 * answers per member index.
 */
export interface Prey {
  /** A template name, or PLAYER_PREY. */
  readonly kind: string;
  /** Members alive. One for a creature or the player. */
  readonly count: number;
  /** Where member `i` is, into `out`. False while it cannot be hunted. */
  position(i: number, out: Vector3): boolean;
  /** Metres from (x, y, z) to member `i`'s body. */
  distance(i: number, x: number, y: number, z: number): number;
  /** The middle of the group, into `out`; member 0 for a lone one. */
  centre(out: Vector3): boolean;
  /** A blow to member `i`. True when it kills it. */
  damage(i: number, amount: number, source: DamageSource): boolean;
  /** Metres from a member's place to the edge of its body, or a bound on it
   *  when `hit` tests the body itself. Left out, 0. */
  readonly radius?: number;
  /**
   * How far along the stroke from `a` to `b`, 0 to 1, it first comes within
   * `reach` metres of member `i`'s body, or −1 when it misses. Left out, the
   * body is the sphere of `radius`.
   */
  hit?(i: number, a: Vector3, b: Vector3, reach: number): number;
  /** Takes dead member `i`'s body out of the world, as the player keeps it.
   *  False when there is none to take. */
  take?(i: number): boolean;
  /** Bites left on member `i`'s dead body; 0 while it lives, and for prey
   *  that leaves none. A body with bites left still counts in `count`. */
  bites?(i: number): number;
  /** Takes a bite of member `i`'s dead body: the share of a full-size body
   *  it was, 0 once none is left. The last bite takes the body away. */
  eat?(i: number): number;
  /** `captor` takes member `i` in its jaws; each struggle breaks it free by
   *  the chance `struggle`. False when it cannot be held. */
  grab?(i: number, captor: Captor, struggle: number): boolean;
  /** Member `i` holds on to `captor` by its own choice, as the player to a
   *  fin; any struggle lets go. False when it cannot. */
  holdOn?(i: number, captor: Captor): boolean;
  /** Whether `captor` still holds member `i`. */
  holds?(i: number, captor: Captor): boolean;
  /** `captor` lets go of member `i`. */
  letGo?(i: number, captor: Captor): void;
  /** 0 unhurt to 1 at no health, for member `i`. Left out, 0. */
  hurt?(i: number): number;
  /** A blow from a body moving along (dirX, dirZ) knocks member `i` that
   *  way at `speed` m/s. */
  knock?(i: number, dirX: number, dirZ: number, speed: number): void;
}

/** What a predator wants besides its appetite: hurt prey, and bodies. */
export interface Taste {
  wounded?: { below: number; appetite: Appetite };
  carrion?: { appetite: number };
}

/** How many times keener a predator is on prey of a kind it hunts for each
 *  share of its health the prey has lost: half its health makes it 2.5
 *  times as keen. */
export const HURT_APPETITE = 3;

/** How keen a predator is on `prey`, by its appetite, the prey's hurt and
 *  its taste. */
export function keenness(
  prey: Prey,
  appetite: Appetite,
  taste: Taste | null
): number {
  let keen = appetite[prey.kind] ?? 0;
  if (keen > 0 && prey.hurt) keen *= 1 + HURT_APPETITE * prey.hurt(0);
  if (!taste) return keen;
  const { wounded } = taste;
  const bloodied = wounded?.appetite[prey.kind];
  if (bloodied && prey.hurt && 1 - prey.hurt(0) < wounded!.below)
    keen = Math.max(keen, bloodied);
  const { carrion } = taste;
  if (carrion && (prey.bites?.(0) ?? 0) > 0)
    keen = Math.max(keen, carrion.appetite);
  return keen;
}

/** How keen a predator is on each kind: it notices prey within its reach ×
 *  the kind's appetite. Kinds left out it ignores. */
export type Appetite = Record<string, number>;

/** The prey a query found. */
export interface PreySample {
  prey: Prey | null;
  /** The member, for `closestMember`. */
  index: number;
  x: number;
  y: number;
  z: number;
  /** Metres from the point asked about. */
  distance: number;
}

export function createPreySample(): PreySample {
  return { prey: null, index: 0, x: 0, y: 0, z: 0, distance: 0 };
}

/** Metres above the water surface a swimmer's prey may be, as the player's
 *  eye is while it swims. */
export const PREY_ABOVE_SURFACE = 1.5;
/** Metres under the bottom of a swimmer's band its prey may be, as a lunge
 *  reaches. */
export const PREY_BELOW_BAND = 2;

/** Where a predator may go. A habitat is one. */
export interface PreyRange {
  canBe(x: number, z: number): boolean;
  /** The water surface at (x, z) for a swimmer, as `Habitat.surface`. */
  surface?(x: number, z: number, probe: number): number | null;
  /** Its heights over (x, z), as `Habitat.heightRange`. */
  heightRange?(x: number, z: number, out: HeightRange, dive?: number): boolean;
}

const _band: HeightRange = { min: 0, max: 0 };

/** Whether a predator in `range` can reach prey at (x, y, z): inside it, and
 *  for a swimmer, no higher than just above the surface nor deeper than just
 *  under its band, `dive` metres deeper as it hunts. */
export function inRange(
  range: PreyRange,
  x: number,
  y: number,
  z: number,
  dive = 0
): boolean {
  if (!range.canBe(x, z)) return false;
  const surface = range.surface?.(x, z, -1);
  if (surface == null) return true;
  if (y > surface + PREY_ABOVE_SURFACE) return false;
  return (
    !range.heightRange?.(x, z, _band, dive) || y >= _band.min - PREY_BELOW_BAND
  );
}

const _position = new Vector3();

/**
 * Member of `prey` nearest (x, y, z), into `out`, with its place and the
 * distance to its body. False when none can be hunted.
 */
export function closestMember(
  prey: Prey,
  x: number,
  y: number,
  z: number,
  out: PreySample
): boolean {
  let best = Infinity;
  for (let i = 0; i < prey.count; i++) {
    if (!prey.position(i, _position)) continue;
    const distance = prey.distance(i, x, y, z);
    if (distance >= best) continue;
    best = distance;
    out.prey = prey;
    out.index = i;
    out.x = _position.x;
    out.y = _position.y;
    out.z = _position.z;
    out.distance = distance;
  }
  return best < Infinity;
}

/** The prey predators hunt. Each registers itself while it is about. */
export class PreyField {
  private readonly prey: Prey[] = [];

  add(prey: Prey): void {
    if (!this.prey.includes(prey)) this.prey.push(prey);
  }

  remove(prey: Prey): void {
    const index = this.prey.indexOf(prey);
    if (index > -1) this.prey.splice(index, 1);
  }

  get size(): number {
    return this.prey.length;
  }

  /** The `i`th prey registered. */
  at(i: number): Prey {
    return this.prey[i];
  }

  /**
   * The prey at (x, y, z) a predator wants most, into `out`: the nearest for
   * its appetite, within `reach` × its appetite. A lone one is measured to its
   * body, a group to its middle, which `out` holds. With `range`, only prey
   * whose middle is inside it. `taste` adds to its appetite.
   */
  nearest(
    x: number,
    y: number,
    z: number,
    appetite: Appetite,
    reach: number,
    out: PreySample,
    range: PreyRange | null = null,
    dive = 0,
    taste: Taste | null = null
  ): boolean {
    let best = Infinity;
    for (let i = 0; i < this.prey.length; i++) {
      const prey = this.prey[i];
      if (prey.count <= 0) continue;
      const keen = keenness(prey, appetite, taste);
      if (keen <= 0) continue;
      if (!prey.centre(_position)) continue;
      if (range && !inRange(range, _position.x, _position.y, _position.z, dive))
        continue;
      const distance =
        prey.count === 1
          ? prey.distance(0, x, y, z)
          : Math.hypot(_position.x - x, _position.y - y, _position.z - z);
      const scaled = distance / keen;
      if (scaled >= reach || scaled >= best) continue;
      best = scaled;
      out.prey = prey;
      out.index = 0;
      out.x = _position.x;
      out.y = _position.y;
      out.z = _position.z;
      out.distance = distance;
    }
    return best < Infinity;
  }
}

/** The prey of the running game. */
export const gamePrey = new PreyField();
