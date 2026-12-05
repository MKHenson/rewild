import { CallSettings } from './CreaturePresets';

/** Times a creature's calls: one every so often, at random in its range. */
export class Calls {
  /** Seconds until the next call. */
  timer: number;

  constructor(
    readonly settings: CallSettings,
    private readonly random: () => number = Math.random
  ) {
    this.timer = this.pick() * random();
  }

  /** Steps it. True when it calls. */
  update(dt: number): boolean {
    this.timer -= dt;
    if (this.timer > 0) return false;
    this.timer = this.pick();
    return true;
  }

  private pick(): number {
    const [min, max] = this.settings.every;
    return min + this.random() * (max - min);
  }
}
