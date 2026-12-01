import { Vector3 } from 'rewild-common';
import type { AudioScope, PlayOptions } from 'rewild-audio';
import { CreatureSounds } from '../creatures/CreatureSounds';

/** Metres long from which a body hitting the water makes the big splash. */
export const BIG_BODY = 1.5;
/** m/s at which a body hitting the water is at full gain. */
export const LOUD_HIT = 8;
/** A surface splash's gain for the smallest fish; a metre more adds 1. */
export const SPLASH_SOFTEST = 0.5;

export type HitWaterSoundName = 'body-splash-small' | 'body-splash-big';

/** The splash for a body `length` metres long hitting the water. */
export function hitWaterSound(length: number): HitWaterSoundName {
  return length >= BIG_BODY ? 'body-splash-big' : 'body-splash-small';
}

/**
 * Plays what creatures do in 3D on the effects bus, so the under-water muffle
 * applies: fish breaking the surface, bodies hitting the water, bites and
 * stings.
 */
export class CreatureSoundPlayer implements CreatureSounds {
  private readonly _at = new Vector3();
  private readonly _options: PlayOptions = {
    at: this._at,
    bus: 'effects',
    gain: 1,
  };

  constructor(private readonly _sink: Pick<AudioScope, 'play'>) {}

  splash(x: number, y: number, z: number, length: number): void {
    this._play('fish-splash', x, y, z, Math.min(1, SPLASH_SOFTEST + length));
  }

  hitWater(
    x: number,
    y: number,
    z: number,
    length: number,
    speed: number
  ): void {
    this._play(hitWaterSound(length), x, y, z, Math.min(1, speed / LOUD_HIT));
  }

  bite(x: number, y: number, z: number): void {
    this._play('creature-bite', x, y, z, 1);
  }

  sting(x: number, y: number, z: number): void {
    this._play('jelly-sting', x, y, z, 1);
  }

  private _play(
    name: string,
    x: number,
    y: number,
    z: number,
    gain: number
  ): void {
    this._at.set(x, y, z);
    this._options.gain = gain;
    this._sink.play(name, this._options);
  }
}
