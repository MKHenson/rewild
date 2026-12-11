import { Vector2 } from 'rewild-common';
import { ClimateConfig } from './Biomes';
import { terrainGenerator } from './TerrainGenerator';
import { PouredLake, chunkWaterData } from './WaterPours';

// Where the streams around a chunk run, one texel per LOD-0 sample. Built in
// Rust (crates/terrain/src/stream.rs) beside the water map: water map texels
// are wider than most streams, so streams are never written into it.

export interface StreamMap {
  /** Texels per side: the chunk's LOD-0 samples. */
  size: number;
  /** 0..255: how much of the texel is stream, softened at the banks. */
  coverage: Uint8Array;
  /** World height of the nearest stream's surface. */
  surface: Float32Array;
  /** RG8 snorm direction downstream in world (x, z). */
  flow: Int8Array;
  /** 0..255: how wet the ground is beside the water. */
  wet: Uint8Array;
  /** Coverage over the chunk and a one-sample apron, `(size + 2)`², so the
   *  carve of an edge sample matches its neighbour's. */
  apronCoverage: Uint8Array;
  /** Surface over the chunk and its apron, as `apronCoverage`. */
  apronSurface: Float32Array;
}

/**
 * The stream map of a chunk with LOD-0 `heights` at sample-space `offset`,
 * from the streams of `pours`, or null where none reaches it.
 */
export function buildStreamMap(
  chunkSize: number,
  seed: number,
  offset: Vector2,
  climate: ClimateConfig,
  seaLevel: number,
  heights: Float32Array,
  pours: readonly PouredLake[] | null
): StreamMap | null {
  if (!pours?.some((lake) => lake.stream)) return null;
  const built = terrainGenerator(seed, climate, seaLevel).streamMap(
    chunkSize,
    offset.x,
    offset.y,
    heights,
    chunkWaterData(pours)
  );
  if (!built) return null;
  const map: StreamMap = {
    size: chunkSize,
    coverage: built.takeCoverage(),
    surface: built.takeSurface(),
    flow: built.takeFlow(),
    wet: built.takeWet(),
    apronCoverage: built.takeApronCoverage(),
    apronSurface: built.takeApronSurface(),
  };
  built.free();
  return map;
}

/** Metres the ground sinks under the middle of a stream, for its channel. */
export const STREAM_CARVE = 0.4;

/** Metres a stream's water lies below its map surface, the ground along its
 *  path. SURFACE_SINK in stream.wgsl. */
export const STREAM_SURFACE_SINK = 0.05;

/** Least metres the ground lies below a stream's water across its width. */
export const STREAM_BANK_CLEAR = 0.1;

/** Most metres the ground is cut to bring a bank below a stream's water.
 *  A bank standing higher meets the water as a shore. */
export const STREAM_CUT_MOST = 1;

// Coverage, 0..1, from which the ground is cut fully below the water, and up
// to which it is not cut. The drawn edge has 0.5, so the full cut reaches a
// little past it.
const CUT_FULL = 0.35;
const CUT_NONE = 0.05;

/**
 * Metres the ground at `height` sinks under stream `coverage`, 0..255, whose
 * surface is `surface`. The middle sinks STREAM_CARVE, eased so the channel's
 * sides round into the banks. Across the whole width the ground is also cut
 * to STREAM_BANK_CLEAR below the water, by at most STREAM_CUT_MOST, so a bank
 * on a slope does not stand through it, easing out past the edge.
 */
export function streamCarve(
  coverage: number,
  height: number,
  surface: number
): number {
  const c = coverage / 255;
  if (c <= 0) return 0;
  const dip = STREAM_CARVE * c * c * (3 - 2 * c);
  const bed = surface - STREAM_SURFACE_SINK - STREAM_BANK_CLEAR;
  const t = Math.min(Math.max((c - CUT_NONE) / (CUT_FULL - CUT_NONE), 0), 1);
  const cut =
    Math.min(Math.max(height - bed, 0), STREAM_CUT_MOST) * t * t * (3 - 2 * t);
  return Math.max(dip, cut);
}

/**
 * Metres the ground at `height` sinks at sample (`x`, `y`) of a `size`²
 * chunk, from its stream map's apron `coverage` and `surface`, `(size + 2)`².
 * As streamCarve, and a sample beside one cut fully sinks to that stream's
 * water, by at most STREAM_CUT_MOST: the mesh lies in triangles between
 * samples, so the ground rising from the cut sample to it stays below the
 * water's edge between them.
 */
