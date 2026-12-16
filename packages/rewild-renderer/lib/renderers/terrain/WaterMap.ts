import { Vector2 } from 'rewild-common';
import { ClimateConfig } from './Biomes';
import { OCEAN_BODY_ID, WaterBody, oceanBody, pouredBody } from './Lakes';
import { BIOME_MASK_STEP, paintMaskSize } from './PaintMask';
import { terrainGenerator } from './TerrainGenerator';
import { PouredLake, chunkWaterData, pouredWaters } from './WaterPours';
import { toFloat16 } from '../../utils/float16';

// Where a chunk's water is, how high, and what kind: the ocean and the pours
// around the chunk. Generated in Rust
// (crates/terrain/src/water.rs).
//
// Texels sit on LOD-0 samples every WATER_MAP_STEP samples, like a paint mask,
// so neighbouring chunks share their edge texels. Heights and levels are f16
// relative to the chunk's base level, which keeps them precise near the
// waterline at any world height.

export const WATER_MAP_STEP = BIOME_MASK_STEP;

/** Metres above a covered level the swash can run up: water shows over ground
 *  below it. Mirrors SWASH_REACH in water.rs. */
export const SWASH_REACH = 1.5;
/** Metres above a covered level within which a chunk keeps its water map for
 *  the terrain's wet band, though no water shows. */
export const WET_BAND_REACH = 2;
/** Metres past which all water counts as open: shore distances stop here.
 *  Mirrors SHORE_CAP in water.rs. */
export const SHORE_CAP = 255;

export interface WaterMap {
  size: number;
  step: number;
  /** Lowest water level in the chunk. `level` and `heights` are relative to it. */
  baseLevel: number;
  /** Highest water level in the chunk. */
  maxLevel: number;
  /** Whether water shows anywhere in the chunk. False keeps the map for the
   *  terrain's wet band alone. */
  shows: boolean;
  /** f16 bits: water surface height − baseLevel. */
  level: Uint16Array;
  /** f16 bits: terrain height − baseLevel. */
  heights: Uint16Array;
  /** 0..255: how much water the texel holds. Zero is dry at any height. */
  coverage: Uint8Array;
  /** RGBA8 weights over the climate's water palette. */
  typeWeights: Uint8Array;
  /** The water body that owns the texel. 0 is the ocean. */
  bodyIds: Uint32Array;
  /** RG8 snorm flow direction. Zero is still water. */
  flow: Int8Array;
  /** Metres to the nearest dry texel, up to SHORE_CAP. 0 where dry. Counts
   *  dry ground in neighbouring chunks. */
  shore: Uint8Array;
  /** 1 where water stands: covered, over ground below the level. */
  wet: Uint8Array;
  /** RGBA8 weights over the sea's tints (SeaConfig.tints). Clear water takes
   *  what they leave. */
  tintWeights: Uint8Array;
  /** 0..255: scale on the surf's strength (SeaBiomeParams.surf), 255 for
   *  full surf. */
  surf: Uint8Array;
  /** RGBA8: how much of the surface each of the climate's water covers
   *  (ClimateConfig.waterCovers) covers. */
  coverWeights: Uint8Array;
  /** The record of every body that covers a texel here. */
  bodies: WaterBody[];
}

export { OCEAN_BODY_ID };

/** The wet texels of a chunk's neighbours, for its shore distance: nine
 *  water-map-sized planes, slot (dy + 1) * 3 + dx + 1 holding the neighbour dx
 *  texel columns and dy texel rows over, each flagged by bit `slot` of
 *  `present`. Mirrors NeighbourWet in water.rs. */
export interface NeighbourWet {
  wet: Uint8Array;
  present: number;
}

/** A chunk's water before its own heights are consulted: the ocean and the
 *  pours, per water map texel. */
export interface ResolvedWater {
  size: number;
  step: number;
  /** 0..255. */
  coverage: Uint8Array;
  /** World height of the surface. */
  levels: Float64Array;
  /** RGBA8 palette weights, written where coverage > 0. */
  typeWeights: Uint8Array;
  bodyIds: Uint32Array;
  covered: boolean;
}

/**
 * The water of a chunk at sample-space `offset`: the ocean and `pours`. Needs
 * no heights of its own, so it resolves for chunks that are not loaded.
 */
export function resolveWater(
  chunkSize: number,
  seed: number,
  offset: Vector2,
  climate: ClimateConfig,
  seaLevel: number,
  pours: readonly PouredLake[] | null = null
): ResolvedWater {
  const step = WATER_MAP_STEP;
  const size = paintMaskSize(chunkSize, step);
  const built = terrainGenerator(seed, climate, seaLevel).water(
    chunkSize,
    step,
    offset.x,
    offset.y,
    chunkWaterData(pours)
  );
  const resolved: ResolvedWater = {
    size,
    step,
    coverage: built.takeCoverage(),
    levels: built.takeLevels(),
    typeWeights: built.takeTypeWeights(),
    bodyIds: built.takeBodyIds(),
    covered: built.covered,
  };
  built.free();
  return resolved;
}

