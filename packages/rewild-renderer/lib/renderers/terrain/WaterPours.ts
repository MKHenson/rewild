import {
  ChunkWaterData,
  PourBuild,
} from '../../../../rewild-wasm/pkg/rewild_wasm';
import { ClimateConfig } from './Biomes';
import { findSeededPins } from './Lakes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { terrainGenerator } from './TerrainGenerator';
import type { WaterPin } from './WaterPins';

// Where water stands, poured in Rust (crates/terrain/src/pour.rs). A pour
// fills from a start until it finds a way out, grows as large as its flow
// allows or reaches the sample cap. Water that finds a way out runs on
// downhill as a stream (stream.rs), filling dips as ponds. Three things pour:
// generated lakes, placed pins, and the sea into sculpted chunks. Footprints
// are a cache: never saved, poured again from the heights and the pins
// whenever they are needed.
//
// Positions are samples on the world grid: sample (i, j) sits at world
// (i, −j) × metres per sample.

export type PourLimit = 'outlet' | 'flow' | 'cap';

const LIMITS: PourLimit[] = ['outlet', 'flow', 'cap'];

/** What a pour starts from. */
export type PourOrigin =
  | { kind: 'lake'; cellX: number; cellY: number }
  | { kind: 'pin'; pin: WaterPin }
  | { kind: 'sea'; cx: number; cy: number };

export function pourKey(origin: PourOrigin): string {
  switch (origin.kind) {
    case 'lake':
      return `lake:${origin.cellX},${origin.cellY}`;
    case 'pin':
      return `pin:${origin.pin.id}`;
    case 'sea':
      return `sea:${origin.cx},${origin.cy}`;
  }
}

export interface PourOutlet {
  i: number;
  j: number;
  /** The ground there, or the other water's level. */
  height: number;
  /** It runs into other water. */
  water: boolean;
  /** The other water is the sea: the lake is a lagoon. */
  sea: boolean;
}

/** What a stream ran into. */
export type StreamEnd = 'sea' | 'lake' | 'pond' | 'steps' | 'ponds' | 'held';

const STREAM_ENDS: StreamEnd[] = ['sea', 'lake', 'pond', 'steps', 'ponds', 'held'];

/** The water that runs into a lake from its pin and out of it. */
export interface PouredStream {
  /** Metres across. */
  width: number;
  /** Metres from bed to surface. */
  depth: number;
  /** Cubic metres a second. */
  flow: number;
  /** (x, z, surface) per point in world metres, the runs end to end. A run
   *  starts at the lake's or a pond's outlet; its surface never rises. */
  points: Float32Array;
  /** Share of `flow` per point: 1 throughout, unless a limit cut the stream
   *  short, when it falls to 0 at its end. */
  shares: Float32Array;
  /** The first point of each run, then the end of the last. */
  runs: Uint32Array;
  /** (cx, cy) pairs of the chunks the stream or its wet banks reach. */
  chunks: Int32Array;
  end: StreamEnd;
}

export interface PouredLake {
  origin: PourOrigin;
  key: string;
  bodyId: number;
  /** World height of the surface. */
  level: number;
  limit: PourLimit;
  /** The sample the water filled from: a placed pin's settles downhill. */
  pinI: number;
  pinJ: number;
  outlet: PourOutlet | null;
  /** Samples under water. */
  samples: number;
  /** Inclusive sample bounds of the water; null with no lake. */
  bounds: { i0: number; j0: number; i1: number; j1: number } | null;
  chunkSize: number;
  step: number;
  /** (cx, cy) pairs of the chunks `coverage` covers. */
  chunks: Int32Array;
  /** One water map plane per chunk, in `chunks` order: 255 where lake. */
  coverage: Uint8Array;
  /** The stream from the outlet; null where the water has no way out. */
  stream: PouredStream | null;
  /** The dips the stream filled, each a lake of its own with no stream. */
  ponds: PouredLake[];
}

/** A sculpted chunk's LOD-0 heights, which a pour reads in place of the
 *  generator's. */
