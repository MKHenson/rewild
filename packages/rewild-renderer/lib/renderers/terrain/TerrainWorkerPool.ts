import type { PaintMask } from './PaintMask';
import type { ScatterKillSet } from './ScatterKillSet';
import type { ScatterInstances } from './Scatter';
import type { NeighbourWet, WaterMap } from './WaterMap';
import type { StreamMap } from './StreamMap';
import type {
  KnownHeights,
  PourOrigin,
  PourResult,
  PouredLake,
} from './WaterPours';

interface TerrainWorkerRequest {
  chunkSize: number;
  lod: number;
  position: { x: number; y: number };
  seed: number;
  climatePreset: string;
  seaLevel: number;
  // Snapshot heights for a saved chunk — the worker meshes these instead of
  // generating. Structured-cloned (not transferred): the chunk keeps its copy
  // for the other LOD requests.
  heights?: Float32Array;
  // Pre-assembled (chunkSize+2)² apron — the chunk's heights plus a ring: the
  // real neighbour heights for an edited chunk, or the cached generator ring for
  // an unedited one. Supersedes `heights` (it carries them). See
  // BuildChunkMeshRequest.
  apron?: Float32Array;
  // The heights are an edit/snapshot rather than generator output, so the
  // worker's noise apron would not match them. See BuildChunkMeshRequest.
  edited?: boolean;
  // The chunk's painted biome mask. Structured-cloned (not transferred) — the
  // chunk keeps its copy for the other LOD requests and for the next stroke.
  biomeMask?: PaintMask;
  // Generate scatter instances alongside the mesh. Requested once per chunk —
  // scatter is chunk state, not per-LOD state.
  scatter?: boolean;
  // The chunk's painted scatter density mask. Structured-cloned on the same
  // terms as biomeMask.
  scatterMask?: PaintMask;
  // Instances plucked here. A Set survives structured cloning, so it crosses
  // as the membership test placement wants rather than a list to rebuild.
  scatterKills?: ScatterKillSet;
  // The pours covering the chunk or its neighbours. Structured-cloned:
  // the renderer keeps them for every chunk they cover.
  pours?: PouredLake[];
  // The loaded neighbours' wet texels, for the shore distance. Built per
  // request, so it could be transferred, but at nine small planes the clone
  // costs little.
  neighbourWet?: NeighbourWet;
  // The chunk already holds a current splat / water map, so the build leaves
  // them out. See BuildChunkMeshRequest.
  skipSplat?: boolean;
  skipWater?: boolean;
  // The chunk's mesh is current, so the build leaves it out. See
  // BuildChunkMeshRequest.
  skipMesh?: boolean;
  // The chunk's resident shore distance, for scatter when skipWater.
  shore?: Uint8Array;
  // The chunk's stream apron coverage and surface, for carving the mesh and
  // standing scatter on it when skipWater.
  streamCoverage?: Uint8Array;
  streamSurface?: Float32Array;
}

export interface TerrainWorkerResponse {
  // Splat map: each texel's strongest palette ids and their weights, as two
  // RGBA8 planes (see generateSplatMap). Absent with skipSplat.
  splat?: Uint8Array;
  vertices: Float32Array;
  uvs: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  // Full LOD-0 heightfield the mesh was built from (see BuildChunkMeshResult).
  heights: Float32Array;
  // Per-layer instance lists; empty unless the request asked for scatter.
  scatter: ScatterInstances[];
  // Chunk-wide water map (see BuildChunkMeshResult). Null means dry. Absent
  // with skipWater.
  water?: WaterMap | null;
  // The streams across the chunk. Null where none reaches it; absent with
  // skipWater.
  stream?: StreamMap | null;
  // The generator's apron ring, when this build generated the heights.
  ring?: Float32Array;
}

/** One pour. See pourWater in WaterPours. */
export interface PourRequest {
  chunkSize: number;
  step: number;
  seed: number;
  climatePreset: string;
  seaLevel: number;
  origin: PourOrigin;
  known: KnownHeights[];
}

type WorkerMessage =
  | ({ type: 'start' } & TerrainWorkerRequest)
  | ({ type: 'pour' } & PourRequest);

interface QueuedRequest {
  message: WorkerMessage;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

interface PooledWorker {
  worker: Worker;
  busy: boolean;
  pending: QueuedRequest | null;
}

export class TerrainWorkerPool {
  private workers: PooledWorker[];
  private queue: QueuedRequest[] = [];

  constructor(size: number = Math.min(navigator.hardwareConcurrency ?? 4, 4)) {
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker('/terrainWorker.js', { type: 'module' });
      const pooled: PooledWorker = { worker, busy: false, pending: null };
      worker.onmessage = (event) => this.handleMessage(pooled, event);
      worker.onerror = (event) => this.handleError(pooled, event);
      return pooled;
    });
  }

  enqueue(request: TerrainWorkerRequest): Promise<TerrainWorkerResponse> {
    return this.post({ type: 'start', ...request });
  }

  /** Pours run ahead of queued chunk builds, which wait on them. */
  pour(request: PourRequest): Promise<PourResult> {
    return this.post({ type: 'pour', ...request });
  }

  private post<T>(message: WorkerMessage): Promise<T> {
    return new Promise((resolve, reject) => {
      const queued: QueuedRequest = {
        message,
        resolve: resolve as (data: unknown) => void,
        reject,
      };
      const idle = this.workers.find((w) => !w.busy);
      if (idle) {
        this.dispatch(idle, queued);
      } else if (message.type === 'pour') {
        const builds = this.queue.findIndex((q) => q.message.type !== 'pour');
        this.queue.splice(builds < 0 ? this.queue.length : builds, 0, queued);
      } else {
        this.queue.push(queued);
      }
    });
  }

  private dispatch(pooled: PooledWorker, queued: QueuedRequest): void {
    pooled.busy = true;
    pooled.pending = queued;
    pooled.worker.postMessage(queued.message);
  }

  private handleMessage(pooled: PooledWorker, event: MessageEvent): void {
    const pending = pooled.pending;
    pooled.busy = false;
    pooled.pending = null;

    pending?.resolve(event.data);

    const next = this.queue.shift();
    if (next) this.dispatch(pooled, next);
  }

  private handleError(pooled: PooledWorker, event: ErrorEvent): void {
    const pending = pooled.pending;
    pooled.busy = false;
    pooled.pending = null;

    pending?.reject(new Error(`Terrain worker error: ${event.message}`));

    const next = this.queue.shift();
    if (next) this.dispatch(pooled, next);
  }

  dispose(): void {
    for (const { worker, pending } of this.workers) {
      worker.terminate();
      pending?.reject(new Error('TerrainWorkerPool disposed'));
    }
    for (const queued of this.queue) {
      queued.reject(new Error('TerrainWorkerPool disposed'));
    }
    this.workers.length = 0;
    this.queue.length = 0;
  }
}
