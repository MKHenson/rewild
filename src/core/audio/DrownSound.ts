import type { AudioScope, Bed } from 'rewild-audio';
import { UNDER_WATER_CUTOFF } from './UnderWaterSound';

/** The low-pass cutoff above water, open. */
const OPEN_CUTOFF = 20000;
/** Seconds the loop takes to come in and to fade. */
const ATTACK = 0.3;
const RELEASE = 0.8;

/** Whether the drowning loop plays: out of air, or held under by a creature. */
export function drowningOn(
  drowning: boolean,
  held: boolean,
  underWater: boolean
): boolean {
  return drowning || (held && underWater);
}

/**
 * Choking and thrashing while the player drowns or a creature holds them
 * under, muffled while the camera is under water. On the player bus, which
 * the world's muffle skips, so it muffles itself.
 */
export class DrownSound {
  private readonly _bed: Bed;

  constructor(scope: Pick<AudioScope, 'createBed'>) {
    this._bed = scope.createBed({
      sounds: ['drowning'],
      bus: 'player',
      filter: 'lowpass',
      attack: ATTACK,
      release: RELEASE,
    });
  }

  update(drowning: boolean, held: boolean, underWater: boolean): void {
    this._bed.set(
      drowningOn(drowning, held, underWater) ? 1 : 0,
      underWater ? UNDER_WATER_CUTOFF : OPEN_CUTOFF
    );
  }

  dispose(): void {
    this._bed.dispose(RELEASE);
  }
}
