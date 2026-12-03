/** Seconds the thrust draws back, reaches out, holds at full reach, and comes back. */
export const THRUST_WIND = 0.2;
export const THRUST_OUT = 0.1;
export const THRUST_HOLD = 0.18;
export const THRUST_BACK = 0.35;
/** Seconds from the start of a thrust to its end. */
export const THRUST_TIME = THRUST_WIND + THRUST_OUT + THRUST_HOLD + THRUST_BACK;
/** Part of the way to the thrust pose the spear draws back past its rest. */
const WIND_BACK = 0.3;
/** Seconds from one thrust to the next. */
export const THRUST_COOLDOWN = 1;
/** m/s a thrust adds to how fast creatures see the player move. */
export const THRUST_JOLT = 3;
/** Seconds the spear takes to lift to the throw. */
export const DRAW_TIME = 0.35;
/** Seconds the drawn spear holds steady before the aim starts to wander. */
export const STEADY_TIME = 1;
/** Seconds the wander takes to grow to its widest. */
export const SPREAD_GROW = 2;
/** Radians from the centre of the screen the throw can stray, at its widest. */
export const MAX_SPREAD = 0.1;

export type SpearState = 'idle' | 'thrust' | 'draw' | 'aim';

/**
 * The spear's timing, apart from the world. A thrust draws back, reaches out
 * fast, holds, and comes back, and the next waits for the cooldown. Holding aim lifts the spear to
 * the throw. Letting go once it is up throws it, and letting go sooner
 * lowers it. A long aim wanders: after a steady second, the spread grows.
 */
export class SpearAction {
  state: SpearState = 'idle';
  /** Seconds in the state. */
  time = 0;
  /** Seconds until the next thrust may start. */
  cooldown = 0;
  /** The thrust reached a target, so it hits nothing more. */
  struck = false;
  /** 0 to 1: how far the spear has lifted toward the throw. */
  lift = 0;

  /** The action pose, by name, for the held item. */
  get pose(): 'thrust' | 'aim' | null {
    if (this.state === 'thrust') return 'thrust';
    return this.lift > 0 ? 'aim' : null;
  }

  /** The pose's weight, 0 to 1. Below 0, it draws back past the rest. */
  get weight(): number {
    if (this.state !== 'thrust') return smooth(this.lift);
    let t = this.time;
    if (t < THRUST_WIND) return -WIND_BACK * smooth(t / THRUST_WIND);
    t -= THRUST_WIND;
    if (t < THRUST_OUT) {
      const x = 1 - t / THRUST_OUT;
      return -WIND_BACK + (1 + WIND_BACK) * (1 - x * x);
    }
    t -= THRUST_OUT + THRUST_HOLD;
    if (t < 0) return 1;
    return 1 - smooth(Math.min(1, t / THRUST_BACK));
  }

  /** True while the tip reaches out and can strike. */
  get striking(): boolean {
    return (
      this.state === 'thrust' &&
      !this.struck &&
      this.time >= THRUST_WIND &&
      this.time <= THRUST_WIND + THRUST_OUT
    );
  }

  /** m/s creatures see added to the player's speed. */
  get jolt(): number {
    return this.state === 'thrust' &&
      this.time >= THRUST_WIND &&
      this.time <= THRUST_WIND + THRUST_OUT + THRUST_HOLD
      ? THRUST_JOLT
      : 0;
  }

  /** Radians the throw may stray from the centre now. */
  get spread(): number {
    if (this.state !== 'aim') return 0;
    const wander = (this.time - STEADY_TIME) / SPREAD_GROW;
    return wander <= 0 ? 0 : Math.min(1, wander) * MAX_SPREAD;
  }

  /** Starts a thrust. False while busy or cooling down. */
  thrust(): boolean {
    if (this.state !== 'idle' || this.lift > 0 || this.cooldown > 0)
      return false;
    this.state = 'thrust';
    this.time = 0;
    this.cooldown = THRUST_COOLDOWN;
    this.struck = false;
    return true;
  }

  /**
   * Moves on by `dt` seconds with aim held or not. True on the frame aim
   * lets go of a drawn spear: the throw.
   */
  update(dt: number, aiming: boolean): boolean {
    this.time += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const state = this.state;
    if (state === 'thrust') {
      if (this.time >= THRUST_TIME) this.enter('idle');
      return false;
    }
    if (state === 'aim' && !aiming) {
      this.enter('idle');
      this.lift = 0;
      return true;
    }
    if (aiming && state === 'idle') this.enter('draw');
    else if (!aiming && state === 'draw') this.enter('idle');
    const step = dt / DRAW_TIME;
    this.lift = aiming
      ? Math.min(1, this.lift + step)
      : Math.max(0, this.lift - step);
    if (this.state === 'draw' && this.lift >= 1) this.enter('aim');
    return false;
  }

  /** Back to idle, lowered, with no throw. */
  cancel(): void {
    this.enter('idle');
    this.lift = 0;
  }

  private enter(state: SpearState): void {
    this.state = state;
    this.time = 0;
  }
}

function smooth(x: number): number {
  return x * x * (3 - 2 * x);
}
