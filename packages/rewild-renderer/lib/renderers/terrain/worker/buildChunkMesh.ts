import {
  generateTerrainMesh,
  TERRAIN_METERS_PER_SAMPLE,
} from '../MeshGenerator';
import { generateBiomeBlendedHeightMap } from '../Noise';
import { resolveClimatePreset } from '../Biomes';
import { generateSplatMap } from '../Splat';
import { PaintMask } from '../PaintMask';
import { ScatterKillSet } from '../ScatterKillSet';
import { ScatterInstances, scatterChunk } from '../Scatter';
import { NeighbourWet, WaterMap, buildWaterMap } from '../WaterMap';
import { PouredLake } from '../WaterPours';
import { StreamMap, buildStreamMap, carveStreams } from '../StreamMap';
import { Vector2 } from 'rewild-common';
import { extractApronRing } from '../ApronRing';

export interface BuildChunkMeshRequest {
  chunkSize: number;
  lod: number;
  position: { x: number; y: number };
  seed: number;
  climatePreset: string;
  seaLevel: number;
  // LOD-0 heights from a saved chunk snapshot. Present ⇒ these drive the mesh
  // geometry/splat instead of the generator; absent ⇒ generate from the recipe.
  heights?: Float32Array;
  // Pre-assembled (chunkSize+2)² apron: the chunk's heights in the centre and a
  // ring around them. For an edited chunk the ring is the real neighbour heights
  // (TerrainRenderer.buildApron). For an unedited chunk it is the generator's
  // own ring, cached from its first build (TerrainChunk.cachedApron), which
  // makes this path identical to generation. When present it drives geometry,
  // splat and seamless two-sided edge normals, and `heights` is omitted (the
  // apron carries them).
  apron?: Float32Array;
  // The heights diverge from the deterministic generator (an edit / snapshot).
  // With no `apron` to shade against, such a chunk cannot use the noise apron
  // ring for its edge normals — the ring no longer matches its surface — so it
  // shades edges one-sided instead. Only meaningful with `heights`/`apron`.
  edited?: boolean;
  // The chunk's painted biome mask, if it has one. Feeds splat generation only:
  // paint decides what the ground is made of, never its shape (see
  // generateSplatMap), so it is absent from every height path above.
  biomeMask?: PaintMask;
  // Generate scatter instances alongside the mesh
  scatter?: boolean;
  // The chunk's painted scatter density mask, if it has one. Placement only —
  // it decides how much grows where, never the shape of the ground.
  scatterMask?: PaintMask;
  // Instances the author has plucked here, skipped by placement.
  scatterKills?: ScatterKillSet;
  // The pours covering the chunk or its neighbours, which build its water map
  // and are read by placement's water conditions.
  pours?: PouredLake[];
  // The loaded neighbours' wet texels, read past the chunk's edges by the
  // water map's shore distance in place of the generated ones.
  neighbourWet?: NeighbourWet;
  // The chunk already holds a splat map / water map for these heights and
  // edits, so this build leaves them out. Both are chunk-wide, not per LOD.
  skipSplat?: boolean;
  skipWater?: boolean;
  // The chunk's mesh already matches these heights and the streams carved
  // into it, as after a neighbour's shore change, so the build leaves the
  // mesh out and returns empty arrays for it.
  skipMesh?: boolean;
  // The chunk's resident shore distance, for the splat and scatter when
  // skipWater leaves the water map out.
  shore?: Uint8Array;
  // The chunk's stream apron coverage and surface, for carving the mesh and
  // standing scatter on it when skipWater leaves the stream map out.
  streamCoverage?: Uint8Array;
  streamSurface?: Float32Array;
}

// Fresh per build: the worker transfers the result's buffers, which detaches
// them.
function emptyMesh() {
  return {
    vertices: new Float32Array(0),
    uvs: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
  };
}

// One-sample apron ring so edge-vertex normals get a two-sided gradient that
// matches the neighbour chunk — otherwise coarse distant chunks show a lighting
// seam at their borders. The ring holds the neighbour baseline heights; the
// chunk's own samples sit in the centre.
const APRON = 1;

// Copies the inner chunkSize² region out of an aproned (chunkSize+2·APRON)²
// field — the geometry/physics/splat heights, and what the main thread caches.
function extractInner(
  apron: Float32Array,
  apronSize: number,
  size: number
): Float32Array {
  const inner = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const src = (y + APRON) * apronSize + APRON;
    inner.set(apron.subarray(src, src + size), y * size);
  }
  return inner;
}

