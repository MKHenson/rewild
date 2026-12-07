import { Box3, Dispatcher, Vector2, Vector3 } from 'rewild-common';
import { LODInfo, TerrainRenderer } from './TerrainRenderer';
import { Renderer } from '../..';
import { Transform } from '../../core/Transform';
import { Intersection } from '../../core/Raycaster';
import { IComponent, IRaycaster } from '../../../types/interfaces';
import { ChunkSnapshotProvider } from './ChunkSnapshot';
import {
  PaintMask,
  PaintMaskProvider,
  createPaintMask,
  paintMaskSize,
} from './PaintMask';
import { LODMesh } from './LODMesh';
import { apronRingLength, assembleApron } from './ApronRing';
import { DataTexture } from '../../textures/DataTexture';
import { ChunkScatter } from './ChunkScatter';
import { ScatterInstances } from './Scatter';
import {
  getScatterGenerationDistance,
  scatterMaskChannels,
} from './ScatterLayers';
import { ScatterKillSet, ScatterKillSetProvider } from './ScatterKillSet';
import { TextureProperties } from '../../textures/Texture';
import type { WaterMap } from './WaterMap';
import { WATER_MAP_STEP } from './WaterMap';
import {
  WaterEdit,
  WaterEditProvider,
  createWaterEdit,
  isWaterEditValid,
} from './WaterEdit';
import type { PouredLake } from './WaterPours';
import { ChunkWater, WaterMapTextures } from '../water/ChunkWater';
import type { TerrainUniforms } from '../../materials/uniforms/TerrainUniforms';
import type { TerrainPass } from '../../materials/TerrainPass';
import { resolveClimatePreset } from './Biomes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';

const temp: Vector3 = new Vector3();
// Kept apart from `temp`, which the constructor and the LOD walk also use.
const _groundPoint: Vector3 = new Vector3();

/** Milliseconds a chunk takes to fade in over the horizon ring once drawn. */
const CHUNK_FADE_MS = 600;

