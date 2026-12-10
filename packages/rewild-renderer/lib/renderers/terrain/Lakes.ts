import { ClimateConfig } from './Biomes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { terrainGenerator } from './TerrainGenerator';
import {
  LAKE_WATER,
  MAX_WATER_TYPES,
  OCEAN_WATER,
  getWaterTypeIndex,
} from './Water';
import type { PouredLake } from './WaterPours';

// Seeded pins, generated in Rust (crates/terrain/src/lakes.rs): at most one
// per cell of a coarse grid, each with a flow, found by any chunk from the
// seed. The pour decides what each becomes; the ground is never shaped for
// one.
//
// Positions are in lake space: the world's sample coordinates as the height
// noise reads them. A field of width W and height H at chunk offset o puts its
// sample (x, y) at (x - W/2 + o.x, y - H/2 - o.y).

export const OCEAN_BODY_ID = 0;

export interface SeededPin {
  cellX: number;
  cellY: number;
  /** Has the top bit set, so it is never the ocean's or a placed pin's. */
  bodyId: number;
  /** Lake space. */
  u: number;
  v: number;
  /** Cubic metres a second. */
  flow: number;
}

/** One body of water a chunk's water map holds. */
export interface WaterBody {
  /** OCEAN_BODY_ID, or the pour's bodyId. */
  id: number;
  /** World height of the surface. */
  level: number;
  /** The lowest point of the rim: the level cannot rise above it. */
  spillHeight: number;
  /** Palette weights of the body's water, MAX_WATER_TYPES long. */
  typeWeights: number[];
}

function bodyWeights(
  climate: ClimateConfig,
  name: typeof OCEAN_WATER | typeof LAKE_WATER
): number[] {
  const weights = new Array<number>(MAX_WATER_TYPES).fill(0);
  const index = getWaterTypeIndex(climate, name);
  if (index >= 0 && index < MAX_WATER_TYPES) weights[index] = 1;
  return weights;
}

export function oceanBody(climate: ClimateConfig, seaLevel: number): WaterBody {
  return {
    id: OCEAN_BODY_ID,
    level: seaLevel,
    spillHeight: seaLevel,
    typeWeights: bodyWeights(climate, OCEAN_WATER),
  };
}

/** A poured lake's record. Its level is where the pour left it, which is
 *  also as high as it can rise. */
export function pouredBody(lake: PouredLake, climate: ClimateConfig): WaterBody {
  return {
    id: lake.bodyId,
    level: lake.level,
    spillHeight: lake.level,
    typeWeights: bodyWeights(climate, LAKE_WATER),
  };
}

/** Every seeded pin in the lake-space box [u0, u1] × [v0, v1]. */
export function findSeededPins(
  seed: number,
  climate: ClimateConfig,
  seaLevel: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number
): SeededPin[] {
  if (!climate.lakes) return [];
  return terrainGenerator(seed, climate, seaLevel).seededPins(u0, v0, u1, v1);
}

/** What became of one pin cell's roll, for debugging. */
export interface LakeCellReport {
  cellX: number;
  cellY: number;
  outcome: 'no roll' | 'crowded' | 'ocean' | 'pin';
  /** The candidate's place in lake space; NaN with no roll. */
  u: number;
  v: number;
  pin: SeededPin | null;
}

/**
 * What every pin cell overlapping the lake-space box did: rolled nothing,
 * lost to a neighbour, fell in the sea, or holds a pin. For debugging.
 */
export function inspectLakeCells(
  seed: number,
  climate: ClimateConfig,
  seaLevel: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number
): LakeCellReport[] {
  if (!climate.lakes) return [];
  return terrainGenerator(seed, climate, seaLevel).inspectLakes(u0, v0, u1, v1);
}

/** Lake space from world metres, written into `out` as [u, v]. */
export function worldToLakeSpace(
  x: number,
  z: number,
  out: Float64Array
): void {
  out[0] = x / TERRAIN_METERS_PER_SAMPLE - 0.5;
  out[1] = -z / TERRAIN_METERS_PER_SAMPLE - 0.5;
}

/** World metres from lake space, written into `out` as [x, z]. */
export function lakeSpaceToWorld(
  u: number,
  v: number,
  out: Float64Array
): void {
  out[0] = (u + 0.5) * TERRAIN_METERS_PER_SAMPLE;
  out[1] = -(v + 0.5) * TERRAIN_METERS_PER_SAMPLE;
}