export interface KnownHeights {
  cx: number;
  cy: number;
  heights: Float32Array;
}

export interface PourResult {
  lake: PouredLake | null;
  /** (cx, cy) pairs of every chunk the pour read. */
  read: Int32Array;
}

function pouredStream(built: PourBuild): PouredStream | null {
  if (!built.hasStream) return null;
  return {
    width: built.streamWidth,
    depth: built.streamDepth,
    flow: built.streamFlow,
    points: built.streamPoints(),
    shares: built.streamShares(),
    runs: built.streamRuns(),
    chunks: built.streamChunks(),
    end: STREAM_ENDS[built.streamEnd],
  };
}

function pouredLake(
  built: PourBuild,
  origin: PourOrigin,
  chunkSize: number,
  step: number,
  key = pourKey(origin)
): PouredLake {
  const outlet = built.outlet();
  const bounds = built.bounds();
  const start = built.start();
  const ponds: PouredLake[] = [];
  for (let n = 0; n < built.pondCount; n++) {
    const pond = built.takePond(n);
    if (!pond) continue;
    ponds.push(
      pouredLake(pond, origin, chunkSize, step, `${key}/pond:${n}`)
    );
    pond.free();
  }
  return {
    origin,
    key,
    bodyId: built.bodyId,
    level: built.level,
    limit: LIMITS[built.limit],
    pinI: start[0],
    pinJ: start[1],
    outlet:
      outlet.length === 0
        ? null
        : {
            i: outlet[0],
            j: outlet[1],
            height: outlet[2],
            water: outlet[3] !== 0,
            sea: outlet[4] !== 0,
          },
    samples: built.samples,
    bounds:
      bounds.length === 0
        ? null
        : { i0: bounds[0], j0: bounds[1], i1: bounds[2], j1: bounds[3] },
    chunkSize,
    step,
    chunks: built.coverageChunks(),
    coverage: built.takeCoverage(),
    stream: pouredStream(built),
    ponds,
  };
}

/** Every lake `lakes` hold: each one, then its ponds. */
export function* pouredWaters(
  lakes: Iterable<PouredLake>
): Generator<PouredLake> {
  for (const lake of lakes) {
    yield lake;
    yield* lake.ponds;
  }
}

/** Whether `lake` covers the water map texel nearest world sample (i, j). */
export function pourCovers(lake: PouredLake, i: number, j: number): boolean {
  const planes = lake.chunks.length / 2;
  if (planes === 0) return false;
  const { step } = lake;
  const span = lake.chunkSize - 1;
  const a = Math.round(i / step) * step + span / 2;
  const b = Math.round(j / step) * step + span / 2;
  const tx = Math.floor(a / span);
  const ty = Math.floor(b / span);
  const size = Math.round(Math.sqrt(lake.coverage.length / planes));
  const texel = (a - tx * span) / step + ((b - ty * span) / step) * size;
  for (let c = 0; c < planes; c++)
    if (lake.chunks[c * 2] === tx && lake.chunks[c * 2 + 1] === -ty)
      return lake.coverage[c * size * size + texel] > 0;
  return false;
}

/** The buffers a worker transfers rather than copies. */
export function pourTransferables(lake: PouredLake | null): ArrayBuffer[] {
  if (!lake) return [];
  const buffers: ArrayBuffer[] = [];
  for (const water of pouredWaters([lake])) {
    buffers.push(
      water.chunks.buffer as ArrayBuffer,
      water.coverage.buffer as ArrayBuffer
    );
    const stream = water.stream;
    if (stream)
      buffers.push(
        stream.points.buffer as ArrayBuffer,
        stream.shares.buffer as ArrayBuffer,
        stream.runs.buffer as ArrayBuffer,
        stream.chunks.buffer as ArrayBuffer
      );
  }
  return buffers;
}

/**
 * Pours from `origin` over the generator's heights and `known` ones. The lake
 * is null where a generated cell holds none or nothing joins the sea.
 */