export type TerrainChunkEvent = {
  type: 'mesh-loaded';
  mesh: LODMesh;
  chunk: TerrainChunk;
};
export class TerrainChunk implements IComponent {
  coord: Vector2;
  // World-space position of the chunk centre (= coord * worldChunkSize). Drives
  // the mesh transform, bounds and the physics collider translation.
  position: Vector2;
  // Sample-space noise offset (= coord * (chunkSize - 1)), passed to the worker
  // for height/splat generation. Deliberately NOT scaled by the world scale:
  // keeping generation in sample space is what makes chunks byte-identical and
  // seam-free at any TERRAIN_METERS_PER_SAMPLE (see MeshGenerator).
  noiseOffset: Vector2;
  _visible: boolean = false;
  /** The TerrainRenderer visibility update that last found it in range. */
  visibilityPass = -1;
  /** How far it has faded in over the horizon ring, 0 to 1, in 1/255 steps
   *  so the ring's 8-bit chunk mask leaves exactly the pixels it drops. */
  fade = 0;
  private drawnSince = 0;
  private lastDrawnFrame = -2;
  bounds: Box3;
  transform: Transform;
  detailLevels: LODInfo[];
  lodMesh: LODMesh[];
  chunkSize: i32;
  dispatcher: Dispatcher<TerrainChunkEvent>;
  id: string;
  seed: number;
  climatePreset: string;
  seaLevel: number;
  // The chunk's current LOD-0 heightfield — the in-memory truth all LOD meshes
  // are built from, including any edits. Populated from the first worker
  // response (or a snapshot read) and kept for the chunk's lifetime; it is the
  // capture source for snapshot writes (#174) and sculpting (#175).
  heights: Float32Array | null = null;
  // Bumped on every heights change (setHeights or an in-place edit via
  // bumpHeightsVersion). LOD meshes compare against it to know they are stale
  // and to coalesce rebuilds while edits keep arriving.
  heightsVersion = 0;
  // True once the chunk's heights diverge from the deterministic generator —
  // an in-memory edit or a loaded snapshot. It gates the seamless-normal apron:
  // the worker's apron ring is the *noise* baseline, correct only for
  // unedited chunks, so an edited chunk must fall back to one-sided edge normals
  // rather than shade against a ring that no longer matches its surface (which
  // showed as dark seams along sculpted chunk borders). Generated and
  // cached-generated chunks stay false and keep the seamless two-sided apron.
  heightsAreEdited = false;
  // The generator's apron ring from the chunk's first generated build (see
  // ApronRing). With `heights` it rebuilds the exact field the generator would,
  // so later LOD builds skip generation. Only valid while the heights are
  // unedited: cachedApron ignores it after an edit.
  private generatedRing: Float32Array | null = null;
  disposed = false;
  // Built from the first worker response that carried instances. Scatter is
  // chunk state like the splat map — the same instances serve every LOD.
  scatter: ChunkScatter | null = null;
  // heightsVersion the resident scatter was placed against, and whether a
  // request for it is already out. Together they stop every LOD of a new chunk
  // paying for the same placement.
  scatterVersion = -1;
  // scatterInputVersion the resident scatter was placed against, so a density
  // stroke or a pluck makes the instances stale exactly as a sculpt does.
  private scatterInputBuilt = -1;
  private scatterRequested = false;
  // Set while a brush stroke runs: the instances stay as they are and are
  // placed once when the stroke ends, not on every build.
  scatterHeld = false;
  // Latches once the chunk comes within range of any layer. Separate from the
  // distance itself because a chunk meshes at the LOD threshold it crosses —
  // 200m for LOD 0 — which is further out than anything scatters, so a build
  // gated on the scatter range alone would never carry one.
  private scatterWanted = false;
  // Horizontal distance from the viewer to this chunk's footprint, from the
  // last visibility update. Horizontal because `bounds` is flat at y = 0, so a
  // 3D distance would fold the camera's height in and stop a chunk underneath a
  // high camera ever generating scatter.
  private viewerGroundDistance = Infinity;
  // Last known camera position, height included, so scatter arriving from the
  // worker is culled on arrival rather than drawing everywhere until the
  // player next moves. The scatter cull measures against each layer's real
  // bounds, and the shader that picks a tier per instance measures from the
  // camera too, so the two must agree.
  private viewerPosition = new Vector3();
  // The chunk's splat map — per-texel weights over the climate's material
  // palette, derived from the climate model and `heights`. This is chunk state,
  // not per-LOD state: the worker builds it at full resolution and never varies
  // it by lod, so every LOD of a chunk wants the same texels. Owned here (all
  // LODs merely bind it) and destroyed with the chunk.
  //
  // Two textures because the palette holds eight materials and an RGBA8 texel
  // holds four weights: `splatTexture` carries palette channels 0-3 and
  // `splatTextureExt` channels 4-7. They are always written and destroyed
  // together — the pair is one logical map, split only by texel format.
  //
  // Deliberately NOT registered with the textureManager — its name-keyed map
  // would have every chunk clobber the same entry while the GPU textures leak.
  splatTexture: DataTexture | null = null;
  splatTextureExt: DataTexture | null = null;
  // The full two-plane splat buffer backing the textures above. Retained (not
  // just handed to the textures) so a paint stroke can rewrite the disc under
  // the brush in place and upload only that window — regenerating all 241²
  // texels per stamp is what would make painting stutter.
  splatData: Uint8Array | null = null;
  // Where the chunk's water is. Null when the chunk is dry and no water lies
  // close enough below it to wet it. Chunk-wide like the splat, and rebuilt
  // with it after every edit.
  water: WaterMap | null = null;
  private waterVersion = -1;
  // The chunk's authored water, or null when it has none. Read once on first
  // use like the masks, and edited in place by the water tools.
  waterEdit: WaterEdit | null = null;
  // The poured lakes covering the chunk or its neighbours. Null until the
  // first build asks for them.
  pours: PouredLake[] | null = null;
  // Bumped when `waterEdit` changes, so the water map and the instances
  // rebuild from it.
  waterEditVersion = 0;
  // Bumped when a neighbour's wet texels change, so the water map rebuilds
  // its shore distance from them.
  shoreInputVersion = 0;
  // The waterInputVersion the resident water map was built from.
  private waterInputBuilt = 0;
  // 1 where water stands per water map texel, from the resident water map;
  // all 0 when it is dry. Null before the first water build. Neighbours read
  // it for their shore distance.
  wetMask: Uint8Array | null = null;
  private waterEditLookup: Promise<WaterEdit | null> | null = null;
  private waterEditResolved = false;
  // `water` on the GPU, for the water and the terrain's wet band.
  private waterTextures: WaterMapTextures | null = null;
  // Draws `water`. Null while no water shows.
  private chunkWater: ChunkWater | null = null;
  // Terrain LOD the chunk last chose, which the water grid follows.
  private targetLod: number;
  // The heightsVersion plus the waterInputVersion the splat's contents were
  // built from, and that waterInputVersion.
  private splatVersion = -1;
  private splatInputBuilt = 0;
  // The chunk's painted biome mask, or null when nothing has been painted here.
  // Feeds splat generation only — paint says what the ground is made of, sculpt
  // says what shape it is (see generateSplatMap).
  biomeMask: PaintMask | null = null;
  // Bumped on every mask edit. Unlike heightsVersion this does NOT make the
  // meshes stale — painting changes no geometry — so it drives splat
  // regeneration alone, and lets an in-flight worker build notice that its
  // splat is already out of date by the time it lands.
  maskVersion = 0;
  // The chunk's painted scatter density mask, or null when nothing has been
  // painted here. Feeds placement only — density says how much grows, sculpt
  // says what shape the ground is (see scatterChunk).
  scatterMask: PaintMask | null = null;
  // The instances plucked here, or null when nothing has been. Sparse and
  // usually absent; see ScatterKillSet.
  scatterKills: ScatterKillSet | null = null;
  // Bumped whenever an input to placement changes — a density stroke or a
  // pluck. Unlike maskVersion this makes the *instances* stale, not the splat.
  scatterInputVersion = 0;
  // Cached snapshot lookup — one OPFS read per chunk, shared by all LODs.
  private snapshotLookup: Promise<Float32Array | null> | null = null;
  // Cached mask lookup, same one-read-per-chunk contract as the snapshot.
  private maskLookup: Promise<PaintMask | null> | null = null;
  // True once the saved-mask lookup has settled (found one, found none, or
  // failed). Gates creating a blank mask for editing — see editableBiomeMask.
  private maskResolved = false;
  // The scatter density mask's lookup and resolved flag, same contract again.
  private scatterMaskLookup: Promise<PaintMask | null> | null = null;
  private scatterMaskResolved = false;
  // The kill set's lookup and resolved flag, same contract again.
  private scatterKillsLookup: Promise<ScatterKillSet | null> | null = null;
  private scatterKillsResolved = false;

