import { Vector3 } from 'rewild-common';
import type { AudioScope, PlayOptions } from 'rewild-audio';
import { CreatureSounds } from '../creatures/CreatureSounds';

/** Metres long from which a body hitting the water makes the big splash. */
export const BIG_BODY = 1.5;
/** m/s at which a body hitting the water is at full gain. */
export const LOUD_HIT = 8;
/** A surface splash's gain for the smallest fish; a metre more adds 1. */
export const SPLASH_SOFTEST = 0.5;
/** How fast a blow fades with distance, so it carries from the shore. */
export const BLOW_ROLLOFF = 0.25;
/** How fast a call fades with distance. */
export const CALL_ROLLOFF = 0.15;

export type HitWaterSoundName = 'body-splash-small' | 'body-splash-big';

/** The splash for a body `length` metres long hitting the water. */
export function hitWaterSound(length: number): HitWaterSoundName {
  return length >= BIG_BODY ? 'body-splash-big' : 'body-splash-small';
}

/**
 * Plays what creatures do in 3D on the effects bus, so the under-water muffle
 * applies: fish breaking the surface, bodies hitting the water, bites,
 * stings, whales blowing and calling.
 */
export class CreatureSoundPlayer implements CreatureSounds {
  private readonly _at = new Vector3();
  private readonly _options: PlayOptions = {
    at: this._at,
    bus: 'effects',
    gain: 1,
    rolloff: 1,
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

  blow(x: number, y: number, z: number, size: number): void {
    const gain = Math.min(1, 0.5 + 0.5 * size);
    this._play('ocean-breath', x, y, z, gain, BLOW_ROLLOFF);
  }

  call(sound: string, x: number, y: number, z: number, size: number): void {
    this._play(sound, x, y, z, Math.min(1, 0.6 + 0.4 * size), CALL_ROLLOFF);
  }

  private _play(
    name: string,
    x: number,
    y: number,
    z: number,
    gain: number,
    rolloff = 1
  ): void {
    this._at.set(x, y, z);
    this._options.gain = gain;
    this._options.rolloff = rolloff;
    this._sink.play(name, this._options);
  }
}