export function pourWater(
  seed: number,
  climate: ClimateConfig,
  seaLevel: number,
  chunkSize: number,
  step: number,
  origin: PourOrigin,
  known: readonly KnownHeights[]
): PourResult {
  const plane = chunkSize * chunkSize;
  const coords = new Int32Array(known.length * 2);
  const heights = new Float32Array(known.length * plane);
  known.forEach((k, n) => {
    coords[n * 2] = k.cx;
    coords[n * 2 + 1] = k.cy;
    heights.set(k.heights, n * plane);
  });
  const generator = terrainGenerator(seed, climate, seaLevel);

  let built: PourBuild | undefined;
  let read: Int32Array;
  if (origin.kind === 'sea') {
    const sea = generator.pourSea(
      chunkSize,
      step,
      origin.cx,
      origin.cy,
      coords,
      heights
    );
    built = sea.takePour();
    read = sea.read();
    sea.free();
  } else {
    if (origin.kind === 'lake')
      built = generator.pourSeededPin(
        chunkSize,
        step,
        origin.cellX,
        origin.cellY,
        coords,
        heights
      );
    else {
      const { pin } = origin;
      built = generator.pourPin(
        chunkSize,
        step,
        pin.id,
        pin.x,
        pin.z,
        pin.flow,
        coords,
        heights
      );
    }
    read = built ? built.read() : new Int32Array(0);
  }
  if (!built) return { lake: null, read };
  const lake = pouredLake(built, origin, chunkSize, step);
  built.free();
  return { lake, read };
}

/** The pours around a chunk, their ponds and their streams, copied for one
 *  Rust call, which takes ownership of them. */
export function chunkWaterData(
  pours: readonly PouredLake[] | null
): ChunkWaterData | undefined {
  if (!pours?.length) return undefined;
  const data = new ChunkWaterData();
  for (const lake of pourWatersOf(pours)) {
    const sea = lake.outlet?.sea
      ? new Int32Array([lake.outlet.i, lake.outlet.j])
      : new Int32Array(0);
    data.addPour(
      lake.bodyId,
      lake.level,
      lake.pinI,
      lake.pinJ,
      sea,
      lake.chunkSize,
      lake.step,
      lake.chunks,
      lake.coverage
    );
    const { stream } = lake;
    if (stream) data.addStream(stream.width, stream.points, stream.runs, stream.shares);
  }
  return data;
}

function pourWatersOf(pours: readonly PouredLake[]): PouredLake[] {
  return [...pouredWaters(pours)];
}

function chunksReach(chunks: Int32Array, cx: number, cy: number): boolean {
  for (let n = 0; n < chunks.length; n += 2)
    if (Math.abs(chunks[n] - cx) <= 1 && Math.abs(chunks[n + 1] - cy) <= 1)
      return true;
  return false;
}

/** Whether `lake`, its ponds or its stream cover chunk (cx, cy) or one of its
 *  neighbours. */
export function pourReaches(lake: PouredLake, cx: number, cy: number): boolean {
  for (const water of pouredWaters([lake])) {
    if (chunksReach(water.chunks, cx, cy)) return true;
    if (water.stream && chunksReach(water.stream.chunks, cx, cy)) return true;
  }
  return false;
}

/**
 * Whether a change to the ground over the inclusive sample box (i0, j0)–(i1,
 * j1) can move `lake`: the box comes within `margin` samples of its water,
 * its start, its outlet, a placed pin it ran down from, its stream or a pond.
 */
export function pourTouches(
  lake: PouredLake,
  i0: number,
  j0: number,
  i1: number,
  j1: number,
  margin: number
): boolean {
  if (lakeTouches(lake, i0, j0, i1, j1, margin)) return true;
  for (const pond of lake.ponds)
    if (lakeTouches(pond, i0, j0, i1, j1, margin)) return true;
  const points = lake.stream?.points;
  if (!points) return false;
  const mps = TERRAIN_METERS_PER_SAMPLE;
  for (let p = 0; p < points.length; p += 3) {
    const i = points[p] / mps;
    const j = -points[p + 1] / mps;
    if (
      i >= i0 - margin &&
      i <= i1 + margin &&
      j >= j0 - margin &&
      j <= j1 + margin
    )
      return true;
  }
  return false;
}