  constructor(
    coord: Vector2,
    size: i32,
    chunkSize: i32,
    detailLevels: LODInfo[],
    seed: number,
    climatePreset: string,
    seaLevel: number
  ) {
    this.id = `${coord.x},${coord.y}`;
    this.coord = new Vector2(coord.x, coord.y);
    // Sample-space offset before `coord` is mutated below into world position.
    this.noiseOffset = new Vector2(
      this.coord.x * (chunkSize - 1),
      this.coord.y * (chunkSize - 1)
    );
    this.position = coord.multiplyScalar(size);
    this.chunkSize = chunkSize;
    this.detailLevels = detailLevels;
    this.targetLod = detailLevels[detailLevels.length - 1].lod;
    this.seed = seed;
    this.climatePreset = climatePreset;
    this.seaLevel = seaLevel;
    this.dispatcher = new Dispatcher<TerrainChunkEvent>();

    this.lodMesh = new Array<LODMesh>(detailLevels.length);

    this.transform = new Transform();
    this.transform.component = this;
    this.transform.position.set(this.position.x, 0, this.position.y);
    // A chunk never moves, so its matrices are composed once rather than
    // every frame.
    this.transform.matrixAutoUpdate = false;
    this.transform.updateMatrix();

    for (let i = 0; i < detailLevels.length; i++) {
      this.lodMesh[i] = new LODMesh(
        detailLevels[i].lod,
        this,
        this.noiseOffset,
        chunkSize,
        seed,
        climatePreset
      );
    }

    this.bounds = new Box3();
    this.bounds.setFromCenterAndSize(
      this.transform.position,
      temp.set(size, 0, size)
    );
  }

  // Resolves the heights this chunk's meshes should be built from: in-memory
  // heights when the chunk has them, else its saved snapshot, else null — the
  // caller then falls back to generation. The snapshot lookup runs once and is
  // shared by all LODs.
  resolveHeights(
    provider: ChunkSnapshotProvider | null
  ): Promise<Float32Array | null> {
    if (this.heights) return Promise.resolve(this.heights);
    if (!provider) return Promise.resolve(null);
    if (!this.snapshotLookup) {
      const expected = this.chunkSize * this.chunkSize;
      this.snapshotLookup = provider(this.coord.x, this.coord.y).then(
        (heights) => {
          if (heights && heights.length !== expected) {
            console.warn(
              `Chunk ${this.id} snapshot has ${heights.length} samples; expected ${expected} — regenerating instead.`
            );
            return null;
          }
          // A snapshot is a saved edit — its edges won't match the noise apron.
          if (heights) this.heightsAreEdited = true;
          return heights;
        },
        (err) => {
          console.warn(`Chunk ${this.id} snapshot read failed:`, err);
          return null;
        }
      );
    }
    return this.snapshotLookup;
  }

  // Fills in the chunk's heightfield for the first time, from a worker
  // generation or a snapshot read. Deliberately does NOT bump heightsVersion:
  // this is the baseline every LOD is already building against, not an edit.
  // (Bumping it made a sibling LOD whose request was still in flight consider
  // itself stale and re-mesh — which used to tear down the chunk's collider.)
  // No-op once heights exist: the first writer wins, and all writers agree
  // (generation is deterministic, and the snapshot lookup is shared).
  populateHeights(heights: Float32Array) {
    if (this.heights) return;
    this.validateHeights(heights);
    this.heights = heights;
  }

  // Keeps the generator's apron ring from a build that generated the heights.
  // First writer wins, on the same terms as populateHeights.
  populateRing(ring: Float32Array) {
    if (this.generatedRing) return;
    if (ring.length !== apronRingLength(this.chunkSize))
      throw new Error(
        `Chunk ${this.id} ring must have ${apronRingLength(
          this.chunkSize
        )} samples, got ${ring.length}.`
      );
    this.generatedRing = ring;
  }

  // The aproned field the generator would produce for this chunk, rebuilt from
  // its heights and cached ring, or null when the build must generate. Null for
  // an edited chunk: its ring is the noise baseline, which no longer matches
  // the surface (see heightsAreEdited).
  cachedApron(): Float32Array | null {
    if (this.heightsAreEdited || !this.heights || !this.generatedRing)
      return null;
    return assembleApron(this.heights, this.generatedRing, this.chunkSize);
  }

  // Replaces the chunk's in-memory heightfield (an edit) and marks meshes
  // stale. Meshes are not touched — call TerrainRenderer.remeshChunk() /
  // refreshMeshes() to rebuild them from it.
  setHeights(heights: Float32Array) {
    this.validateHeights(heights);
    this.heights = heights;
    this.heightsVersion++;
    this.heightsAreEdited = true;
  }

