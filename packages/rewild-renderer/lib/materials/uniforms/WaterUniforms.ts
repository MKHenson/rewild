import { Renderer } from '../..';
import { ISharedUniformBuffer } from '../../../types/IUniformBuffer';
import { Camera } from '../../core/Camera';
import { Mesh } from '../../core/Mesh';
import {
  MAX_WATER_COVERS,
  MAX_WATER_TINTS,
  MAX_WATER_TYPES,
  WaterCover,
  WaterTint,
  WaterType,
  getWaterCoverLayer,
  getWaterCoverNormal,
} from '../../renderers/terrain/Water';
import { WATER_COVER_ARRAY } from '../../renderers/water/WaterCoverTextures';

// WaterParams layout — must match water.wgsl:
//   texels          f32               offset 0
//   roughness       f32               offset 4
//   originX         f32               offset 8
//   originZ         f32               offset 12
//   scatter         array<vec4f, 4>   offset 16  (a: crest foam amount)
//   extinction      array<vec4f, 4>   offset 80
//   tintScatter     array<vec4f, 4>   offset 144 (a unused)
//   tintExtinction  array<vec4f, 4>   offset 208
//   coverPattern    array<vec4f, 4>   offset 272 (scale, softness, roughness,
//                                                texture layer)
//   coverDetail     array<vec4f, 4>   offset 336 (normal layer or -1,
//                                                strength, green sign)
//   coverShape      array<vec4f, 4>   offset 400 (streak, opacity)
//   baseLevel       f32               offset 464
//   fade            f32               offset 468
const SCATTER_OFFSET = 4;
const EXTINCTION_OFFSET = SCATTER_OFFSET + MAX_WATER_TYPES * 4;
const TINT_SCATTER_OFFSET = EXTINCTION_OFFSET + MAX_WATER_TYPES * 4;
const TINT_EXTINCTION_OFFSET = TINT_SCATTER_OFFSET + MAX_WATER_TINTS * 4;
const COVER_PATTERN_OFFSET = TINT_EXTINCTION_OFFSET + MAX_WATER_TINTS * 4;
const COVER_DETAIL_OFFSET = COVER_PATTERN_OFFSET + MAX_WATER_COVERS * 4;
const COVER_SHAPE_OFFSET = COVER_DETAIL_OFFSET + MAX_WATER_COVERS * 4;
const BASE_LEVEL_OFFSET = COVER_SHAPE_OFFSET + MAX_WATER_COVERS * 4;
const FADE_OFFSET = BASE_LEVEL_OFFSET + 1;
const PARAMS_FLOATS = BASE_LEVEL_OFFSET + 4;

/** Where a chunk's water sits: its centre in world xz, and the world height
 *  its levels are relative to. */
export interface WaterGridPlacement {
  originX: number;
  originZ: number;
  baseLevel: number;
}

// Perceptual roughness of the calm surface. The floor the BRDF allows is 0.045.
export const WATER_ROUGHNESS = 0.06;

/** Packs a water palette, the sea's tints and the climate's water covers
 *  into WaterParams. Unused slots stay zero. */
