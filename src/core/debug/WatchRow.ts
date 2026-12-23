import { Vector3 } from 'rewild-common';
import type { Breathing } from '../creatures/Breathing';
import { MovementSystem } from '../creatures/MovementSystem';
import type { Vitals } from '../creatures/Vitals';
import { Leap } from '../creatures/actions/Leap';
import { SpyHop } from '../creatures/actions/SpyHop';
import { TailSlap } from '../creatures/actions/TailSlap';
import { huntOf } from '../creatures/modes/Hunt';
import { inspectOf } from '../creatures/modes/Inspect';
import { playOf } from '../creatures/modes/Play';
import type { School } from '../creatures/School';

/** What one member of a watched group is doing, a cell a column. */
export const WATCH_COLUMNS = [
  '#',
  'mode',
  'action',
  'play',
  'curious',
  'fed',
  'hunt',
  'breath',
  'stamina',
  'hp',
  'm/s',
  'depth',
  'home',
  'you',
];

/** The parts of a creature a row reads. */
export interface WatchedMember {
  movement: MovementSystem;
  vitals?: Vitals | null;
  breathing?: Breathing | null;
}

/** One member's row, in WATCH_COLUMNS order. */
export function describeMember(
  index: number,
  member: WatchedMember,
  player: Vector3 | null
): string[] {
  const { movement, vitals, breathing } = member;
  const play = playOf(movement);
  const hunt = huntOf(movement);
  const inspect = inspectOf(movement);
  const surface = movement.habitat.surface?.(movement.x, movement.z, -1);
  const health = vitals?.health;
  return [
    `${index}`,
    (movement.activeMode ?? '-') + (movement.alarmTime > 0 ? ' !' : ''),
    describeAction(movement),
    !play
      ? '-'
      : play.playing
      ? `${play.turn} ${play.bout.toFixed(0)}s`
      : `in ${Math.max(0, play.wait).toFixed(0)}s`,
    !inspect || Number.isNaN(inspect.curiosity)
      ? '-'
      : `${(inspect.curiosity * 100).toFixed(0)}%` +
        (inspect.visiting
          ? ` ${inspect.turn} ${inspect.visit.toFixed(0)}s`
          : `/${(inspect.level * 100).toFixed(0)}` +
            (inspect.rest > 0 ? ` rest ${inspect.rest.toFixed(0)}s` : '')),
    hunt ? `${((1 - hunt.hunger) * 100).toFixed(0)}%` : '-',
    !hunt
      ? '-'
      : hunt.phase +
        (hunt.prey ? ` ${hunt.prey.kind}` : '') +
        (hunt.pack ? ` pack ${hunt.pack.size}` : ''),
    breathing
      ? `${breathing.phase} ${Math.max(0, breathing.timer).toFixed(0)}s` +
        (breathing.settings.hold
          ? ` air ${Math.round(breathing.air * 100)}%`
          : '')
      : '-',
    movement.settings.stamina ? `${Math.round(movement.stamina * 100)}%` : '-',
    health ? `${health.value.toFixed(0)}/${health.max}` : '-',
    movement.speed.toFixed(1),
    surface == null ? '-' : (surface - movement.y).toFixed(1),
    Math.hypot(
      movement.x - movement.homeX,
      movement.z - movement.homeZ
    ).toFixed(0),
    player ? movement.distanceTo(player.x, player.y, player.z).toFixed(0) : '-',
  ];
}

function describeAction(movement: MovementSystem): string {
  const { action } = movement;
  if (!action) return '-';
  if (action instanceof Leap)
    return `leap ${action.phase}${action.steep ? ' steep' : ''}`;
  if (action instanceof SpyHop) return `spy hop ${action.phase}`;
  if (action instanceof TailSlap)
    return `slap ${action.phase} ${action.slapsLeft}`;
  return 'action';
}

/**
 * Lines about a school as a whole, since its members are too many for a row
 * each: its state, members, the threat it feels, its home, and the spread,
 * speed and heading of its members.
 */
export function describeSchool(
  school: School,
  player: Vector3 | null
): string[] {
  const { count, capacity, home } = school;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let speed = 0;
  let ux = 0;
  let uy = 0;
  let uz = 0;
  for (let i = 0; i < count; i++) {
    cx += school.px[i];
    cy += school.py[i];
    cz += school.pz[i];
    const v = Math.hypot(school.vx[i], school.vy[i], school.vz[i]);
    speed += v;
    if (v <= 0) continue;
    ux += school.vx[i] / v;
    uy += school.vy[i] / v;
    uz += school.vz[i] / v;
  }
  const n = Math.max(1, count);
  cx /= n;
  cy /= n;
  cz /= n;
  let spread = 0;
  let nearest = Infinity;
  for (let i = 0; i < count; i++) {
    const x = school.px[i];
    const y = school.py[i];
    const z = school.pz[i];
    spread = Math.max(spread, Math.hypot(x - cx, y - cy, z - cz));
    if (player)
      nearest = Math.min(
        nearest,
        Math.hypot(x - player.x, y - player.y, z - player.z)
      );
  }
  const homeState = !home.cycle
    ? 'drifts'
    : `${home.resting ? 'rests' : 'travels'} ${home.timer.toFixed(0)}s`;
  return [
    `${school.state}${school.balled ? ', balled' : ''}, ${count}/${capacity} alive, ${school.threatened} feel a threat` +
      (school.asPoint
        ? ', moving as one point'
        : `, each steers every ${Math.round(school.interval * 1000)} ms`),
    `home ${homeState}, middle ${Math.hypot(cx - home.x, cz - home.z).toFixed(
      0
    )} m from it, ` + `${(cy - school.homeY).toFixed(1)} m off its level`,
    `${spread.toFixed(1)} m across from the middle, ${(speed / n).toFixed(
      1
    )} m/s, ` + `heading together ${(Math.hypot(ux, uy, uz) / n).toFixed(2)}`,
    player
      ? `middle ${Math.hypot(
          cx - player.x,
          cy - player.y,
          cz - player.z
        ).toFixed(0)} m ` +
        `from you, nearest member ${
          nearest === Infinity ? '-' : nearest.toFixed(1)
        } m`
      : 'no player',
  ];
}