// Writes an edited chunkSize² heightfield into the centre of an aproned field,
// leaving the (noise) ring as the neighbour baseline for normals.
function overlayInner(
  apron: Float32Array,
  apronSize: number,
  inner: Float32Array,
  size: number
): void {
  for (let y = 0; y < size; y++) {
    apron.set(
      inner.subarray(y * size, y * size + size),
      (y + APRON) * apronSize + APRON
    );
  }
}

export interface BuildChunkMeshResult {
  // RGBA8 splat map: channel i is the weight of the climate palette's i-th
  // material. Chunk-wide and identical for every LOD. Absent with skipSplat.
  splat?: Uint8Array;
  vertices: Float32Array;
  uvs: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  // The full LOD-0 heightfield the mesh was built from (generated or provided).
  // Returned so the main thread can keep the chunk's current heights in memory
  // — the capture source for snapshot writes (#174) and sculpting (#175).
  heights: Float32Array;
  // Per-layer instance lists; empty unless the request asked for scatter.
  scatter: ScatterInstances[];
  // Chunk-wide like the splat. Null when no water shows in the chunk. Absent
  // with skipWater, which is not the same as null: null means dry.
  water?: WaterMap | null;
  // The streams across the chunk, built with the water map. Null where none
  // reaches it; absent with skipWater.
  stream?: StreamMap | null;
  // The generator's apron ring (see ApronRing), present only when this build
  // generated the heights. The chunk caches it for its later LOD builds.
  ring?: Float32Array;
}

// The stages of one build, in the order they run.
export type ChunkMeshStage =
  | 'heights'
  | 'water'
  | 'splat'
  | 'mesh'
  | 'scatter'
  | 'total';

// Milliseconds each stage took. A stage that did not run has no entry.
export type ChunkMeshTimings = Partial<Record<ChunkMeshStage, number>>;