  private validateHeights(heights: Float32Array) {
    const expected = this.chunkSize * this.chunkSize;
    if (heights.length !== expected)
      throw new Error(
        `Chunk ${this.id} heights must have ${expected} samples, got ${heights.length}.`
      );
  }

  // Marks the heights stale after they were mutated in place (sculpting edits
  // the chunk's array directly to avoid per-stamp copies).
  bumpHeightsVersion() {
    this.heightsVersion++;
    this.heightsAreEdited = true;
  }

  /**
   * Resolves this chunk's saved biome mask, or null when it has never been
   * painted. Same one-lookup-per-chunk contract as resolveHeights: the read
   * runs once and every caller shares it. A mask written against a different
   * resolution or a different biome count (the climate changed under it) is
   * discarded rather than misapplied — the chunk then renders as pure climate,
   * which is the same thing an unpainted chunk does.
   */
  resolveBiomeMask(
    provider: PaintMaskProvider | null,
    biomeCount: number
  ): Promise<PaintMask | null> {
    if (this.biomeMask) return Promise.resolve(this.biomeMask);
    if (!provider) {
      this.maskResolved = true;
      return Promise.resolve(null);
    }
    if (!this.maskLookup) {
      this.maskLookup = provider(this.coord.x, this.coord.y).then(
        (mask) => {
          this.maskResolved = true;
          if (!mask) return null;
          const expectedSize = paintMaskSize(this.chunkSize, mask.step);
          if (mask.size !== expectedSize || mask.channels !== biomeCount) {
            console.warn(
              `Chunk ${this.id} biome mask is ${mask.size}² × ${mask.channels}; expected ${expectedSize}² × ${biomeCount} — ignoring it.`
            );
            return null;
          }
          this.biomeMask = mask;
          return mask;
        },
        (err) => {
          this.maskResolved = true;
          console.warn(`Chunk ${this.id} biome mask read failed:`, err);
          return null;
        }
      );
    }
    return this.maskLookup;
  }

  /**
   * The mask a brush should edit, creating an empty one when this chunk has
   * never been painted. Returns null while the saved-mask lookup is still in
   * flight — creating one then would clobber saved paint the moment the read
   * landed, so the brush skips the chunk for that stamp instead (the same
   * "skip until resolved" rule sculpting uses for heights).
   *
   * Does NOT bump maskVersion: a blank mask changes nothing about how the
   * chunk renders, and the stamp that follows bumps it.
   */
  editableBiomeMask(biomeCount: number, step: number): PaintMask | null {
    if (this.biomeMask) return this.biomeMask;
    if (!this.maskResolved) return null;
    this.biomeMask = createPaintMask(this.chunkSize, biomeCount, step);
    return this.biomeMask;
  }

  // Adopts a mask (a fresh one created for a stroke, or a loaded one) and marks
  // the splat stale. The mask lookup is short-circuited so a slow read can no
  // longer replace what the author has since painted.
  setBiomeMask(mask: PaintMask) {
    this.biomeMask = mask;
    this.maskLookup = Promise.resolve(mask);
    this.maskVersion++;
  }

  // Marks the splat stale after the mask was mutated in place (a paint stamp
  // edits the chunk's mask directly to avoid per-stamp copies).
  bumpMaskVersion() {
    this.maskVersion++;
  }

  /**
   * Resolves this chunk's saved scatter density mask, or null when it has never
   * been painted. Same one-lookup-per-chunk contract as resolveBiomeMask; a
   * mask written at a different resolution, or against a library with a
   * different number of layer slots, is discarded rather than misapplied — the
   * chunk then scatters from the biome rules alone.
   */
  resolveScatterMask(
    provider: PaintMaskProvider | null
  ): Promise<PaintMask | null> {
    if (this.scatterMask) return Promise.resolve(this.scatterMask);
    if (!provider) {
      this.scatterMaskResolved = true;
      return Promise.resolve(null);
    }
    if (!this.scatterMaskLookup) {
      const channels = scatterMaskChannels();
      this.scatterMaskLookup = provider(this.coord.x, this.coord.y).then(
        (mask) => {
          this.scatterMaskResolved = true;
          if (!mask) return null;
          const expectedSize = paintMaskSize(this.chunkSize, mask.step);
          if (mask.size !== expectedSize || mask.channels !== channels) {
            console.warn(
              `Chunk ${this.id} scatter mask is ${mask.size}² × ${mask.channels}; expected ${expectedSize}² × ${channels} — ignoring it.`
            );
            return null;
          }
          this.scatterMask = mask;
          return mask;
        },
        (err) => {
          this.scatterMaskResolved = true;
          console.warn(`Chunk ${this.id} scatter mask read failed:`, err);
          return null;
        }
      );
    }
    return this.scatterMaskLookup;
  }

  /** The density mask a brush should edit — same create-on-demand and
   *  skip-until-resolved rules as editableBiomeMask. */
  editableScatterMask(step: number): PaintMask | null {
    if (this.scatterMask) return this.scatterMask;
    if (!this.scatterMaskResolved) return null;
    this.scatterMask = createPaintMask(
      this.chunkSize,
      scatterMaskChannels(),
      step
    );
    return this.scatterMask;
  }

