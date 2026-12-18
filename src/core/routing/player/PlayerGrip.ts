import { Vector3 } from 'rewild-common';
import type { Captor } from '../../creatures/Grip';

/**
 * A creature's hold on the player. While held, the player is pulled to its
 * mouth and cannot hold an item. Each struggle may break it, by its chance.
 */
export class PlayerGrip {
  private captor: Captor | null = null;
  /** Chance each struggle breaks free. */
  chance = 0;

  constructor(private readonly random: () => number = Math.random) {}

  get held(): boolean {
    return this.captor !== null;
  }

  /** What holds the player, if anything. */
  get holder(): Captor | null {
    return this.captor;
  }

  /** False while another holds the player. */
  hold(captor: Captor, chance: number): boolean {
    if (this.captor && this.captor !== captor) return false;
    this.captor = captor;
    this.chance = chance;
    return true;
  }

  holds(captor: Captor): boolean {
    return this.captor === captor;
  }

  /** Lets go of `captor`'s hold, or of any hold. */
  letGo(captor?: Captor): void {
    if (!captor || captor === this.captor) this.captor = null;
  }

  /** One struggle against the hold. True when it breaks free. */
  struggle(): boolean {
    if (!this.captor || this.random() >= this.chance) return false;
    this.captor = null;
    return true;
  }

  /** Where the eye is pulled to, into `out`. Lets go once the captor has. */
  mouth(out: Vector3): boolean {
    const { captor } = this;
    if (!captor) return false;
    if (captor.mouth(out)) return true;
    this.captor = null;
    return false;
  }
}