// Shared by the terrain worker and tests. Everything downstream of the height
// array (colour bands, per-LOD downsampling, normals) is identical whether the
// heights were generated or loaded from a snapshot — the height source is the
// only branch.
//
// Pass `timings` to receive the cost of each stage, for benchmarks.
export function buildChunkMesh(
  request: BuildChunkMeshRequest,
  timings?: ChunkMeshTimings
): BuildChunkMeshResult {
  const { chunkSize, lod, position, seed, climatePreset, seaLevel } = request;

  const started = timings ? performance.now() : 0;
  let lapStarted = started;
  const lap = (stage: ChunkMeshStage) => {
    if (!timings) return;
    const now = performance.now();
    timings[stage] = now - lapStarted;
    lapStarted = now;
  };

  // Heights in absolute world meters. Which biome shapes each sample comes from
  // the temperature × moisture climate model of the world's climate preset —
  // presets are code-defined game content (Biomes.ts); worlds carry only the id.
  const climate = resolveClimatePreset(climatePreset);
  const worldOffset = new Vector2(position.x, position.y);

  // Heightfield + normal source. Two cases:
  //
  // Unedited (generated or cached-generated): generate with a 1-sample apron
  // ring (chunkSize+2 square). Generating at this size with the same offset
  // leaves the inner chunkSize² byte-identical to a bare generation, and the
  // ring — the neighbour baseline — gives edge vertices a two-sided gradient
  // that matches the neighbour: seamless.
  //
  // Edited (a sculpt or a loaded snapshot): the provided heights no longer match
  // the noise ring, so an apron would shade edges against the wrong neighbour
  // (dark seams). Skip generation entirely and shade one-sided (apronMargin 0)
  // from the provided heights — the same edge quality edited terrain had before
  // seamless normals, without the artifact. (A future upgrade could feed real
  // neighbour heights from the main thread for fully seamless edited borders.)
  const apronSize = chunkSize + 2 * APRON;
  let heights: Float32Array;
  let meshHeights: Float32Array;
  let meshApron: number;
  let ring: Float32Array | undefined;
  if (request.apron) {
    // Edited, seamless: the main thread supplied the neighbour apron. Its inner
    // region is the chunk's heights (geometry/splat/return); its ring gives edge
    // vertices a two-sided gradient matching the neighbour.
    heights = extractInner(request.apron, apronSize, chunkSize);
    meshHeights = request.apron;
    meshApron = APRON;
  } else if (request.edited && request.heights) {
    // Edited but no apron available (e.g. neighbours not loaded on a first
    // snapshot build): shade one-sided rather than against the mismatched noise
    // ring — a small edge crease instead of a dark seam.
    heights = request.heights;
    meshHeights = heights;
    meshApron = 0;
  } else {
    const apronHeights = generateBiomeBlendedHeightMap(
      apronSize,
      apronSize,
      seed,
      worldOffset,
      climate,
      seaLevel
    );
    if (request.heights) {
      // Cached-generated heights: identical to the apron's inner region, so the
      // overlay is a no-op that keeps the two paths byte-for-byte equal.
      heights = request.heights;
      overlayInner(apronHeights, apronSize, heights, chunkSize);
    } else {
      heights = extractInner(apronHeights, apronSize, chunkSize);
    }
    meshHeights = apronHeights;
    meshApron = APRON;
    ring = extractApronRing(apronHeights, chunkSize);
  }
  lap('heights');

  // Built from the same heights, so a sculpted chunk's shore follows the edit.
  let water: WaterMap | null | undefined;
  let stream: StreamMap | null | undefined;
  if (!request.skipWater) {
    stream = buildStreamMap(
      chunkSize,
      seed,
      worldOffset,
      climate,
      seaLevel,
      heights,
      request.pours ?? null
    );
    water = buildWaterMap(
      chunkSize,
      seed,
      worldOffset,
      climate,
      seaLevel,
      heights,
      request.neighbourWet ?? null,
      request.pours ?? null
    );
    lap('water');
  }
  const shore = water ? water.shore : request.shore ?? null;

  // The mesh sinks under streams for their channels; `heights` stays as is.
  const coverage =
    stream !== undefined ? stream?.apronCoverage : request.streamCoverage;
  const surface =
    stream !== undefined ? stream?.apronSurface : request.streamSurface;
  if (coverage && surface && !request.skipMesh) {
    meshHeights = carveStreams(
      meshHeights,
      chunkSize + 2 * meshApron,
      meshApron,
      chunkSize,
      coverage,
      surface
    );
  }

  // Per-biome material weights, derived from the same climate model that shaped
  // the heights plus each biome's slope/height layer rules, with any painted
  // biome mask displacing the climate's choice, and the sea biomes under the
  // water. Derived rather than stored, so it is correct for generated and
  // sculpted chunks alike.
  let splat: Uint8Array | undefined;
  if (!request.skipSplat) {
    splat = generateSplatMap(
      chunkSize,
      chunkSize,
      seed,
      worldOffset,
      climate,
      heights,
      {
        biomeMask: request.biomeMask ?? null,
        seaLevel,
        pours: request.pours ?? null,
        shore,
      }
    );
    lap('splat');
  }

  // Heights are already in meters (no vertical scaling); the mesh is stretched
  // horizontally by TERRAIN_METERS_PER_SAMPLE. The noise offset (position) is
  // left in sample space above, so the heightfield itself is unchanged and
  // chunks stay seam-free at any scale. meshHeights/meshApron carry the apron
  // (two-sided seamless normals) for unedited chunks, or the bare heights
  // (one-sided edges) for edited ones.
  const mesh = request.skipMesh
    ? emptyMesh()
    : generateTerrainMesh(
        meshHeights,
        chunkSize,
        lod,
        TERRAIN_METERS_PER_SAMPLE,
        meshApron
      );
  if (!request.skipMesh) lap('mesh');

  // Derived from the same heights and climate the splat was, so an instance
  // stands on the material its own rules selected for.
  const scatter = request.scatter
    ? scatterChunk(chunkSize, seed, worldOffset, climate, heights, {
        biomeMask: request.biomeMask ?? null,
        scatterMask: request.scatterMask ?? null,
        killSet: request.scatterKills ?? null,
        seaLevel,
        pours: request.pours ?? null,
        shore,
        stream:
          coverage && surface
            ? { apronCoverage: coverage, apronSurface: surface }
            : null,
      })
    : [];
  if (request.scatter) lap('scatter');

  if (timings) timings.total = performance.now() - started;

  return {
    splat,
    vertices: mesh.vertices,
    uvs: mesh.uvs,
    normals: mesh.normals,
    indices: mesh.indices,
    heights,
    scatter,
    water,
    stream,
    ring,
  };
}
