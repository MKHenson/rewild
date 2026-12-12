/** Share of health under which the player bleeds in the water. */
export const BLEED_BELOW = 0.9;
/** Seconds between clouds just under BLEED_BELOW, and near death. */
export const BLEED_EVERY_SLOW = 3;
export const BLEED_EVERY_FAST = 0.25;
/** Scale of a cloud just under BLEED_BELOW, and near death. */
export const BLEED_SIZE_SMALL = 0.3;
export const BLEED_SIZE_LARGE = 1;

/** 0 just under BLEED_BELOW to 1 at no health. */
export function bleedShare(health: number): number {
  return Math.min(1, Math.max(0, 1 - health / BLEED_BELOW));
}

/**
 * Times the player's bleeding in the water: the lower their health, the more
 * often and the larger the clouds.
 */
export class PlayerBleeding {
  /** Seconds until the next cloud. */
  timer = 0;

  /**
   * @param health 0..1: the share of health left.
   * @returns The scale of the cloud to bleed now, or 0.
   */
  update(dt: number, health: number, inWater: boolean): number {
    if (!inWater || health >= BLEED_BELOW) {
      this.timer = 0;
      return 0;
    }
    this.timer -= dt;
    if (this.timer > 0) return 0;
    const share = bleedShare(health);
    this.timer =
      BLEED_EVERY_SLOW + (BLEED_EVERY_FAST - BLEED_EVERY_SLOW) * share;
    return BLEED_SIZE_SMALL + (BLEED_SIZE_LARGE - BLEED_SIZE_SMALL) * share;
  }

  reset(): void {
    this.timer = 0;
  }
}