export function packWaterParams(
  palette: readonly WaterType[],
  tints: readonly WaterTint[],
  covers: readonly WaterCover[],
  texels: number,
  grid: WaterGridPlacement,
  out: Float32Array = new Float32Array(PARAMS_FLOATS)
): Float32Array {
  out.fill(0);
  out[0] = texels;
  out[1] = WATER_ROUGHNESS;
  out[2] = grid.originX;
  out[3] = grid.originZ;
  out[BASE_LEVEL_OFFSET] = grid.baseLevel;
  for (let i = 0; i < Math.min(palette.length, MAX_WATER_TYPES); i++) {
    const type = palette[i];
    const s = SCATTER_OFFSET + i * 4;
    out[s] = type.scatter[0];
    out[s + 1] = type.scatter[1];
    out[s + 2] = type.scatter[2];
    out[s + 3] = type.foam;
    const e = EXTINCTION_OFFSET + i * 4;
    out[e] = type.absorption[0];
    out[e + 1] = type.absorption[1];
    out[e + 2] = type.absorption[2];
    out[e + 3] = type.turbidity;
  }
  for (let i = 0; i < Math.min(tints.length, MAX_WATER_TINTS); i++) {
    const tint = tints[i];
    const s = TINT_SCATTER_OFFSET + i * 4;
    out[s] = tint.scatter[0];
    out[s + 1] = tint.scatter[1];
    out[s + 2] = tint.scatter[2];
    const e = TINT_EXTINCTION_OFFSET + i * 4;
    out[e] = tint.absorption[0];
    out[e + 1] = tint.absorption[1];
    out[e + 2] = tint.absorption[2];
    out[e + 3] = tint.turbidity;
  }
  for (let i = 0; i < Math.min(covers.length, MAX_WATER_COVERS); i++) {
    const cover = covers[i];
    const p = COVER_PATTERN_OFFSET + i * 4;
    out[p] = cover.patternScale;
    out[p + 1] = cover.softness;
    out[p + 2] = cover.roughness;
    out[p + 3] = getWaterCoverLayer(cover.texture);
    const normal = getWaterCoverNormal(cover.texture);
    const d = COVER_DETAIL_OFFSET + i * 4;
    out[d] = normal.layer;
    out[d + 1] = cover.normalStrength ?? 1;
    out[d + 2] = normal.ySign;
    const shape = COVER_SHAPE_OFFSET + i * 4;
    out[shape] = cover.streak ?? 0;
    out[shape + 1] = cover.opacity ?? 1;
  }
  return out;
}

export class WaterUniforms implements ISharedUniformBuffer {
  group: number;
  bindGroup: GPUBindGroup;
  requiresBuild: boolean = true;

  private _surfaceTexture: GPUTexture | null = null;
  private _typeTexture: GPUTexture | null = null;
  private _biomeTexture: GPUTexture | null = null;
  private _palette: readonly WaterType[] = [];
  private _tints: readonly WaterTint[] = [];
  private _covers: readonly WaterCover[] = [];
  private _grid: WaterGridPlacement = { originX: 0, originZ: 0, baseLevel: 0 };
  private _wavesBuffer: GPUBuffer | null = null;
  private _paramsBuffer: GPUBuffer | null = null;
  private _paramsData = new Float32Array(PARAMS_FLOATS);
  private _refraction: GPUTexture | null = null;
  // How far the chunk has faded in over the horizon ring, 0 to 1.
  private _fade = 1;

  /** `refracts`: bind the renderer's refraction capture. `shades`: bind the
   *  ocean's slopes and the foam texture. `motion`: bind the ocean's previous
   *  displacement. Each is for the
   *  pipelines whose shader reads it: one built with `layout: 'auto'` rejects a
   *  binding it does not use. */
  constructor(
    group: number,
    readonly refracts = false,
    readonly shades = false,
    readonly motion = false
  ) {
    this.group = group;
  }

  /** True when the capture this was built with has since been replaced. */
  isStale(renderer: Renderer): boolean {
    return this.refracts && this._refraction !== renderer.refraction.texture;
  }

  /** `biome` is the two-layer array of tint and cover weights
   *  (WaterMapTextures.biome). */
  setTextures(surface: GPUTexture, types: GPUTexture, biome: GPUTexture) {
    this._surfaceTexture = surface;
    this._typeTexture = types;
    this._biomeTexture = biome;
    this.requiresBuild = true;
  }

  set palette(palette: readonly WaterType[]) {
    this._palette = palette;
    this.requiresBuild = true;
  }

  /** The sea's tints, which the tint texture weighs. */
  set tints(tints: readonly WaterTint[]) {
    this._tints = tints;
    this.requiresBuild = true;
  }

  /** The climate's water covers, which the cover texture weighs. */
  set covers(covers: readonly WaterCover[]) {
    this._covers = covers;
    this.requiresBuild = true;
  }

  set grid(grid: WaterGridPlacement) {
    this._grid = grid;
    this.requiresBuild = true;
  }

