import { Vector2 } from 'rewild-common';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { TerrainPass } from '../../materials/TerrainPass';
import { Mesh } from '../../core/Mesh';
import { Renderer } from '../..';
import { Geometry } from '../../geometry/Geometry';
import { resolveClimatePreset } from './Biomes';
import {
  TERRAIN_ALBEDO_ARRAY,
  TERRAIN_NORMAL_ARRAY,
  TERRAIN_ARM_ARRAY,
  TERRAIN_HEIGHT_ARRAY,
  getClimateLayerParams,
} from './TerrainTextureArrays';
import type { TerrainChunk } from './TerrainChunk';

export type LODMeshGPUState = 'none' | 'requested' | 'ready' | 'unloaded';

// Terrain BVH policy. Trees exist only for raycasting (picking, sculpting,
// the orbit ground clamp), which happens at close range — so only the two
// nearest LODs get one, and with editor-picking leaf density rather than the
// engine default of 8 tris/leaf. The default policy (every LOD, 8/leaf) put
// ~2.7M BVH nodes (~4 heap objects each) on an idle scene. Far LODs raycast
// brute-force; the bounding-sphere pre-check keeps that cheap for the couple
// of chunks a ray actually crosses.
const TERRAIN_BVH_MAX_LOD = 1;
const TERRAIN_BVH_LEAF_TRIANGLES = 32;

// One detail level of a terrain chunk: owns the worker request for its mesh
// and the resulting GPU resources. The heights it meshes come from the chunk
// (in-memory edits or a saved snapshot) or are generated in the worker.
//
// Edits (sculpting, snapshot writes) bump the chunk's heightsVersion; refresh()
// then rebuilds this LOD *in the background* and swaps the new mesh in only
// when it is ready, so the chunk never blinks out mid-stroke. Rebuild requests
// arriving while one is in flight coalesce into a single follow-up build.
export class LODMesh {
  mesh: Mesh;
  lod: i32;
  // Sample-space noise offset for this chunk (coord * (chunkSize-1)); handed to
  // the worker to generate heights/splat. Not a world position — chunk
  // placement is the TerrainChunk transform (see TerrainChunk.noiseOffset).
  noiseOffset: Vector2;
  gpuState: LODMeshGPUState;
  chunk: TerrainChunk;
  chunkSize: i32;
  seed: number;
  climatePreset: string;
  // chunk.heightsVersion the current mesh was built from.
  private builtVersion = -1;
  // The chunk's pours the mesh was built for: their streams carve it.
  private builtPours = -1;
  private building = false;

  constructor(
    lod: i32,
    chunk: TerrainChunk,
    noiseOffset: Vector2,
    chunkSize: i32,
    seed: number,
    climatePreset: string
  ) {
    this.lod = lod;
    this.gpuState = 'none';
    this.chunk = chunk;
    this.chunkSize = chunkSize;
    this.noiseOffset = noiseOffset;
    this.seed = seed;
    this.climatePreset = climatePreset;
  }

  requestMesh(renderer: Renderer) {
    if (this.gpuState === 'unloaded') {
      this.reuploadGPU(renderer);
      return;
    }
    if (this.gpuState !== 'none') return;
    this.gpuState = 'requested';
    this.build(renderer);
  }

  // The chunk's heights changed — make this LOD reflect them without a blink.
  refresh(renderer: Renderer) {
    switch (this.gpuState) {
      case 'none':
        // Nothing built yet; the next requestMesh() uses the current heights.
        return;
      case 'requested':
        // The in-flight build notices the version bump and re-runs.
        return;
      case 'unloaded': {
        // Nothing on screen and the CPU geometry is now stale — throw it away
        // and rebuild on demand instead of re-uploading stale data. The chunk's
        // texture is left alone: it is shared with sibling LODs and refreshed
        // by whichever build lands next.
        if (this.mesh) {
          this.mesh.material.dispose();
          this.mesh.transform.removeFromParent();
          this.mesh = undefined as never;
        }
        this.builtVersion = -1;
        this.gpuState = 'none';
        return;
      }
      case 'ready':
        // Rebuild in the background; the old mesh stays visible until the
        // replacement is committed.
        this.build(renderer);
    }
  }

  unloadGPU() {
    if (this.gpuState !== 'ready') return;
    // GPU buffers only — CPU data and the BVH stay so reuploadGPU() can
    // bring this LOD back without rebuilding anything.
    this.mesh.geometry.unloadBuffers();
    this.mesh.transform.visible = false;
    this.gpuState = 'unloaded';
  }

