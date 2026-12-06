import { BleedSettings } from './CreaturePresets';
import { DamageSource } from './Health';

/**
 * Times a creature's bleeding: a cloud from each wound, then smaller ones
 * while it is badly hurt or dead of its wounds. Stranding and other harm from
 * the world draw no blood.
 */
export class Bleeding {
  /** Seconds until its next cloud while it keeps bleeding. */
  timer = 0;
  /** It has taken a wound since it was last reset. */
  wounded = false;

  constructor(
    readonly settings: BleedSettings,
    private readonly random: () => number = Math.random
  ) {}

  /** A blow from `source` landed. True when it opens a wound. */
  hurt(source: DamageSource): boolean {
    if (source.kind === 'world') return false;
    this.wounded = true;
    this.timer = this.pick();
    return true;
  }

  /** Steps it with its health's `share` of the whole. True when it bleeds
   *  again. */
  update(dt: number, share: number, dead: boolean): boolean {
    if (!this.wounded || (!dead && share >= this.settings.below)) return false;
    this.timer -= dt;
    if (this.timer > 0) return false;
    this.timer = this.pick();
    return true;
  }

  /** Whether it keeps bleeding at its health's `share` of the whole. */
  flowing(share: number): boolean {
    return this.wounded && share < this.settings.below;
  }

  reset(): void {
    this.wounded = false;
    this.timer = 0;
  }

  private pick(): number {
    const [min, max] = this.settings.every;
    return min + this.random() * (max - min);
  }
}