/**
 * Whether the water at texel `t` shows over the chunk's LOD-0 `heights`: its
 * footprint dips below the level plus the swash, as in buildWaterMap. Coverage
 * alone only says where water may stand. The ocean covers land inland of the
 * coast that stands above it. True when the heights do not fit the chunk.
 */
export function waterShowsAt(
  water: ResolvedWater,
  heights: Float32Array,
  t: number
): boolean {
  const { size, step } = water;
  const chunkSize = (size - 1) * step + 1;
  if (heights.length !== chunkSize * chunkSize) return true;
  const mx = t % size;
  const my = (t - mx) / size;
  const reach = step >> 1;
  const top = water.levels[t] + SWASH_REACH;
  const x0 = Math.max(0, mx * step - reach);
  const x1 = Math.min(chunkSize - 1, mx * step + reach);
  const y0 = Math.max(0, my * step - reach);
  const y1 = Math.min(chunkSize - 1, my * step + reach);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (heights[x + y * chunkSize] < top) return true;
  return false;
}

/**
 * The water map for a chunk with LOD-0 `heights`, or null when the ground
 * everywhere stands WET_BAND_REACH or more above the covered levels. `offset`
 * is the chunk's sample-space offset, as for the height and splat generators.
 * `pours` are the pours covering the chunk or its neighbours. `neighbours`
 * stand in
 * for the water and ground past the chunk's edges in the shore distance.
 */
export function buildWaterMap(
  chunkSize: number,
  seed: number,
  offset: Vector2,
  climate: ClimateConfig,
  seaLevel: number,
  heights: Float32Array,
  neighbours: NeighbourWet | null = null,
  pours: readonly PouredLake[] | null = null
): WaterMap | null {
  const step = WATER_MAP_STEP;
  const size = paintMaskSize(chunkSize, step);
  const built = terrainGenerator(seed, climate, seaLevel).waterMap(
    chunkSize,
    step,
    offset.x,
    offset.y,
    heights,
    chunkWaterData(pours),
    neighbours?.wet ?? new Uint8Array(0),
    neighbours?.present ?? 0
  );
  if (!built) return null;

  const typeWeights = built.takeTypeWeights();
  const bodyIds = built.takeBodyIds();
  const bodyTexels = built.bodyTexels();
  const bodyLevels = built.bodyLevels();
  const bodies: WaterBody[] = [];
  const waters = pours ? [...pouredWaters(pours)] : [];
  for (let i = 0; i < bodyTexels.length; i++) {
    const t = bodyTexels[i];
    const id = bodyIds[t];
    const lake = waters.find((l) => l.bodyId === id);
    if (id === OCEAN_BODY_ID) bodies.push(oceanBody(climate, seaLevel));
    else if (lake) bodies.push(pouredBody(lake, climate));
    else
      bodies.push({
        id,
        level: bodyLevels[i],
        spillHeight: bodyLevels[i],
        typeWeights: Array.from(
          typeWeights.subarray(t * 4, t * 4 + 4),
          (w) => w / 255
        ),
      });
  }

  const water: WaterMap = {
    size,
    step,
    baseLevel: built.baseLevel,
    maxLevel: built.maxLevel,
    shows: built.shows,
    level: built.takeLevel(),
    heights: built.takeHeights(),
    coverage: built.takeCoverage(),
    typeWeights,
    bodyIds,
    flow: new Int8Array(size * size * 2),
    shore: built.takeShore(),
    wet: built.takeWet(),
    tintWeights: built.takeTintWeights(),
    surf: built.takeSurf(),
    coverWeights: built.takeCoverWeights(),
    bodies,
  };
  built.free();
  return water;
}

/** The buffers a worker transfers rather than copies. */
export function waterMapTransferables(water: WaterMap | null): ArrayBuffer[] {
  if (!water) return [];
  return [
    water.level.buffer,
    water.heights.buffer,
    water.coverage.buffer,
    water.typeWeights.buffer,
    water.bodyIds.buffer,
    water.flow.buffer,
    water.shore.buffer,
    water.wet.buffer,
    water.tintWeights.buffer,
    water.surf.buffer,
    water.coverWeights.buffer,
  ] as ArrayBuffer[];
}

/**
 * Interleaves `water` into one rgba16float texel per map texel: (level,
 * terrain height, coverage, shore distance). Writes into `out` when it is the
 * right size.
 */
export function packWaterSurface(
  water: WaterMap,
  out?: Uint16Array
): Uint16Array {
  const texels = water.size * water.size;
  const packed =
    out && out.length === texels * 4 ? out : new Uint16Array(texels * 4);
  for (let t = 0; t < texels; t++) {
    packed[t * 4] = water.level[t];
    packed[t * 4 + 1] = water.heights[t];
    packed[t * 4 + 2] = toFloat16(water.coverage[t] / 255);
    packed[t * 4 + 3] = toFloat16(water.shore[t]);
  }
  return packed;
}
