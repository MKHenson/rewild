import { Vector3 } from 'rewild-common';
import type { AudioScope, PlayOptions } from 'rewild-audio';

/**
 * What the player's items sound like: the bag opening and closing, taking
 * an item from the world, eating, moving stacks between slots, arming and disarming, the spear's thrust and throw, and a spear meeting
 * a body. Close to the player on the player bus, in 2D; a thrown spear's hit
 * in 3D on the effects bus.
 */
export class ItemSound {
  private readonly _options: PlayOptions = { bus: 'player', gain: 1 };
  private readonly _at = new Vector3();
  private readonly _world: PlayOptions = {
    at: this._at,
    bus: 'effects',
    gain: 1,
  };

  constructor(private readonly _sink: Pick<AudioScope, 'play'>) {}

  bagOpen(): void {
    this._sink.play('bag-open', this._options);
  }

  bagClose(): void {
    this._sink.play('bag-close', this._options);
  }

  pickUp(): void {
    this._sink.play('item-pick-up', this._options);
  }

  /** The player eats something. */
  eat(): void {
    this._sink.play('eat', this._options);
  }

  /** A stack is placed in an inventory or quick slot. */
  shuffle(): void {
    this._sink.play('item-shuffle', this._options);
  }

  /** An item comes into the player's hand. */
  equip(): void {
    this._sink.play('equip', this._options);
  }

  /** The held item is put away. */
  unequip(): void {
    this._sink.play('unequip', this._options);
  }

  thrust(): void {
    this._sink.play('spear-thrust', this._options);
  }

  throw(): void {
    this._sink.play('spear-throw', this._options);
  }

  /** The spear meets a body in the player's hand. */
  hit(): void {
    this._sink.play('spear-hit', this._options);
  }

  /** A thrown spear meets a body at (x, y, z). */
  hitAt(x: number, y: number, z: number): void {
    this._at.set(x, y, z);
    this._sink.play('spear-hit', this._world);
  }
}