function lakeTouches(
  lake: PouredLake,
  i0: number,
  j0: number,
  i1: number,
  j1: number,
  margin: number
): boolean {
  let li0 = lake.pinI;
  let lj0 = lake.pinJ;
  let li1 = lake.pinI;
  let lj1 = lake.pinJ;
  const { bounds, outlet } = lake;
  if (bounds) {
    li0 = Math.min(li0, bounds.i0);
    lj0 = Math.min(lj0, bounds.j0);
    li1 = Math.max(li1, bounds.i1);
    lj1 = Math.max(lj1, bounds.j1);
  }
  if (outlet) {
    li0 = Math.min(li0, outlet.i);
    lj0 = Math.min(lj0, outlet.j);
    li1 = Math.max(li1, outlet.i);
    lj1 = Math.max(lj1, outlet.j);
  }
  if (lake.origin.kind === 'pin') {
    const pi = Math.round(lake.origin.pin.x / TERRAIN_METERS_PER_SAMPLE);
    const pj = Math.round(-lake.origin.pin.z / TERRAIN_METERS_PER_SAMPLE);
    li0 = Math.min(li0, pi);
    lj0 = Math.min(lj0, pj);
    li1 = Math.max(li1, pi);
    lj1 = Math.max(lj1, pj);
  }
  return (
    i0 <= li1 + margin &&
    i1 >= li0 - margin &&
    j0 <= lj1 + margin &&
    j1 >= lj0 - margin
  );
}

export interface WaterPourHost {
  /** LOD-0 samples per chunk side. */
  readonly chunkSize: number;
  readonly step: number;
  readonly seed: number;
  readonly climate: ClimateConfig;
  readonly seaLevel: number;
  /** Runs a pour on a terrain worker. */
  pour(origin: PourOrigin, known: readonly KnownHeights[]): Promise<PourResult>;
  /** A sculpted chunk's heights, in memory or saved, or null where the
   *  generator builds it. */
  sculptedHeights(cx: number, cy: number): Promise<Float32Array | null>;
  /** Told of each pour as it settles, kept or not. */
  settled?(lake: PouredLake | null, key: string): void;
}

// Rounds a pour may take to pick up sculpted chunks it read without them.
const MAX_POUR_ROUNDS = 4;

/**
 * The pours so far, kept in memory, and the level's placed pins. A chunk asks
 * for the pours around it before it builds its water.
 */
export class WaterPours {
  private poured = new Map<string, Promise<PouredLake | null>>();
  private settled = new Map<string, PouredLake>();
  private placed = new Map<number, WaterPin>();
  private pinsReady: Promise<unknown> = Promise.resolve();
  private _version = 0;

  constructor(private readonly host: WaterPourHost) {}

  /** Bumped whenever a pour settles or is forgotten. */
  get version(): number {
    return this._version;
  }

  /** Every pour settled so far. */
  get lakes(): readonly PouredLake[] {
    return [...this.settled.values()];
  }

  /** The level's placed pins. */
  get pins(): readonly WaterPin[] {
    return [...this.placed.values()];
  }

  /** The settled pour of `key`, if any. */
  settledPour(key: string): PouredLake | null {
    return this.settled.get(key) ?? null;
  }

  /** Chunks wait on `ready` before they ask for the pins around them. */
  waitForPins(ready: Promise<unknown>): void {
    this.pinsReady = ready.catch(() => undefined);
  }

  /** Replaces the placed pins, forgetting the old ones' footprints. */
  setPins(pins: readonly WaterPin[]): void {
    for (const id of this.placed.keys()) this.forget(`pin:${id}`);
    this.placed = new Map(pins.map((pin) => [pin.id, pin]));
  }