  setScatterMask(mask: PaintMask) {
    this.scatterMask = mask;
    this.scatterMaskLookup = Promise.resolve(mask);
    this.scatterInputVersion++;
  }

  // Marks the instances stale after a placement input was mutated in place —
  // the density mask, or the kill set.
  bumpScatterInputVersion() {
    this.scatterInputVersion++;
  }

  /**
   * Resolves this chunk's saved kill set, or null when nothing has been plucked
   * here. Same one-lookup-per-chunk contract as resolveScatterMask.
   */
  resolveScatterKills(
    provider: ScatterKillSetProvider | null
  ): Promise<ScatterKillSet | null> {
    if (this.scatterKills) return Promise.resolve(this.scatterKills);
    if (!provider) {
      this.scatterKillsResolved = true;
      return Promise.resolve(null);
    }
    if (!this.scatterKillsLookup) {
      this.scatterKillsLookup = provider(this.coord.x, this.coord.y).then(
        (kills) => {
          this.scatterKillsResolved = true;
          if (!kills) return null;
          this.scatterKills = kills;
          return kills;
        },
        (err) => {
          this.scatterKillsResolved = true;
          console.warn(`Chunk ${this.id} scatter kill set read failed:`, err);
          return null;
        }
      );
    }
    return this.scatterKillsLookup;
  }

  /**
   * The kill set a pluck should add to, creating an empty one the first time
   * something is removed here. Null while the saved lookup is still in flight —
   * creating one then would drop saved kills the moment the read landed, the
   * same rule editableScatterMask follows.
   */
  editableScatterKills(): ScatterKillSet | null {
    if (this.scatterKills) return this.scatterKills;
    if (!this.scatterKillsResolved) return null;
    this.scatterKills = new Set<number>();
    return this.scatterKills;
  }

  // Adopts a worker-built water map for the heights at `version` and the water
  // inputs at `inputVersion`. Both only rise, so their sum orders the builds;
  // older or equal ones are ignored, on the same terms as populateSplat.
  // Returns true when the wet texels of an edited chunk changed, so the
  // neighbours' shore distances, which read the seed in place of an edit
  // they have not seen, must rebuild.
  populateWater(
    renderer: Renderer,
    water: WaterMap | null,
    version: number,
    inputVersion: number
  ): boolean {
    if (version + inputVersion <= this.waterVersion) return false;
    this.waterVersion = version + inputVersion;
    this.waterInputBuilt = inputVersion;
    this.water = water;
    const wet = water
      ? water.wet
      : new Uint8Array(paintMaskSize(this.chunkSize, WATER_MAP_STEP) ** 2);
    const changed = !this.wetMask || !sameBytes(this.wetMask, wet);
    this.wetMask = wet;

    if (water) {
      this.waterTextures ??= new WaterMapTextures();
      this.waterTextures.upload(renderer.device, water);
    }

    if (!water?.shows) {
      this.chunkWater?.dispose();
      this.chunkWater = null;
    } else if (this.chunkWater) {
      this.chunkWater.update(water, this.waterTextures!);
    } else {
      this.chunkWater = new ChunkWater(
        renderer,
        this.transform,
        water,
        this.waterTextures!,
        resolveClimatePreset(this.climatePreset).water ?? [],
        (this.chunkSize - 1) * TERRAIN_METERS_PER_SAMPLE,
        this.targetLod
      );
    }

    for (const lod of this.lodMesh) {
      const pass = lod.mesh?.material as TerrainPass | undefined;
      if (pass) this.bindWater(pass.terrainUniforms);
    }

    if (!water) {
      this.waterTextures?.dispose();
      this.waterTextures = null;
    }
    return changed && (this.heightsAreEdited || this.waterEdit !== null);
  }

  /** Gives a terrain pass the chunk's water map, for its wet band. */
  bindWater(uniforms: TerrainUniforms) {
    const water = this.water;
    const textures = this.waterTextures;
    uniforms.water =
      water && textures?.surface && textures.types
        ? {
            surface: textures.surface,
            types: textures.types,
            texels: water.size,
            baseLevel: water.baseLevel,
            originX: this.transform.position.x,
            originZ: this.transform.position.z,
            palette: resolveClimatePreset(this.climatePreset).water ?? [],
          }
        : null;
  }

  /**
   * Resolves this chunk's saved water edit, or null when its water has never
   * been edited. Same one-lookup-per-chunk contract as resolveScatterMask; an
   * edit that does not fit the chunk is discarded rather than misapplied.
   */
  resolveWaterEdit(
    provider: WaterEditProvider | null
  ): Promise<WaterEdit | null> {
    if (this.waterEdit) return Promise.resolve(this.waterEdit);
    if (!provider) {
      this.waterEditResolved = true;
      return Promise.resolve(null);
    }
    if (!this.waterEditLookup) {
      this.waterEditLookup = provider(this.coord.x, this.coord.y).then(
        (edit) => {
          this.waterEditResolved = true;
          if (!edit) return null;
          if (!isWaterEditValid(edit, this.chunkSize)) {
            console.warn(
              `Chunk ${this.id} water edit does not fit the chunk — ignoring it.`
            );
            return null;
          }
          this.waterEdit = edit;
          return edit;
        },
        (err) => {
          this.waterEditResolved = true;
          console.warn(`Chunk ${this.id} water edit read failed:`, err);
          return null;
        }
      );
    }
    return this.waterEditLookup;
  }

