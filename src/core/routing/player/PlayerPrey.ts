import { Vector3 } from 'rewild-common';
import { DamageSource } from '../../creatures/Health';
import { PLAYER_PREY, Prey } from '../../creatures/Prey';
import { CAPSULE_RADIUS } from './PlayerBody';
import type { Player } from './Player';

/** The player as prey: its body runs from the feet up to the eye. */
export class PlayerPrey implements Prey {
  readonly kind = PLAYER_PREY;

  constructor(private readonly player: Player) {}

  get count(): number {
    return this.player.asset && !this.player.dead ? 1 : 0;
  }

  position(_i: number, out: Vector3): boolean {
    if (!this.count) return false;
    out.copy(this.player.asset.transform.position);
    return true;
  }

  distance(_i: number, x: number, y: number, z: number): number {
    const { player } = this;
    const eye = player.asset.transform.position;
    const bottom = Math.min(player.feetY + CAPSULE_RADIUS, eye.y);
    const dy = y < bottom ? bottom - y : y > eye.y ? y - eye.y : 0;
    return Math.max(0, Math.hypot(eye.x - x, dy, eye.z - z) - CAPSULE_RADIUS);
  }

  centre(out: Vector3): boolean {
    return this.position(0, out);
  }

  damage(_i: number, amount: number, source: DamageSource): boolean {
    this.player.damage(amount, source);
    return this.player.dead || this.player.health <= 0;
  }
}
