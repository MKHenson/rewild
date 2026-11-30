import { AttackSettings } from './CreaturePresets';

/** Plays an attack's action. AnimationController is one. */
export interface AttackAnimator {
  play(meaning: string): boolean;
}

/**
 * Times one attack: it plays the action, and `update` says when the blow
 * lands, `hitAt` seconds in. The caller checks reach and deals the damage.
 * The next may start once `cooldown` seconds have passed since this one did.
 */
export class Attack {
  /** Seconds into the attack under way; -1 when none is. */
  private time = -1;
  private cooling = 0;

  constructor(readonly settings: AttackSettings) {}

  /** An attack is under way and its blow has not landed. */
  get attacking(): boolean {
    return this.time >= 0;
  }

  get ready(): boolean {
    return this.time < 0 && this.cooling <= 0;
  }

  /** Starts an attack. False while one is under way or cooling down. A
   *  creature with no clip for the action still deals the blow. */
  start(animator: AttackAnimator | null): boolean {
    if (!this.ready) return false;
    this.time = 0;
    this.cooling = this.settings.cooldown;
    animator?.play(this.settings.meaning);
    return true;
  }

  /** True on the step the blow lands. */
  update(dt: number): boolean {
    this.cooling = Math.max(0, this.cooling - dt);
    if (this.time < 0) return false;
    this.time += dt;
    if (this.time < this.settings.hitAt) return false;
    this.time = -1;
    return true;
  }

  reset(): void {
    this.time = -1;
    this.cooling = 0;
  }
}
