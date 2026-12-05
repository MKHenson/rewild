/** Oxygen a full breath holds. */
export const OXYGEN_FULL = 100;
/** Oxygen a second under water uses: a full breath lasts thirty seconds. */
export const OXYGEN_USE = OXYGEN_FULL / 30;
/** Oxygen a second above water brings back at first: an empty breath refills in eighty seconds. */
export const OXYGEN_RECOVER = OXYGEN_FULL / 80;
/** Seconds of unbroken breathing above water before it refills fast. */
export const CATCH_BREATH = 6;
/** Oxygen a second it brings back once caught: an empty breath refills in two seconds. */
export const OXYGEN_RECOVER_FAST = OXYGEN_FULL / 2;
/** Health a second of drowning takes: ten seconds from full health to death. */
export const DROWN_DAMAGE = 10;

/**
 * The player's breath under water. It runs down while the head is under and
 * refills slowly above water, then fast after CATCH_BREATH seconds above.
 * Run out and the player drowns.
 */
export class Oxygen {
  value = OXYGEN_FULL;
  /** Seconds the head has been above water without a break. */
  breathing = Infinity;

  reset(): void {
    this.value = OXYGEN_FULL;
    this.breathing = Infinity;
  }

  /** Whether the player is out of air and drowning. */
  get drowning(): boolean {
    return this.value <= 0;
  }

  /**
   * @param under Whether the head is under water.
   * @returns The health drowning takes this frame.
   */
  update(under: boolean, seconds: number): number {
    if (!under) {
      const slow = Math.max(
        0,
        Math.min(seconds, CATCH_BREATH - this.breathing)
      );
      const gain =
        OXYGEN_RECOVER * slow + OXYGEN_RECOVER_FAST * (seconds - slow);
      this.value = Math.min(OXYGEN_FULL, this.value + gain);
      this.breathing += seconds;
      return 0;
    }
    this.breathing = 0;
    const left = this.value - OXYGEN_USE * seconds;
    this.value = Math.max(0, left);
    if (left >= 0) return 0;
    return DROWN_DAMAGE * Math.min(seconds, -left / OXYGEN_USE);
  }
}