  /** Places `pin` or replaces the one with its id, and pours it again. */
  setPin(pin: WaterPin): Promise<PouredLake | null> {
    this.placed.set(pin.id, pin);
    return this.repour({ kind: 'pin', pin });
  }

  /** Removes pin `id` and its footprint. */
  removePin(id: number): void {
    this.placed.delete(id);
    this.forget(`pin:${id}`);
  }

  /** The pours covering chunk (cx, cy) or its neighbours, pouring any that
   *  have not been. */
  async around(cx: number, cy: number): Promise<PouredLake[]> {
    await this.pinsReady;
    const pending: Promise<PouredLake | null>[] = [];
    for (const pin of this.placed.values())
      pending.push(this.pour({ kind: 'pin', pin }));

    const { chunkSize, seed, climate, seaLevel } = this.host;
    if (climate.lakes) {
      const span = chunkSize - 1;
      const half = chunkSize / 2;
      const pins = findSeededPins(
        seed,
        climate,
        seaLevel,
        (cx - 1) * span - half,
        -(cy + 1) * span - half,
        (cx + 1) * span + half,
        -(cy - 1) * span + half
      );
      for (const pin of pins)
        pending.push(
          this.pour({ kind: 'lake', cellX: pin.cellX, cellY: pin.cellY })
        );
    }

    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        pending.push(this.pour({ kind: 'sea', cx: cx + dx, cy: cy + dy }));

    const poured = await Promise.all(pending);
    const around = new Map<string, PouredLake>();
    for (const lake of [...poured, ...this.settled.values()])
      if (lake && pourReaches(lake, cx, cy)) around.set(lake.key, lake);
    return [...around.values()];
  }

  /** The pour from `origin`, poured once and kept. */
  pour(origin: PourOrigin): Promise<PouredLake | null> {
    const key = pourKey(origin);
    let pending = this.poured.get(key);
    if (!pending) {
      pending = this.run(origin).then((lake) => {
        if (this.poured.get(key) !== pending) return lake;
        if (lake) this.settled.set(key, lake);
        else this.settled.delete(key);
        this._version++;
        this.host.settled?.(lake, key);
        return lake;
      });
      this.poured.set(key, pending);
    }
    return pending;
  }

  /** Pours from `origin` again, replacing what was kept. */
  repour(origin: PourOrigin): Promise<PouredLake | null> {
    this.poured.delete(pourKey(origin));
    return this.pour(origin);
  }

  /** Forgets every footprint, keeping the pins: the world they were poured
   *  over changed. */
  clear(): void {
    this.poured.clear();
    this.settled.clear();
    this._version++;
  }

  private forget(key: string): void {
    this.poured.delete(key);
    this.settled.delete(key);
    this._version++;
  }

  // A pour reads the generator wherever it is not handed heights. When it
  // read a sculpted chunk it was not given, it pours again with it. The sea
  // pours only into sculpted chunks with ground below sea level.
  private async run(origin: PourOrigin): Promise<PouredLake | null> {
    const known = new Map<string, KnownHeights>();
    if (origin.kind === 'sea') {
      const heights = await this.host.sculptedHeights(origin.cx, origin.cy);
      const sea = this.host.seaLevel;
      if (!heights || !heights.some((h) => h < sea)) return null;
      known.set(`${origin.cx},${origin.cy}`, {
        cx: origin.cx,
        cy: origin.cy,
        heights,
      });
    }

    let result: PourResult | null = null;
    for (let round = 0; round < MAX_POUR_ROUNDS; round++) {
      result = await this.host.pour(origin, [...known.values()]);
      const { read } = result;
      let added = false;
      for (let n = 0; n < read.length; n += 2) {
        const cx = read[n];
        const cy = read[n + 1];
        const key = `${cx},${cy}`;
        if (known.has(key)) continue;
        const heights = await this.host.sculptedHeights(cx, cy);
        if (!heights) continue;
        known.set(key, { cx, cy, heights });
        added = true;
      }
      if (!added) break;
    }
    return result?.lake ?? null;
  }
}