  // Full teardown (chunk eviction/reset): releases GPU geometry and uniform
  // buffers
  dispose() {
    if (this.mesh) {
      if (this.gpuState === 'ready') this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.mesh.transform.removeFromParent();
    }
  }

  private async reuploadGPU(renderer: Renderer) {
    this.gpuState = 'requested';
    this.mesh.geometry.build(
      renderer.device,
      renderer.bvhConfig,
      renderer.bvhWorkerManager ?? undefined
    );
    this.mesh.transform.visible = true;
    this.gpuState = 'ready';
    this.chunk.dispatcher.dispatch({
      type: 'mesh-loaded',
      mesh: this,
      chunk: this.chunk,
    });
    // Heights may have changed while this LOD sat unloaded with its meshes
    // still cached — catch up now that it is visible again.
    if (
      this.builtVersion !== this.chunk.heightsVersion ||
      this.builtPours !== this.chunk.poursVersion
    )
      this.build(renderer);
  }

  // Builds (or rebuilds) this LOD's mesh from the chunk's current heights and
  // swaps it in atomically. Loops until the mesh matches the latest
  // heightsVersion, so any number of edits during a build coalesce into at
  // most one follow-up build.
  private async build(renderer: Renderer) {
    if (this.building) return;
    this.building = true;
    try {
      do {
        const swapping = this.gpuState === 'ready';

        // Known heights (in-memory or saved snapshot) ⇒ the worker meshes
        // them, skipping generation; absent ⇒ it generates from the recipe.
        const knownHeights = await this.chunk.resolveHeights(
          renderer.terrainRenderer.snapshotProvider
        );
        // The chunk's painted biome mask (loading it on first use, exactly like
        // the height snapshot). Splat-only — it never reaches the height paths.
        const climate = resolveClimatePreset(this.climatePreset);
        const biomeMask = await this.chunk.resolveBiomeMask(
          renderer.terrainRenderer.biomeMaskProvider,
          climate.biomes.length
        );
        // The pours are found before the chunk's water is built from them.
        // Pours that change meanwhile are asked for again.
        let pours = this.chunk.pours;
        for (;;) {
          const stamp = this.chunk.poursVersion;
          pours ??= await renderer.terrainRenderer.waterPours.around(
            this.chunk.coord.x,
            this.chunk.coord.y
          );
          if (stamp === this.chunk.poursVersion) break;
          pours = null;
        }
        this.chunk.pours = pours;
        const version = this.chunk.heightsVersion;
        const maskVersion = this.chunk.maskVersion;
        const waterInputVersion = this.chunk.waterInputVersion;
        const poursVersion = this.chunk.poursVersion;

        // Scatter rides whichever LOD build gets there first — the instances
        // are chunk state, identical for every LOD, so only one build pays.
        const wantsScatter = this.chunk.needsScatter(version);
        // Only a build that will place instances pays for the density mask's
        // lookup, so a chunk far outside scatter range never reads one.
        const scatterMask = wantsScatter
          ? await this.chunk.resolveScatterMask(
              renderer.terrainRenderer.scatterMaskProvider
            )
          : null;
        const scatterKills = wantsScatter
          ? await this.chunk.resolveScatterKills(
              renderer.terrainRenderer.scatterKillProvider
            )
          : null;
        const scatterInputVersion = this.chunk.scatterInputVersion;

        // Edited surfaces diverge from the worker's noise apron ring, so build a
        // real apron from the loaded neighbours' heights on the main thread and
        // hand it over — the worker shades edges two-sided against it, matching
        // the neighbour. It carries the inner heights too, so `heights` is
        // omitted to avoid transferring the field twice. If the apron can't be
        // built (no heights yet), `edited` makes the worker fall back to
        // one-sided edges rather than the mismatched noise ring.
        //
        // An unedited chunk that has been generated once sends its heights
        // with the generator's cached ring instead, the exact field generation
        // would produce, so no later LOD pays to generate it again.
        // The mesh already matches these heights, so this build only brings
        // the water, splat and scatter up to date. It needs no apron.
        const meshCurrent =
          swapping &&
          this.builtVersion === version &&
          this.builtPours === poursVersion;

        const apron = meshCurrent
          ? undefined
          : this.chunk.heightsAreEdited && knownHeights
          ? renderer.terrainRenderer.buildApron(knownHeights, this.chunk.coord)
          : this.chunk.cachedApron() ?? undefined;

        // The splat and water maps are chunk-wide. Once the chunk holds them
        // for these heights and this water edit, a build for another LOD
        // leaves them out. An edit raises a version, so they come back. The
        // sea biomes surface the bed by the water, so the splat follows it.
        const skipSplat = this.chunk.hasSplatFor(version, waterInputVersion);
        const skipWater = this.chunk.waterIsCurrent(version, waterInputVersion);
        const neighbourWet = skipWater
          ? null
          : renderer.terrainRenderer.neighbourWet(this.chunk.coord);

        const {
          splat,
          vertices,
          uvs,
          normals,
          indices,
          heights,
          scatter,
          water,
          stream,
          ring,
        } = await renderer.terrainRenderer.workerPool.enqueue({
          chunkSize: this.chunkSize,
          lod: this.lod,
          position: this.noiseOffset,
          seed: this.seed,
          climatePreset: this.climatePreset,
          seaLevel: this.chunk.seaLevel,
          heights: apron ? undefined : knownHeights ?? undefined,
          apron,
          edited: this.chunk.heightsAreEdited,
          biomeMask: biomeMask ?? undefined,
          scatter: wantsScatter,
          scatterMask: scatterMask ?? undefined,
          scatterKills: scatterKills ?? undefined,
          pours,
          neighbourWet: neighbourWet ?? undefined,
          skipSplat,
          skipWater,
          skipMesh: meshCurrent,
          shore:
            skipWater && (wantsScatter || !skipSplat)
              ? this.chunk.water?.shore
              : undefined,
          streamCoverage:
            skipWater && (!meshCurrent || wantsScatter)
              ? this.chunk.stream?.apronCoverage
              : undefined,
          streamSurface:
            skipWater && (!meshCurrent || wantsScatter)
              ? this.chunk.stream?.apronSurface
              : undefined,
        });

        // Cache the heightfield on the chunk so later LODs, snapshot writes,
        // and sculpting all work from the same in-memory truth. A no-op if a
        // sibling LOD got there first — its baseline is identical to ours, so
        // this mesh still reflects `version`, and only a real edit (which
        // bumps the version) makes us rebuild below.
        this.chunk.populateHeights(heights);
        if (ring) this.chunk.populateRing(ring);

        // The chunk was evicted/disposed while the worker ran — drop the
        // result instead of resurrecting GPU state.
        if (
          this.chunk.disposed ||
          this.gpuState !== (swapping ? 'ready' : 'requested')
        ) {
          if (wantsScatter) this.chunk.cancelScatterRequest();
          return;
        }

        // The splat map is chunk state shared by every LOD — hand it over and
        // let the chunk create or re-upload it as its version warrants.
        // Absent when this build skipped them. A null water map means dry.
        if (splat)
          this.chunk.populateSplat(renderer, splat, version, waterInputVersion);
        if (
          water !== undefined &&
          this.chunk.populateWater(
            renderer,
            water,
            stream ?? null,
            version,
            waterInputVersion
          )
        )
          renderer.terrainRenderer.wetChanged(this.chunk.coord);

        if (wantsScatter)
          this.chunk.populateScatter(
            renderer,
            renderer.terrainRenderer,
            scatter,
            version,
            scatterInputVersion
          );

        // A paint stamp landed while this build was in the worker, so the splat
        // it just produced is already one stroke stale. Painting bumps only
        // maskVersion (no geometry changed), so the do-while below will not
        // catch this — regenerate the splat alone, in place, right here.
        if (this.chunk.maskVersion !== maskVersion) {
          renderer.terrainRenderer.refreshChunkSplat(
            this.chunk.coord.x,
            this.chunk.coord.y
          );
        }

        // Only the water, splat and scatter changed: the mesh stays, so no
        // collider or scene rebuild follows, and only the water fields over
        // the chunk are redrawn.
        if (meshCurrent) {
          renderer.terrainRenderer.refreshWaterFields(this.chunk);
          continue;
        }

        const oldMesh = swapping ? this.mesh : null;

        const geometry = new Geometry();
        geometry.vertices = vertices;
        geometry.normals = normals; // pre-computed in worker using main-mesh triangles only
        geometry.uvs = uvs;
        geometry.indices = indices;
        geometry.autoComputeBVH = false; // BVH policy is per-LOD, below

        // A re-mesh preserves topology (same grid and skirt ordering — only
        // heights moved), so the new geometry inherits the old mesh's BVH
        // with a cheap in-place refit. Queueing a full worker rebuild per
        // sculpt stamp instead floods the single BVH worker: the backlog
        // retains every superseded geometry and materializes millions of
        // BVH nodes, running the tab out of memory.
        const oldBvh = oldMesh?.geometry.bvh;
        if (
          oldBvh?.isReady &&
          oldMesh!.geometry.vertices.length === vertices.length &&
          oldMesh!.geometry.indices?.length === indices.length
        ) {
          oldBvh.rebind(vertices);
          geometry.bvh = oldBvh;
        }

        geometry.build(
          renderer.device,
          renderer.bvhConfig,
          renderer.bvhWorkerManager ?? undefined
        );

        const bvhConfig = renderer.bvhConfig;
        if (
          !geometry.bvh &&
          this.lod <= TERRAIN_BVH_MAX_LOD &&
          bvhConfig?.autoComputeGeometryBVH
        ) {
          const bvhOptions = {
            strategy: bvhConfig.geometryBVHStrategy,
            maxDepth: bvhConfig.geometryBVHMaxDepth,
            maxLeafTriangles: TERRAIN_BVH_LEAF_TRIANGLES,
          };
          if (renderer.bvhWorkerManager) {
            geometry.computeBVHAsync(
              renderer.bvhWorkerManager,
              bvhOptions,
              bvhConfig.asyncBuildThreshold
            );
          } else {
            geometry.computeBVH(bvhOptions);
          }
        }

        if (oldMesh) {
          // A re-mesh keeps the grid, so the mesh, its transform and its pass
          // stay and only the geometry changes. The scene's structure is
          // untouched, so the scene BVH refits one box instead of rebuilding.
          oldMesh.geometry.dispose();
          oldMesh.geometry = geometry;
          renderer.sceneBVH?.markObjectMoved(oldMesh.transform);
        } else {
          const terrainPass = new TerrainPass();
          if (this.lod === 0) {
            terrainPass.patchSamples = this.chunkSize;
            terrainPass.patchMetresPerSample = TERRAIN_METERS_PER_SAMPLE;
          }
          const uniforms = terrainPass.terrainUniforms;
          uniforms.splatSampler = renderer.samplerManager.get('linear-clamped');
          uniforms.splatTexture = this.chunk.splatTexture!.gpuTexture;
          uniforms.splatTextureExt = this.chunk.splatTextureExt!.gpuTexture;
          uniforms.albedoView = renderer.textureManager
            .get(TERRAIN_ALBEDO_ARRAY)
            .gpuTexture.createView({ dimension: '2d-array' });
          uniforms.normalView = renderer.textureManager
            .get(TERRAIN_NORMAL_ARRAY)
            .gpuTexture.createView({ dimension: '2d-array' });
          uniforms.armView = renderer.textureManager
            .get(TERRAIN_ARM_ARRAY)
            .gpuTexture.createView({ dimension: '2d-array' });
          uniforms.heightView = renderer.textureManager
            .get(TERRAIN_HEIGHT_ARRAY)
            .gpuTexture.createView({ dimension: '2d-array' });
          // Which material each splat channel means, and how to sample it.
          // (Gloss now rides in these per-layer params, not a global shininess.)
          uniforms.layers = getClimateLayerParams(
            resolveClimatePreset(this.climatePreset)
          );
          // The terrain's UV runs 0..1 across a chunk, so one UV unit is the
          // chunk's span in metres. The biplanar projection needs that to express
          // world height in the same units as the horizontal axes.
          uniforms.uvPerMetre =
            1 / ((this.chunkSize - 1) * TERRAIN_METERS_PER_SAMPLE);
          uniforms.chunkU = this.chunk.coord.x;
          uniforms.chunkV = -this.chunk.coord.y;
          this.chunk.bindWater(uniforms);

          const newMesh = new Mesh(geometry, terrainPass);
          newMesh.transform.matrixAutoUpdate = false;
          newMesh.transform.updateMatrix();
          this.mesh = newMesh;
          this.chunk.transform.addChild(newMesh.transform);
          // This mesh arrives mid-frame from a worker; until the next render
          // pass its matrixWorld is identity, which would place the chunk's
          // geometry at the world origin. A pointer-event raycast landing in
          // that window (e.g. the orbit controller's terrain clamp) would hit
          // phantom terrain, so compute the world matrix immediately.
          newMesh.transform.updateWorldMatrix(true, false);
        }

        this.builtVersion = version;
        this.builtPours = poursVersion;
        this.gpuState = 'ready';
        this.chunk.dispatcher.dispatch({
          type: 'mesh-loaded',
          mesh: this,
          chunk: this.chunk,
        });
      } while (
        !this.chunk.disposed &&
        (this.builtVersion !== this.chunk.heightsVersion ||
          this.chunk.waterIsStale())
      );
    } finally {
      this.building = false;
    }
  }
}
