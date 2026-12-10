import { Vector3 } from 'rewild-common';
import type { AudioEngine, AudioScope, Emitter } from 'rewild-audio';
import type { PouredFall } from 'rewild-renderer/lib/renderers/water/StreamRibbons';
import { fallDistanceGain, fallLevel } from './streamMapping';

/** Seconds between searches for the loudest waterfall. */
const SEARCH_EVERY = 0.25;
/** Metres above the foot the sound comes from. */
const ABOVE_FOOT = 1;

/** The streams' falls the sound reads. */
export interface FallWater {
  readonly streamFalls: readonly PouredFall[];
}

/** A waterfall: a loop at the foot of the loudest curtain that falls far enough, louder with its flow and drop. */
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
      const distance = Math.hypot(
        fall.footX - listener.x,
        fall.footY - listener.y,
        fall.footZ - listener.z
      );
      const gain = level * fallDistanceGain(distance);
      if (gain <= this._gain) continue;
      this._gain = gain;
      this._at.set(fall.footX, fall.footY + ABOVE_FOOT, fall.footZ);
    }
  }
}
