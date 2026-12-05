import type { MovementSystem } from './MovementSystem';
import type { PackHunt } from './modes/Hunt';

/** Creatures that spawned together and share a home. */
export class CreatureGroup {
  readonly members: MovementSystem[] = [];
  homeX = 0;
  homeZ = 0;
  /** m/s the home is moving. */
  speed = 0;
  /** Where in their height range the group swims, 0 lowest to 1 highest. */
  level = 0.5;
  /** The hunt members share, while one is on. */
  pack: PackHunt | null = null;
  /** Its pack hunters hunt on sight until they are fed. */
  hungry = false;

  /** Whether the home is on the move, so members travel as one. */
  get moving(): boolean {
    return this.speed > 0;
  }

  join(member: MovementSystem): void {
    if (!this.members.includes(member)) this.members.push(member);
    member.group = this;
  }

  leave(member: MovementSystem): void {
    const index = this.members.indexOf(member);
    if (index > -1) this.members.splice(index, 1);
    if (member.group === this) member.group = null;
  }

  /** Lets every member go. */
  clear(): void {
    this.pack = null;
    this.hungry = false;
    for (let i = 0; i < this.members.length; i++)
      if (this.members[i].group === this) this.members[i].group = null;
    this.members.length = 0;
  }
}
