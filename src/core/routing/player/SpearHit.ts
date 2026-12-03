import { Vector3 } from 'rewild-common';
import { PLAYER_PREY, Prey, PreyField } from '../../creatures/Prey';

/** What a stroke of the spear met first. */
export interface SpearHit {
  prey: Prey | null;
  index: number;
  /** 0 to 1 along the stroke. */
  along: number;
}

export function createSpearHit(): SpearHit {
  return { prey: null, index: 0, along: 0 };
}

const _member = new Vector3();

/**
 * The creature or school member the stroke from `a` to `b` meets first, into `out`: the first whose body comes within `reach` metres
 * of the stroke. Prey that can test its body does, once the stroke comes
 * within its radius. The player is never hit. False when it meets none.
 */
export function spearHit(
  field: PreyField,
  a: Vector3,
  b: Vector3,
  reach: number,
  out: SpearHit
): boolean {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const dx = b.x - ax;
  const dy = b.y - ay;
  const dz = b.z - az;
  const lengthSq = dx * dx + dy * dy + dz * dz;
  let best = Infinity;
  for (let p = 0; p < field.size; p++) {
    const prey = field.at(p);
    if (prey.kind === PLAYER_PREY) continue;
    const touch = reach + (prey.radius ?? 0);
    for (let i = 0; i < prey.count; i++) {
      if (!prey.position(i, _member)) continue;
      let t =
        lengthSq > 0
          ? ((_member.x - ax) * dx +
              (_member.y - ay) * dy +
              (_member.z - az) * dz) /
            lengthSq
          : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const distance = prey.distance(i, ax + dx * t, ay + dy * t, az + dz * t);
      if (distance > touch) continue;
      if (prey.hit) t = prey.hit(i, a, b, reach);
      if (t < 0 || t >= best) continue;
      best = t;
      out.prey = prey;
      out.index = i;
      out.along = t;
    }
  }
  return best < Infinity;
}