  /** Whether the saved water edit has been read, so `waterEdit` is final. */
  get waterEditIsResolved(): boolean {
    return this.waterEditResolved;
  }

  /** The water edit a tool should change: created blank on first use, and
   *  null until the saved one has been read. */
  editableWaterEdit(): WaterEdit | null {
    if (this.waterEdit) return this.waterEdit;
    if (!this.waterEditResolved) return null;
    this.waterEdit = createWaterEdit(this.chunkSize);
    return this.waterEdit;
  }

  /** Replaces the water edit, e.g. to restore a captured one. */
  setWaterEdit(edit: WaterEdit | null) {
    this.waterEdit = edit;
    this.waterEditLookup = Promise.resolve(edit);
    this.waterEditResolved = true;
    this.bumpWaterEditVersion();
  }

  // Marks the water map and the instances stale after the water edit changed.
  bumpWaterEditVersion() {
    this.waterEditVersion++;
    this.scatterInputVersion++;
  }

  // Marks the water map and the instances stale after a neighbour's wet
  // texels changed, since both read the shore distance.
  bumpShoreInputVersion() {
    this.shoreInputVersion++;
    this.scatterInputVersion++;
  }

  // Everything besides the heights the water map is built from. Only rises.
  get waterInputVersion(): number {
    return this.waterEditVersion + this.shoreInputVersion;
  }

  // The resident water map predates the latest water edit or neighbour change.
  waterIsStale(): boolean {
    return this.waterInputBuilt !== this.waterInputVersion;
  }

  // The resident water map was built from the heights at `version` and the
  // water inputs at `inputVersion`, so a build can leave the water out. Both
  // versions only rise, so a sum at least as high means both match.
  waterIsCurrent(version: number, inputVersion: number): boolean {
    return (
      this.waterVersion >= version + inputVersion &&
      this.waterInputBuilt === inputVersion
    );
  }

  // The resident splat map was built from the heights at `version` and the
  // water inputs at `inputVersion`, so a build can leave the splat out. Paint
  // patches the resident splat in place (see TerrainRenderer.refreshChunkSplat),
  // so it never makes the splat stale here.
  hasSplatFor(version: number, inputVersion: number): boolean {
    return (
      this.splatData !== null &&
      this.splatVersion >= version + inputVersion &&
      this.splatInputBuilt === inputVersion
    );
  }

  // Adopts a worker-built splat map for the heights at `version` and the water
  // inputs at `inputVersion`, ordered by their sum as populateWater is. Creates
  // the GPU texture on first call, then re-uploads in place for later edits:
  // the GPUTexture object stays stable across a sculpt stroke, so LOD bind
  // groups built against it stay valid and no per-stamp texture is allocated.
  //
  // Data older than what the texture already holds is ignored, so a slow LOD
  // build that started before an edit cannot overwrite it with pre-edit texels.
  // Equal versions are also ignored: sibling LODs of a chunk produce identical
  // texels, so the first one there wins and the rest are redundant uploads.
  populateSplat(
    renderer: Renderer,
    data: Uint8Array,
    version: number,
    inputVersion: number
  ) {
    if (this.splatTexture && version + inputVersion <= this.splatVersion)
      return;
    this.splatVersion = version + inputVersion;
    this.splatInputBuilt = inputVersion;
    // Retained whole so a paint stroke can rewrite a window of it in place.
    this.splatData = data;

    // `data` holds the two RGBA8 planes back to back (see generateSplatMap).
    // Subarrays view them in place rather than copying: a typed array carries
    // its byteOffset, so writeTexture and DataTexture both upload from the
    // right half of the same buffer.
    const planeStride = this.chunkSize * this.chunkSize * 4;
    const plane0 = data.subarray(0, planeStride);
    const plane1 = data.subarray(planeStride, planeStride * 2);

    if (!this.splatTexture) {
      // No mipmaps: the splat is sampled with the mesh UV, so a chunk covers
      // it at roughly one texel per world unit at every LOD.
      this.splatTexture = new DataTexture(
        new TextureProperties(`terrain_splat_${this.id}`, false),
        plane0,
        this.chunkSize,
        this.chunkSize
      );
      this.splatTextureExt = new DataTexture(
        new TextureProperties(`terrain_splat_ext_${this.id}`, false),
        plane1,
        this.chunkSize,
        this.chunkSize
      );
      // load() is declared async but assigns gpuTexture synchronously, so the
      // textures are bindable as soon as this returns (as callers rely on).
      this.splatTexture.load(renderer);
      this.splatTextureExt.load(renderer);
      return;
    }

    this.splatTexture.data = plane0;
    this.splatTextureExt!.data = plane1;
    renderer.device.queue.writeTexture(
      { texture: this.splatTexture.gpuTexture },
      plane0 as BufferSource,
      { bytesPerRow: this.chunkSize * 4 },
      { width: this.chunkSize, height: this.chunkSize }
    );
    renderer.device.queue.writeTexture(
      { texture: this.splatTextureExt!.gpuTexture },
      plane1 as BufferSource,
      { bytesPerRow: this.chunkSize * 4 },
      { width: this.chunkSize, height: this.chunkSize }
    );
  }

