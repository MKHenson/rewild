import { Vector3 } from 'rewild-common';
import type { AudioEngine, AudioScope, Emitter } from 'rewild-audio';
import type { StreamPoint } from 'rewild-renderer/lib/renderers/water/StreamRibbons';
import {
  STREAM_FADE_TO,
  streamDistanceGain,
  streamLevel,
} from './streamMapping';

/** Seconds between searches for the nearest stream. */
const SEARCH_EVERY = 0.2;
/** Seconds by e the emitter glides toward a new point on the stream. */
const GLIDE = 0.3;
/** Metres the point can jump before the emitter snaps to it. */
const SNAP = 20;
/** Metres above the water the sound comes from. */
const ABOVE_WATER = 0.5;

/** The streams the sound follows. */
export interface StreamWater {
  /** The nearest point on a stream within `reach` metres of world (x, z), into `out` (TerrainRenderer.nearestStream). */
  nearestStream(x: number, z: number, reach: number, out: StreamPoint): boolean;
}

/** Running water: a loop at the nearest point on a stream, louder with its flow. */
export class StreamSound {
  private readonly _emitter: Emitter;
  private readonly _at = new Vector3();
  private readonly _point: StreamPoint = { x: 0, y: 0, z: 0, distance: 0, flow: 0 };
  private _found = false;
  private _placed = false;
  private _sinceSearch = Infinity;

  constructor(private readonly _engine: AudioEngine, scope: AudioScope) {
    this._emitter = scope.createEmitter({
      sound: 'stream-running',
      at: new Vector3(),
      gain: 0,
      rolloff: 0,
      priority: 2,
      panning: 'equalpower',
    });
  }

  update(water: StreamWater | null, seconds: number): void {
    const listener = this._engine.listenerPosition;
    this._sinceSearch += seconds;
    if (this._sinceSearch >= SEARCH_EVERY) {
      this._sinceSearch = 0;
      this._found =
        !!water &&
        water.nearestStream(listener.x, listener.z, STREAM_FADE_TO, this._point);
    }
    if (!this._found) {
      this._emitter.set(0);
      this._placed = false;
      return;
    }
    const point = this._point;
    const y = point.y + ABOVE_WATER;
    const dx = point.x - this._at.x;
    const dz = point.z - this._at.z;
    if (!this._placed || dx * dx + dz * dz > SNAP * SNAP) {
      this._at.set(point.x, y, point.z);
      this._placed = true;
    } else {
      const t = 1 - Math.exp(-seconds / GLIDE);
      this._at.set(
        this._at.x + dx * t,
        this._at.y + (y - this._at.y) * t,
        this._at.z + dz * t
      );
    }
    this._emitter.move(this._at);
    const distance = Math.hypot(
      this._at.x - listener.x,
      this._at.z - listener.z
    );
    this._emitter.set(streamLevel(point.flow) * streamDistanceGain(distance));
  }
}
