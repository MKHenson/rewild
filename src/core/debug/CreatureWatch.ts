import { Vector3 } from 'rewild-common';
import type { CreatureGroup } from '../creatures/CreatureGroup';
import {
  GROUP_FULL,
  GROUP_HUNGRY,
  groupFullness,
  huntOf,
  packCentre,
} from '../creatures/modes/Hunt';
import { groupCuriosity, inspectOf } from '../creatures/modes/Inspect';
import { playOf } from '../creatures/modes/Play';
import { Creature } from '../routing/Creature';
import { Player } from '../routing/player/Player';
import { SchoolAsset } from '../routing/SchoolAsset';
import { describeMember, describeSchool } from './WatchRow';

export { WATCH_COLUMNS } from './WatchRow';

export interface WatchReport {
  title: string;
  /** Lines about the group as a whole. */
  group: string[];
  /** A row a member, cells in WATCH_COLUMNS order. None for a school. */
  rows: string[][];
}

const _player = new Vector3();
const _centre = new Vector3();

/**
 * Follows the group of one creature kind nearest the player, or the nearest
 * school of a school kind, for the watch panel. It keeps to the one it picked
 * until it has no one left.
 */
export class CreatureWatch {
  /** The kind watched, or null while the panel is closed. */
  static kind: string | null = null;
  private static group: CreatureGroup | null = null;
  private static lone: Creature | null = null;
  private static school: SchoolAsset | null = null;

  /** Watches the nearest group of `kind`; null stops watching. */
  static watch(kind: string | null): void {
    this.kind = kind;
    this.group = null;
    this.lone = null;
    this.school = null;
  }

  /** The report for this moment, or null when nothing of the kind is near. */
  static report(): WatchReport | null {
    const { kind } = this;
    if (!kind) return null;
    const school = this.watchedSchool(kind);
    if (school?.school) {
      const player = Player.current?.asset
        ? _player.copy(Player.current.asset.transform.position)
        : null;
      return {
        title: `${kind} school`,
        group: describeSchool(school.school, player),
        rows: [],
      };
    }
    let members = this.members();
    if (members.length === 0) {
      this.pick(kind);
      members = this.members();
    }
    if (members.length === 0) return null;

    const player = Player.current?.asset
      ? _player.copy(Player.current.asset.transform.position)
      : null;
    const group = this.group;
    const first = members[0].movement!;
    const homeX = group?.homeX ?? first.homeX;
    const homeZ = group?.homeZ ?? first.homeZ;
    let spread = 0;
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i].movement!;
        const b = members[j].movement!;
        spread = Math.max(spread, Math.hypot(a.x - b.x, a.z - b.z));
      }
    const lines = [
      `home ${
        group?.moving ? `travels ${group.speed.toFixed(1)} m/s` : 'rests'
      }` +
        (player
          ? `, ${Math.hypot(homeX - player.x, homeZ - player.z).toFixed(
              0
            )} m from you`
          : ''),
      `${members.length} alive, ${spread.toFixed(0)} m across` +
        (group && packCentre(group, _centre)
          ? `, pack hunting ${group.pack!.prey.kind}`
          : ''),
    ];
    if (group && huntOf(first)?.settings.pack)
      lines.push(
        `group ${(groupFullness(group.members) * 100).toFixed(0)}% fed, ` +
          (group.hungry
            ? `hungry: hunts on sight until ${GROUP_FULL * 100}%`
            : `hunts together under ${GROUP_HUNGRY * 100}%`)
      );
    const inspect = inspectOf(first);
    if (group && inspect)
      lines.push(
        `group ${(groupCuriosity(group.members) * 100).toFixed(0)}% ` +
          `curious, visits together from ` +
          `${(inspect.settings.threshold * 100).toFixed(0)}%`
      );
    return {
      title: `${kind} ${group ? 'group' : 'alone'}`,
      group: lines,
      rows: members.map((c, i) =>
        describeMember(
          i,
          {
            movement: c.movement!,
            vitals: c.vitals,
            breathing: c.breathing,
          },
          player
        )
      ),
    };
  }

  /**
   * Makes watched member `index` leap, slap its tail, spy hop, start playing
   * or grow curious now.
   * Says what happened.
   */
  static act(action: string, index: number): string {
    const creature = this.members()[index];
    const movement = creature?.movement;
    if (!movement) return `no watched member ${index}`;
    if (action === 'carry') {
      const play = playOf(movement);
      const prey = Player.current?.prey;
      if (!play?.settings.carry || !prey) return `member ${index} cannot carry`;
      play.carryNext(prey);
      return `member ${index} swims at you to carry you at its next turn, if it is calm and fed`;
    }
    if (action === 'play') {
      const play = playOf(movement);
      if (!play) return `member ${index} has no play`;
      play.wait = 0;
      return `member ${index} plays at its next step, if it is calm and fed`;
    }
    if (action === 'inspect') {
      const inspect = inspectOf(movement);
      if (!inspect) return `member ${index} has no inspect`;
      inspect.provoke();
      return (
        `member ${index} is all curiosity: it visits you if you keep still ` +
        `within ${inspect.settings.radius} m, and brings its group along`
      );
    }
    if (action === 'spyhop' && movement.spyHop && Player.current?.asset) {
      const { position } = Player.current.asset.transform;
      movement.spyHop.lookX = position.x;
      movement.spyHop.lookZ = position.z;
    }
    const body =
      action === 'leap'
        ? movement.leap
        : action === 'slap'
        ? movement.tailSlap
        : action === 'spyhop'
        ? movement.spyHop
        : null;
    if (!body) return `member ${index} has no ${action}`;
    return movement.perform(body)
      ? `member ${index} starts its ${action}`
      : `member ${index} cannot ${action} now: busy, or the water is too ` +
          `shallow, or the way ahead leaves its habitat`;
  }

  /** The school watched, picking the nearest of `kind` once it is gone.
   *  Null when no school is of that kind. */
  private static watchedSchool(kind: string): SchoolAsset | null {
    const current = this.school;
    if (current && SchoolAsset.live.has(current) && current.school?.count)
      return current;
    this.school = null;
    const player = Player.current?.asset?.transform.position;
    let best = Infinity;
    for (const asset of SchoolAsset.live) {
      const school = asset.school;
      if (asset.kind !== kind || !school || school.count === 0) continue;
      const distance = player
        ? Math.hypot(school.home.x - player.x, school.home.z - player.z)
        : 0;
      if (distance >= best) continue;
      best = distance;
      this.school = asset;
    }
    return this.school;
  }

  private static members(): Creature[] {
    const found: Creature[] = [];
    const { group, lone } = this;
    for (const creature of Creature.live) {
      const movement = creature.movement;
      if (!movement || creature.dead) continue;
      if (group ? movement.group === group : creature === lone)
        found.push(creature);
    }
    return found;
  }

  private static pick(kind: string): void {
    this.group = null;
    this.lone = null;
    const player = Player.current?.asset?.transform.position;
    let best = Infinity;
    for (const creature of Creature.live) {
      if (creature.kind !== kind || creature.dead || !creature.movement)
        continue;
      const distance = player
        ? creature.transform.position.distanceTo(player)
        : 0;
      if (distance >= best) continue;
      best = distance;
      this.group = creature.movement.group;
      this.lone = creature.movement.group ? null : creature;
    }
  }
}
