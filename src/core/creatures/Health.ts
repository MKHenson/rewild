import { Vector3 } from 'rewild-common';
import type { Prey } from './Prey';

export type DamageKind = 'player' | 'creature' | 'world';

/** What dealt a blow, so the one hurt knows who hurt it. */
export interface DamageSource {
  readonly kind: DamageKind;
  /** Where it is now into `out`; false while it is nowhere, as the world is. */
  position(out: Vector3): boolean;
  /** It as prey, so what it hurt can turn on it. */
  readonly prey?: Prey;
}

/** Stranding, falls, hunger and drowning. */
export const WORLD_DAMAGE: DamageSource = {
  kind: 'world',
  position: () => false,
};

/** Anything that can be hurt: creatures, school members, the player. */
export interface Damageable {
  readonly dead: boolean;
  damage(amount: number, source: DamageSource): void;
}

/** A number and a maximum. Creatures and the player share it. */
export class Health {
  value: number;
  readonly max: number;
  /** What last lowered it, or null. */
  lastSource: DamageSource | null = null;
  /** Seconds since it last fell. */
  sinceHurt = Infinity;

  constructor(max: number) {
    this.max = max;
    this.value = max;
  }

  get dead(): boolean {
    return this.value <= 0;
  }

  /** 0 to 1. */
  get share(): number {
    return this.value / this.max;
  }

  /** Lowers it by `amount`. True on the blow that takes it to zero. */
  damage(amount: number, source: DamageSource): boolean {
    if (amount <= 0 || this.dead) return false;
    this.value = Math.max(0, this.value - amount);
    this.lastSource = source;
    this.sinceHurt = 0;
    return this.value <= 0;
  }

  /** Raises it by `amount`, up to the maximum. Does nothing once dead. */
  heal(amount: number): void {
    if (amount <= 0 || this.dead) return;
    this.value = Math.min(this.max, this.value + amount);
  }

  update(dt: number): void {
    this.sinceHurt += dt;
  }

  reset(): void {
    this.value = this.max;
    this.lastSource = null;
    this.sinceHurt = Infinity;
  }
}
