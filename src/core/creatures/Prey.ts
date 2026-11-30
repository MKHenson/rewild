import { Vector3 } from 'rewild-common';
import { DamageSource } from './Health';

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

/** Where a predator may go. A habitat is one. */
export interface PreyRange {
  canBe(x: number, z: number): boolean;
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

  /**
   * The prey at (x, y, z) a predator wants most, into `out`: the nearest for
   * its appetite, within `reach` × its appetite. A lone one is measured to its
   * body, a group to its middle, which `out` holds. With `range`, only prey
   * whose middle is inside it.
   */
  nearest(
    x: number,
    y: number,
    z: number,
    appetite: Appetite,
    reach: number,
    out: PreySample,
    range: PreyRange | null = null
  ): boolean {
    let best = Infinity;
    for (let i = 0; i < this.prey.length; i++) {
      const prey = this.prey[i];
      const keen = appetite[prey.kind];
      if (!keen || keen <= 0 || prey.count <= 0) continue;
      if (!prey.centre(_position)) continue;
      if (range && !range.canBe(_position.x, _position.z)) continue;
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
