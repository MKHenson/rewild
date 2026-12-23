import { Vector3 } from 'rewild-common';

/** Something that frightens creatures. */
export interface Threat {
  /** Where it is into `out`; false while it is nowhere. */
  position(out: Vector3): boolean;
  /** Its point nearest (x, y, z) into `out`, for a threat spread over many
   *  bodies; false when none is within `reach` metres. Left out, `position`. */
  nearest?(
    x: number,
    y: number,
    z: number,
    reach: number,
    out: Vector3
  ): boolean;
  /** Scales the distance creatures fear it from. 1 for the player. */
  readonly fright: number;
  /** Whether creatures of `kind` fear it. Left out, every kind does. */
  frightens?(kind: string): boolean;
  /** m/s added to how fast it seems to move, as a sudden thrust does. */
  jolt?: number;
  /** True for the player, whom a creature that fears only predators ignores. */
  readonly player?: boolean;
}

/** The threat a query found. */
export interface ThreatSample {
  x: number;
  y: number;
  z: number;
  /** Metres from the point asked about. */
  distance: number;
  fright: number;
  threat: Threat | null;
}

export function createThreatSample(): ThreatSample {
  return { x: 0, y: 0, z: 0, distance: 0, fright: 1, threat: null };
}

const _position = new Vector3();

/** The threats creatures fear. Each registers itself while it is about. */
/** How much less a creature feels a predator straight under it: it notices
 *  it only within 1 / (1 + BELOW_BLIND) of its usual distance. */
export const BELOW_BLIND = 1.5;

export class ThreatField {
  private readonly threats: Threat[] = [];

  add(threat: Threat): void {
    if (!this.threats.includes(threat)) this.threats.push(threat);
  }

  remove(threat: Threat): void {
    const index = this.threats.indexOf(threat);
    if (index > -1) this.threats.splice(index, 1);
  }

  /**
   * The threat at (x, y, z) that frightens most, into `out`: the nearest for
   * its fright, within `reach` × its fright. False when none is that near.
   * `ignore` is left out, so a predator does not fear itself, and so is any
   * threat that does not frighten `kind`, and the player with
   * `predatorsOnly`. A predator under it is felt as further off the more it
   * is under, by BELOW_BLIND.
   */
  nearest(
    x: number,
    y: number,
    z: number,
    reach: number,
    out: ThreatSample,
    ignore: Threat | null = null,
    kind: string | null = null,
    predatorsOnly = false
  ): boolean {
    let best = Infinity;
    for (let i = 0; i < this.threats.length; i++) {
      const threat = this.threats[i];
      if (threat === ignore || (predatorsOnly && threat.player)) continue;
      if (kind !== null && threat.frightens && !threat.frightens(kind))
        continue;
      if (threat.fright <= 0) continue;
      if (threat.nearest) {
        const limit = Math.min(reach, best) * threat.fright;
        if (!threat.nearest(x, y, z, limit, _position)) continue;
      } else if (!threat.position(_position)) continue;
      const distance = Math.hypot(
        _position.x - x,
        _position.y - y,
        _position.z - z
      );
      const under = threat.player ? 0 : Math.max(0, y - _position.y);
      const blind = distance > 0 ? 1 + (BELOW_BLIND * under) / distance : 1;
      const scaled = (distance * blind) / threat.fright;
      if (scaled >= reach || scaled >= best) continue;
      best = scaled;
      out.x = _position.x;
      out.y = _position.y;
      out.z = _position.z;
      out.distance = distance;
      out.fright = threat.fright;
      out.threat = threat;
    }
    return best < Infinity;
  }
}

/** The threats of the running game. */
export const gameThreats = new ThreatField();