  /**
   * Re-uploads a rectangle of the already-resident splat map, both planes, from
   * `splatData` — which the caller has just rewritten in place.
   *
   * This is the live paint path. A brush stamp dirties only the disc under it,
   * so uploading the whole 241² map (twice, one per plane) per stamp would move
   * ~460 KB a frame to show a change covering a few hundred texels. The rect is
   * given in texels and clamped here; `x1`/`y1` are inclusive.
   *
   * No version bookkeeping: the caller has already updated the buffer this
   * texture is a view of, so there is no staler-data race to lose.
   */
  uploadSplatRegion(
    renderer: Renderer,
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ) {
    const data = this.splatData;
    if (!data || !this.splatTexture || !this.splatTextureExt) return;

    const size = this.chunkSize;
    const cx0 = Math.max(0, Math.min(size - 1, Math.floor(x0)));
    const cy0 = Math.max(0, Math.min(size - 1, Math.floor(y0)));
    const cx1 = Math.max(0, Math.min(size - 1, Math.ceil(x1)));
    const cy1 = Math.max(0, Math.min(size - 1, Math.ceil(y1)));
    if (cx1 < cx0 || cy1 < cy0) return;

    const width = cx1 - cx0 + 1;
    const height = cy1 - cy0 + 1;
    const bytesPerRow = size * 4;
    const planeStride = size * size * 4;
    // Offset of the window's first texel within its plane. writeTexture reads
    // `height` rows of `width` texels, striding a full row each time, so the
    // source stays the untouched full-width buffer.
    const offset = (cy0 * size + cx0) * 4;

    renderer.device.queue.writeTexture(
      { texture: this.splatTexture.gpuTexture, origin: { x: cx0, y: cy0 } },
      data as BufferSource,
      { offset, bytesPerRow },
      { width, height }
    );
    renderer.device.queue.writeTexture(
      { texture: this.splatTextureExt.gpuTexture, origin: { x: cx0, y: cy0 } },
      data as BufferSource,
      { offset: planeStride + offset, bytesPerRow },
      { width, height }
    );
  }

  // Rebuilds every built LOD mesh from the current in-memory heights, in the
  // background — each mesh keeps rendering until its replacement swaps in.
  // True while this chunk still needs instances placed against `version`. The
  // flag is what keeps four concurrent LOD builds from each generating them.
  // Chunks stream to the terrain's view distance, many times further than
  // anything scatters, so instances are only generated once a chunk is close
  // enough for some layer to draw them.
  needsScatter(version: number): boolean {
    if (!this.scatterIsStale(version)) return false;
    this.scatterRequested = true;
    return true;
  }

  // The resident instances no longer match the heights or the density mask they
  // were placed against, and nothing is already on its way to fix that.
  // Read-only, so the frame loop can ask for a rebuild without latching the
  // request flag out from under the build that will service it.
  scatterIsStale(version: number): boolean {
    if (!this.scatterWanted || this.scatterRequested || this.scatterHeld)
      return false;
    return (
      this.scatterVersion !== version ||
      this.scatterInputBuilt !== this.scatterInputVersion
    );
  }

  // The build that asked for scatter bailed (the chunk was evicted, or its LOD
  // moved on). Without this the request would stay latched and the chunk would
  // never try again.
  cancelScatterRequest(): void {
    this.scatterRequested = false;
  }

  populateScatter(
    renderer: Renderer,
    terrainRenderer: TerrainRenderer,
    instances: ScatterInstances[],
    version: number,
    inputVersion: number
  ) {
    this.scatterRequested = false;
    if (this.disposed) return;

    this.scatter ??= new ChunkScatter(this.transform);
    this.scatter.build(
      renderer,
      terrainRenderer.scatterModels,
      instances,
      terrainRenderer.scatterLodBias,
      terrainRenderer.scatterDistanceScale
    );
    this.scatter.updateVisibility(
      this.viewerPosition,
      terrainRenderer.scatterLodBias,
      terrainRenderer.scatterDistanceScale
    );
    this.scatterVersion = version;
    this.scatterInputBuilt = inputVersion;
    terrainRenderer.dispatcher.dispatch({
      type: 'scatter-loaded',
      chunk: this,
      instances,
    });
  }

  refreshMeshes(renderer: Renderer) {
    for (const lod of this.lodMesh) {
      lod.refresh(renderer);
    }
  }

  raycast(raycaster: IRaycaster, intersects: Intersection[]) {
    for (const chunk of this.lodMesh) {
      if (chunk.mesh && chunk.mesh.visible) {
        // const mesh = chunk.mesh;
        // mesh.raycast(raycaster, intersects);
      }
    }
  }

  unloadGPU() {
    for (const lod of this.lodMesh) {
      lod.unloadGPU();
    }
  }