export function streamCarveSample(
  size: number,
  coverage: Uint8Array,
  surface: Float32Array,
  height: number,
  x: number,
  y: number
): number {
  const side = size + 2;
  const i = x + 1 + (y + 1) * side;
  let carve = streamCarve(coverage[i], height, surface[i]);
  const full = CUT_FULL * 255;
  if (coverage[i] >= full) return carve;
  for (let dy = -side; dy <= side; dy += side)
    for (let dx = -1; dx <= 1; dx++) {
      const n = i + dx + dy;
      if (coverage[n] < full) continue;
      carve = Math.max(
        carve,
        Math.min(height - (surface[n] - STREAM_SURFACE_SINK), STREAM_CUT_MOST)
      );
    }
  return carve;
}

/**
 * A copy of `heights`, a `side`² field holding the chunk's `size`² samples
 * `inset` samples in from its edge, sunk under the streams of the chunk's
 * stream map (its apron `coverage` and `surface`). Only the mesh is carved:
 * the chunk's own heights stay as generated or edited.
 */
export function carveStreams(
  heights: Float32Array,
  side: number,
  inset: number,
  size: number,
  coverage: Uint8Array,
  surface: Float32Array
): Float32Array {
  const carved = heights.slice();
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const at = x + inset + (y + inset) * side;
      const carve = streamCarveSample(
        size,
        coverage,
        surface,
        heights[at],
        x,
        y
      );
      if (carve > 0) carved[at] -= carve;
    }
  return carved;
}

/**
 * Metres the ground sinks under `map` at texel (`fx`, `fy`), bilinear over
 * the samples, as the carved mesh lies between them. `heights` are the
 * chunk's `map.size`² samples.
 */
export function streamCarveAt(
  map: StreamMap,
  heights: Float32Array,
  fx: number,
  fy: number
): number {
  const size = map.size;
  const last = size - 1;
  const x = Math.min(last, Math.max(0, fx));
  const y = Math.min(last, Math.max(0, fy));
  const x0 = Math.min(Math.floor(x), Math.max(last - 1, 0));
  const y0 = Math.min(Math.floor(y), Math.max(last - 1, 0));
  const x1 = Math.min(x0 + 1, last);
  const y1 = Math.min(y0 + 1, last);
  const tx = x - x0;
  const ty = y - y0;
  const at = (sx: number, sy: number) =>
    streamCarveSample(
      size,
      map.apronCoverage,
      map.apronSurface,
      heights[sx + sy * size],
      sx,
      sy
    );
  const a = at(x0, y0);
  const b = at(x1, y0);
  const d = at(x0, y1);
  const e = at(x1, y1);
  const top = a + (b - a) * tx;
  const bottom = d + (e - d) * tx;
  return top + (bottom - top) * ty;
}

/** The buffers a worker transfers rather than copies. */
export function streamMapTransferables(map: StreamMap | null): ArrayBuffer[] {
  if (!map) return [];
  return [
    map.coverage.buffer,
    map.surface.buffer,
    map.flow.buffer,
    map.wet.buffer,
    map.apronCoverage.buffer,
    map.apronSurface.buffer,
  ] as ArrayBuffer[];
}

/** The stream at one point. */
export interface StreamSample {
  /** 0..1. */
  coverage: number;
  /** World height of the surface. */
  surface: number;
  /** Direction downstream, -1..1 per axis. */
  flowX: number;
  flowZ: number;
}

/**
 * Reads `map` at texel (`fx`, `fy`) into `out`, bilinear. The surface and
 * flow are weighted by the texels the stream covers. False, and `out` left
 * alone, where no stream covers the point.
 */
export function sampleStreamMap(
  map: StreamMap,
  fx: number,
  fy: number,
  out: StreamSample
): boolean {
  const size = map.size;
  const last = size - 1;
  const x = Math.min(last, Math.max(0, fx));
  const y = Math.min(last, Math.max(0, fy));
  const x0 = Math.min(Math.floor(x), Math.max(last - 1, 0));
  const y0 = Math.min(Math.floor(y), Math.max(last - 1, 0));
  const tx = x - x0;
  const ty = y - y0;
  let coverage = 0;
  let surface = 0;
  let flowX = 0;
  let flowZ = 0;
  let weight = 0;
  for (let k = 0; k < 4; k++) {
    const dx = k & 1;
    const dy = k >> 1;
    const t = Math.min(x0 + dx, last) + Math.min(y0 + dy, last) * size;
    const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
    const c = map.coverage[t];
    if (c === 0) continue;
    coverage += (c / 255) * w;
    surface += map.surface[t] * w;
    flowX += (map.flow[t * 2] / 127) * w;
    flowZ += (map.flow[t * 2 + 1] / 127) * w;
    weight += w;
  }
  if (weight <= 0) return false;
  out.coverage = coverage;
  out.surface = surface / weight;
  out.flowX = flowX / weight;
  out.flowZ = flowZ / weight;
  return true;
}
