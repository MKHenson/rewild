import { StingSettings } from './CreaturePresets';
import { CreatureWorld } from './Habitat';
import { DamageSource } from './Health';
import { Appetite, PLAYER_PREY, createPreySample } from './Prey';

const PLAYER_ONLY: Appetite = { [PLAYER_PREY]: 1 };

/** Stings the player when they touch it, at most once each `cooldown`. */
export class Sting {
  /** Seconds until it may sting again. */
  cooling = 0;
  private readonly sample = createPreySample();

  constructor(
    readonly settings: StingSettings,
    private readonly world: CreatureWorld,
    private readonly source: DamageSource
  ) {}

  /** True on the step it stings. */
  update(dt: number, x: number, y: number, z: number): boolean {
    this.cooling = Math.max(0, this.cooling - dt);
    if (this.cooling > 0) return false;
    const { sample, settings } = this;
    if (
      !this.world.nearestPrey(x, y, z, PLAYER_ONLY, settings.reach, sample) ||
      !sample.prey
    )
      return false;
    sample.prey.damage(0, settings.damage, this.source);
    this.cooling = settings.cooldown;
    return true;
  }
}
