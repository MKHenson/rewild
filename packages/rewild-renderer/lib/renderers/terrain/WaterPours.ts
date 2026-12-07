import { ChunkWaterData } from '../../../../rewild-wasm/pkg/rewild_wasm';
import { ClimateConfig } from './Biomes';
import { findLakes, waterEditData } from './Lakes';
import { terrainGenerator } from './TerrainGenerator';
import type { WaterEdit } from './WaterEdit';

// Generated lakes as water pins, poured in Rust (crates/terrain/src/pour.rs).
// A pour fills a lake from its pin until it finds a way out, grows as large as
// its flow allows or reaches the sample cap. Footprints are a cache: never
// saved, poured again from the heights whenever they are needed.
//
// Positions are samples on the world grid: sample (i, j) sits at world
// (i, −j) × metres per sample.

export type PourLimit = 'outlet' | 'flow' | 'cap';

const LIMITS: PourLimit[] = ['outlet', 'flow', 'cap'];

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

export interface PouredLake {
  cellX: number;
  cellY: number;
  bodyId: number;
  /** World height of the surface. */
  level: number;
  limit: PourLimit;
  /** The sample the water started from. */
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

/**
 * Pours the generated lake of cell (`cellX`, `cellY`) over the generator's
 * heights and `known` ones. Its lake is null where the cell holds none.
 */
export function pourLake(
  seed: number,
  climate: ClimateConfig,
  seaLevel: number,
  chunkSize: number,
  step: number,
  cellX: number,
  cellY: number,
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
  const built = terrainGenerator(seed, climate, seaLevel).pourLake(
    chunkSize,
    step,
    cellX,
    cellY,
    coords,
    heights
  );
  if (!built) return { lake: null, read: new Int32Array(0) };

  const outlet = built.outlet();
  const bounds = built.bounds();
  const start = built.start();
  const lake: PouredLake = {
    cellX,
    cellY,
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
  };
  const read = built.read();
  built.free();
  return { lake, read };
}

/** A chunk's edit and the poured lakes around it, copied for one Rust call,
 *  which takes ownership of it. */
export function chunkWaterData(
  edit: WaterEdit | null,
  pours: readonly PouredLake[] | null
): ChunkWaterData | undefined {
  if (!edit && !pours?.length) return undefined;
  const data = new ChunkWaterData();
  const editData = waterEditData(edit);
  if (editData) data.setEdit(editData);
  for (const lake of pours ?? []) {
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
  }
  return data;
}

/** Whether `lake` covers chunk (cx, cy) or one of its neighbours. */
export function pourReaches(lake: PouredLake, cx: number, cy: number): boolean {
  const { chunks } = lake;
  for (let n = 0; n < chunks.length; n += 2)
    if (Math.abs(chunks[n] - cx) <= 1 && Math.abs(chunks[n + 1] - cy) <= 1)
      return true;
  return false;
}

export interface WaterPourHost {
  /** LOD-0 samples per chunk side. */
  readonly chunkSize: number;
  readonly step: number;
  readonly seed: number;
  readonly climate: ClimateConfig;
  readonly seaLevel: number;
  /** Runs a pour on a terrain worker. */
  pour(
    cellX: number,
    cellY: number,
    known: readonly KnownHeights[]
  ): Promise<PourResult>;
  /** A sculpted chunk's heights, in memory or saved, or null where the
   *  generator builds it. */
  sculptedHeights(cx: number, cy: number): Promise<Float32Array | null>;
}

// Rounds a pour may take to pick up sculpted chunks it read without them.
const MAX_POUR_ROUNDS = 4;

/**
 * The generated lakes poured so far, kept in memory. A chunk asks for the
 * lakes around it before it builds its water.
 */
export class WaterPours {
  private poured = new Map<string, Promise<PouredLake | null>>();
  private settled = new Map<string, PouredLake>();

  constructor(private readonly host: WaterPourHost) {}

  /** Every lake poured so far. */
  get lakes(): readonly PouredLake[] {
    return [...this.settled.values()];
  }

  /** The poured lakes covering chunk (cx, cy) or its neighbours, pouring any
   *  that have not been. */
  async around(cx: number, cy: number): Promise<PouredLake[]> {
    const { chunkSize, seed, climate, seaLevel } = this.host;
    if (!climate.lakes) return [];
    const span = chunkSize - 1;
    const half = chunkSize / 2;
    const lakes = findLakes(
      seed,
      climate,
      seaLevel,
      (cx - 1) * span - half,
      -(cy + 1) * span - half,
      (cx + 1) * span + half,
      -(cy - 1) * span + half
    );
    const poured = await Promise.all(
      lakes.map((lake) => this.pour(lake.cellX, lake.cellY))
    );
    return poured.filter(
      (lake): lake is PouredLake => !!lake && pourReaches(lake, cx, cy)
    );
  }

  /** The lake of cell (cellX, cellY), poured once and kept. */
  pour(cellX: number, cellY: number): Promise<PouredLake | null> {
    const key = `${cellX},${cellY}`;
    let pending = this.poured.get(key);
    if (!pending) {
      pending = this.run(cellX, cellY).then((lake) => {
        if (lake && this.poured.get(key) === pending)
          this.settled.set(key, lake);
        return lake;
      });
      this.poured.set(key, pending);
    }
    return pending;
  }

  /** Pours the lake of cell (cellX, cellY) again, replacing what was kept. */
  repour(cellX: number, cellY: number): Promise<PouredLake | null> {
    const key = `${cellX},${cellY}`;
    this.poured.delete(key);
    this.settled.delete(key);
    return this.pour(cellX, cellY);
  }

  /** Forgets every footprint: the world they were poured over changed. */
  clear(): void {
    this.poured.clear();
    this.settled.clear();
  }

  // A pour reads the generator wherever it is not handed heights. When it
  // read a sculpted chunk it was not given, it pours again with it.
  private async run(cellX: number, cellY: number): Promise<PouredLake | null> {
    const known = new Map<string, KnownHeights>();
    let result: PourResult | null = null;
    for (let round = 0; round < MAX_POUR_ROUNDS; round++) {
      result = await this.host.pour(cellX, cellY, [...known.values()]);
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