  dispose() {
    this.disposed = true;
    for (const lod of this.lodMesh) {
      lod.dispose();
    }
    this.splatTexture?.gpuTexture.destroy();
    this.splatTextureExt?.gpuTexture.destroy();
    this.splatTexture = null;
    this.splatTextureExt = null;
    this.splatData = null;
    this.splatVersion = -1;
    this.splatInputBuilt = 0;
    this.generatedRing = null;
    this.chunkWater?.dispose();
    this.chunkWater = null;
    this.waterTextures?.dispose();
    this.waterTextures = null;
    this.water = null;
    this.wetMask = null;
    this.waterVersion = -1;
    this.scatter?.dispose();
    this.scatter = null;
    this.scatterVersion = -1;
    this.scatterInputBuilt = -1;
  }

  updateTerrainChunk(
    viewerPos: Vector3,
    eye: Vector3,
    terrainRenderer: TerrainRenderer,
    renderer: Renderer
  ) {
    const viewerDistFromNearestEdge = this.bounds.distanceToPoint(viewerPos);
    const isVisible = viewerDistFromNearestEdge <= terrainRenderer.maxViewDst;
    this.visible = isVisible;
    _groundPoint.set(viewerPos.x, 0, viewerPos.z);
    this.viewerGroundDistance = this.bounds.distanceToPoint(_groundPoint);
    this.viewerPosition.copy(eye);
    this.scatter?.updateVisibility(
      eye,
      terrainRenderer.scatterLodBias,
      terrainRenderer.scatterDistanceScale
    );

    // A chunk that meshed before it came into range has no build left to carry
    // scatter. Latching is what lets a chunk still generate instances after
    // crossing the LOD threshold that meshed it, which is much further out.
    if (this.viewerGroundDistance <= getScatterGenerationDistance())
      this.scatterWanted = true;

    for (const lod of this.lodMesh) {
      if (lod.mesh) {
        lod.mesh.visible = false;
      }
    }

    if (isVisible) {
      let lodIndex = 0;

      for (let i = 0; i < this.detailLevels.length - 1; i++) {
        const detailLevel = this.detailLevels[i];
        if (viewerDistFromNearestEdge > detailLevel.visibleDstThreshold) {
          lodIndex = i + 1;
        } else {
          break;
        }
      }

      const lodMesh = this.lodMesh[lodIndex];
      this.targetLod = this.detailLevels[lodIndex].lod;
      this.chunkWater?.setLod(renderer, this.targetLod);

      if (lodMesh.gpuState === 'none' || lodMesh.gpuState === 'unloaded') {
        lodMesh.requestMesh(renderer);
      } else if (
        this.scatterIsStale(this.heightsVersion) ||
        this.waterIsStale()
      ) {
        // A chunk whose mesh is already current has no build left to carry
        // instances or water — coming into range, or a density or water edit,
        // needs one asking for. refresh() no-ops while one is in flight, so
        // asking every frame until they land costs nothing and is self-healing.
        lodMesh.refresh(renderer);
      }

      if (lodMesh.gpuState === 'ready') {
        lodMesh.mesh.visible = true;
      } else {
        // Target LOD not ready — show nearest available LOD to prevent a pop.
        // Prefer coarser LODs (higher index, loaded first on approach); fall
        // back to finer LODs (lower index, retained from a prior close pass).
        let shown = false;
        for (let i = lodIndex + 1; i < this.lodMesh.length && !shown; i++) {
          if (this.lodMesh[i].gpuState === 'ready') {
            this.lodMesh[i].mesh.visible = true;
            shown = true;
          }
        }
        if (!shown) {
          for (let i = lodIndex - 1; i >= 0 && !shown; i--) {
            if (this.lodMesh[i].gpuState === 'ready') {
              this.lodMesh[i].mesh.visible = true;
              shown = true;
            }
          }
        }
      }
    }
  }

  set visible(visible: boolean) {
    if (visible) {
      this._visible = true;
      this.transform.visible = true;
    } else {
      this._visible = false;
      this.transform.visible = false;
    }
  }

  /**
   * Advances the fade for a frame it is drawn on: in over time since it was
   * first drawn, held to `limit`. Not drawn the frame before, it starts again
   * from nothing, and so does its scatter.
   */
  updateFade(frame: number, now: number, limit: number, device: GPUDevice) {
    if (this.lastDrawnFrame !== frame - 1) {
      this.drawnSince = now;
      this.scatter?.restartAppear();
    }
    this.lastDrawnFrame = frame;
    this.scatter?.limitAppear(limit);

    const t = Math.min(1, (now - this.drawnSince) / CHUNK_FADE_MS, limit);
    this.fade = Math.round(t * 255) / 255;
    // Every frame, as a LOD mesh built mid-fade starts at full.
    for (const lod of this.lodMesh) {
      const pass = lod.mesh?.material as TerrainPass | undefined;
      pass?.setFade(device, this.fade);
    }
    this.chunkWater?.setFade(device, this.fade);
  }

  /** Whether any of its LOD meshes is on screen this frame. */
  get drawn(): boolean {
    if (!this._visible) return false;
    const lods = this.lodMesh;
    for (let i = 0; i < lods.length; i++)
      if (lods[i].mesh?.visible) return true;
    return false;
  }

  get visible() {
    return this._visible;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
