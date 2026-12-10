import { Vector3 } from 'rewild-common';
import type { AudioEngine, AudioScope, Emitter } from 'rewild-audio';
import type { PouredFall } from 'rewild-renderer/lib/renderers/water/StreamRibbons';
import { fallDistanceGain, fallLevel } from './streamMapping';

/** Seconds between searches for the loudest waterfall. */
const SEARCH_EVERY = 0.25;
/** Metres above the sheet the sound comes from. */
const ABOVE_SHEET = 1;

/** The streams' falls the sound reads. */
export interface FallWater {
  readonly streamFalls: readonly PouredFall[];
}

/** A waterfall: a loop at the point of the loudest curtain nearest the listener, for curtains that fall far enough, louder with their flow and drop. */
export class StreamFallSound {
  private readonly _emitter: Emitter;
  private readonly _at = new Vector3();
  private _gain = 0;
  private _sinceSearch = Infinity;

  constructor(private readonly _engine: AudioEngine, scope: AudioScope) {
    this._emitter = scope.createEmitter({
      sound: 'stream-fall',
      at: new Vector3(),
      gain: 0,
      rolloff: 0,
      priority: 2,
      panning: 'equalpower',
    });
  }

  update(water: FallWater | null, seconds: number): void {
    this._sinceSearch += seconds;
    if (this._sinceSearch >= SEARCH_EVERY) {
      this._sinceSearch = 0;
      this._search(water);
    }
    this._emitter.move(this._at);
    this._emitter.set(this._gain);
  }

  private _search(water: FallWater | null): void {
    const listener = this._engine.listenerPosition;
    this._gain = 0;
    if (!water) return;
    for (const { fall } of water.streamFalls) {
      const level = fallLevel(fall.flow, fall.drop);
      if (level <= 0) continue;
      const dx = fall.footX - fall.x;
      const dy = fall.footY - fall.y;
      const dz = fall.footZ - fall.z;
      const length = dx * dx + dy * dy + dz * dz;
      const t =
        length > 0
          ? Math.min(
              1,
              Math.max(
                0,
                ((listener.x - fall.x) * dx +
                  (listener.y - fall.y) * dy +
                  (listener.z - fall.z) * dz) /
                  length
              )
            )
          : 1;
      const x = fall.x + dx * t;
      const y = fall.y + dy * t;
      const z = fall.z + dz * t;
      const distance = Math.hypot(x - listener.x, y - listener.y, z - listener.z);
      const gain = level * fallDistanceGain(distance);
      if (gain <= this._gain) continue;
      this._gain = gain;
      this._at.set(x, y + ABOVE_SHEET, z);
    }
  }
}