  /** Sets the chunk's fade, written straight to the GPU once the params
   *  exist. */
  setFade(device: GPUDevice, fade: number) {
    if (fade === this._fade) return;
    this._fade = fade;
    if (!this._paramsBuffer) return;
    this._paramsData[FADE_OFFSET] = fade;
    device.queue.writeBuffer(
      this._paramsBuffer,
      FADE_OFFSET * 4,
      this._paramsData,
      FADE_OFFSET,
      1
    );
  }

  /** The shared Waves uniform (WaterWaveBuffer). */
  set wavesBuffer(buffer: GPUBuffer) {
    this._wavesBuffer = buffer;
    this.requiresBuild = true;
  }

  destroy(): void {
    this._paramsBuffer?.destroy();
    this._paramsBuffer = null;
  }

  build(renderer: Renderer, pipelineLayout: GPUBindGroupLayout): void {
    const { device } = renderer;
    const surface = this._surfaceTexture!;

    this._paramsBuffer?.destroy();
    this._paramsBuffer = device.createBuffer({
      label: 'water params',
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    packWaterParams(
      this._palette,
      this._tints,
      this._covers,
      surface.width,
      this._grid,
      this._paramsData
    );
    this._paramsData[FADE_OFFSET] = this._fade;
    device.queue.writeBuffer(this._paramsBuffer, 0, this._paramsData);

    const entries: GPUBindGroupEntry[] = [
      {
        binding: 0,
        resource: renderer.samplerManager.get('linear-clamped'),
      },
      { binding: 1, resource: surface.createView() },
      { binding: 2, resource: { buffer: this._paramsBuffer } },
      { binding: 3, resource: this._typeTexture!.createView() },
      { binding: 4, resource: { buffer: this._wavesBuffer! } },
      {
        binding: 6,
        resource: renderer.terrainRenderer.shoreField.texture.createView(),
      },
      {
        binding: 7,
        resource: renderer.terrainRenderer.shoreField.swashTexture.createView(),
      },
      {
        binding: 13,
        resource: {
          buffer: renderer.terrainRenderer.underWater.buffer(device),
        },
      },
    ];
    if (this.refracts) {
      this._refraction = renderer.refraction.texture;
      entries.push({ binding: 5, resource: this._refraction!.createView() });
    }
    const ocean = renderer.terrainRenderer.ocean!;
    entries.push(
      {
        binding: 8,
        resource: ocean.displacement.createView({ dimension: '2d-array' }),
      },
      { binding: 10, resource: ocean.sampler }
    );
    // Only the depth draw's vertex stage (water.wgsl vs_motion) reads the
    // previous displacement.
    if (this.motion)
      entries.push({
        binding: 14,
        resource: ocean.previousDisplacement.createView({
          dimension: '2d-array',
        }),
      });
    if (this.shades) {
      entries.push(
        {
          binding: 9,
          resource: ocean.slopes.createView({ dimension: '2d-array' }),
        },
        {
          binding: 11,
          resource: renderer.textureManager
            .get('water-foam')
            .gpuTexture.createView(),
        },
        {
          binding: 12,
          resource: renderer.samplerManager.get('linear'),
        },
        {
          binding: 15,
          resource: renderer.terrainRenderer.surfaceFoam.texture.createView(),
        },
        // Only the shading draws read the water's optics (water.wgsl
        // sampleWater).
        {
          binding: 16,
          resource: this._biomeTexture!.createView({ dimension: '2d-array' }),
        },
        {
          binding: 18,
          resource: renderer.textureManager
            .get(WATER_COVER_ARRAY)
            .gpuTexture.createView({ dimension: '2d-array' }),
        }
      );
    }
    this.bindGroup = device.createBindGroup({
      label: 'water surface',
      layout: pipelineLayout,
      entries,
    });

    this.requiresBuild = false;
  }

  setNumInstances(numInstances: number): void {}
  prepare(renderer: Renderer, camera: Camera, meshes: Mesh[]): void {}
}
