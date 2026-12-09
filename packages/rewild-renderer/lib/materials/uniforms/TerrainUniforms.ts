import { Renderer } from '../..';
import { ISharedUniformBuffer } from '../../../types/IUniformBuffer';
import { Camera } from '../../core/Camera';
import { Mesh } from '../../core/Mesh';
import { MAX_SPLAT_LAYERS } from '../../renderers/terrain/Biomes';
import { MAX_WATER_TYPES, WaterType } from '../../renderers/terrain/Water';
import { TerrainPatchPlacement } from '../../renderers/terrain/TerrainPatch';

// TerrainParams layout (672 bytes, std140-compatible) — must match the struct
// in terrain.wgsl:
//   detailFadeStart  f32             offset 0   (4 bytes)
//   detailFadeEnd    f32             offset 4   (4 bytes)
//   noiseScale       f32             offset 8   (4 bytes)
//   heightBlendDepth f32             offset 12  (4 bytes)
//   uvPerMetre       f32             offset 16  (4 bytes)
//   fade             f32             offset 20  (4 bytes)
//   chunkUV          vec2f           offset 24  (8 bytes)
//   layers           array<vec4f,32> offset 32  (512 bytes)
//   water            vec4f           offset 544 (16 bytes)
//   waterExtinction  array<vec4f,4>  offset 560 (64 bytes)
//   patchRect        vec4f           offset 624 (16 bytes)
//   patchGrid        vec4f           offset 640 (16 bytes)
//   patchView        vec4f           offset 656 (16 bytes)
//
// `layers` starts at 32 because a uniform array of vec4f needs 16-byte
// alignment. Four vec4f
// per splat channel, MAX_SPLAT_LAYERS channels:
//   [slot*4    ] = (layerIndex, uvScale, macroUvScale, roughnessFactor)
//   [slot*4 + 1] = (normalYSign, heightScale, occlusionStrength, blendDepth)
//   [slot*4 + 2] = (macroLayerIndex, macroNormalYSign, macroStrength, _pad)
//   [slot*4 + 3] = (macroFadeStart, macroFadeEnd, _pad, _pad)
//
// `water` is (base level, texels per side, centre x, centre z); texels 0 means
// the chunk has no water map. `waterExtinction` is per water palette entry:
// rgb absorption and a turbidity, per metre.
//
// The patch block places the displaced patch (TerrainPatchPlacement) in the
// chunk's object space: `patchRect` the whole patch as (minX, minZ, maxX, maxZ),
// empty when there is none; `patchGrid` this chunk's part as (gridX, gridZ,
// spacing, metres per sample); `patchView` the eye's xz and the displacement's
// fade radii.
const LAYERS_OFFSET_FLOATS = 32 / 4;
const FLOATS_PER_LAYER = 16;
const WATER_OFFSET_FLOATS =
  LAYERS_OFFSET_FLOATS + MAX_SPLAT_LAYERS * FLOATS_PER_LAYER;
const WATER_EXTINCTION_OFFSET_FLOATS = WATER_OFFSET_FLOATS + 4;
const PATCH_OFFSET_FLOATS =
  WATER_EXTINCTION_OFFSET_FLOATS + MAX_WATER_TYPES * 4;
const PATCH_FLOATS = 12;
const PARAMS_SIZE = (PATCH_OFFSET_FLOATS + PATCH_FLOATS) * 4;

// A chunk with no stream map binds this: no stream, no wet banks.
const noStream = new WeakMap<GPUDevice, GPUTexture>();

function noStreamTexture(device: GPUDevice): GPUTexture {
  let texture = noStream.get(device);
  if (!texture) {
    texture = device.createTexture({
      label: 'terrain_no_stream',
      size: [1, 1],
      format: 'rg8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture },
      new Uint8Array(2),
      { bytesPerRow: 2 },
      { width: 1, height: 1 }
    );
    noStream.set(device, texture);
  }
  return texture;
}

/** A chunk's water map as its terrain reads it. */
export interface TerrainWater {
  surface: GPUTexture;
  types: GPUTexture;
  /** Texels per side. */
  texels: number;
  /** Height the map's levels are relative to, in the chunk's space. */
  baseLevel: number;
  /** The chunk's centre in world xz. */
  originX: number;
  originZ: number;
  palette: readonly WaterType[];
}

export interface TerrainLayerParams {
  layerIndex: number;
  uvScale: number;
  // 0 ⇒ no macro normal for this material.
  macroUvScale: number;
  roughnessFactor: number;
  // +1 for a DirectX-convention normal map, -1 for an OpenGL one.
  normalYSign: number;
  // Depth of the parallax-occlusion volume, in tile-UV units. 0 ⇒ no parallax.
  heightScale: number;
  occlusionStrength: number;
  // Width of this material's transition to its neighbours, in blend-score
  // units. Small ⇒ a hard interlocking edge; large ⇒ a soft crossfade.
  blendDepth: number;
  // Normal-array layer the macro normal samples. Usually the same as
  // layerIndex, but a material may borrow a coarser material's normal map
  // (TerrainMaterial.macroNormalFrom) — hence a separate index.
  macroLayerIndex: number;
  // Green-channel sign of the *macro* map, which belongs to whichever material
  // it came from and so need not match normalYSign.
  macroNormalYSign: number;
  // Macro-normal amplitude: 0 flat, 1 the source map's full tilt.
  macroStrength: number;
  // View distance in metres over which the macro normal replaces the detail
  // normal. macroFadeEnd 0 ⇒ use detailFadeStart/detailFadeEnd.
  macroFadeStart: number;
  macroFadeEnd: number;
}

export class TerrainUniforms implements ISharedUniformBuffer {
  group: number;
  bindGroup: GPUBindGroup;
  requiresBuild: boolean;

  // Where the detail normal starts and finishes fading out, in view-space
  // metres. Past detailFadeEnd only the macro normal remains — which is the
  // point: the detail's mips have averaged to flat by then anyway.
  detailFadeStart: number = 150;
  detailFadeEnd: number = 200;

  // Size of the no-tile offset regions, as a fraction of each layer's own tile
  // — it multiplies scaledUV, so it tracks the material's tiling rather than
  // the world.
  //
  // The region size follows directly from the noise texture's own feature
  // period: smooth-noise-256 is a 16-cell grid, so a feature spans 1/16 UV and
  // one region covers (1/16) / noiseScale *tiles*. That ratio is the whole
  // ballgame — inside one region the two offsets are fixed, so the texture
  // repeats there untouched. At 0.005 a region was 12.5 tiles wide (200 m at
  // uvScale 30) and the repeat was plainly visible within it. ~3 tiles is
  // Inigo Quilez's figure for the technique and reads correctly here.
  //
  // Pushing much past this is the other failure mode: regions smaller than a
  // tile turn the crossfade itself into the dominant pattern, so the offsets
  // read as blotches rather than hiding the repeat.
  noiseScale: number = 0.02;

  // Fallback transition width for the height-aware layer blend. Terrain now
  // takes this per-material from the winning layer (TerrainMaterial.blendDepth)
  // so stone can interlock while litter and sand intermingle; this is only what
  // an unpopulated layer slot is given, and the uniform layout's original home
  // for the value.
  heightBlendDepth: number = 0.2;

  // UV units per world metre, which is 1 / (chunk span in metres): the terrain's
  // UV is an affine map of world XZ, so this is the constant that relates the
  // two. The biplanar projection needs it to put world height into the same
  // units the horizontal axes already use, so that a layer's `uvScale` means one
  // thing on flat ground and on a cliff.
  //
  // 0 turns the biplanar path off, which is the safe default: a wrong scale here
  // would tile the vertical axis at the wrong rate, and no projection at all is
  // better than a confidently wrong one. LODMesh sets it from the real chunk.
  uvPerMetre: number = 0;

  // The chunk's UV origin in a UV space continuous across chunks: (coord.x,
  // -coord.y). The no-tile noise is keyed off it so neighbouring chunks pick
  // the same offset regions along their shared edge.
  chunkU: number = 0;
  chunkV: number = 0;

  // How far the chunk has faded in over the horizon ring, 0 to 1.
  private _fade: number = 1;

  layers: TerrainLayerParams[] = [];

  // Albedo and normal are held as views, not textures: they are views into the
  // terrain texture arrays, and the shader declares texture_2d_array, so the
  // view dimension has to be chosen explicitly by the caller.
  private _albedoView: GPUTextureView;
  private _normalView: GPUTextureView;
  private _armView: GPUTextureView;
  private _heightView: GPUTextureView;
  // Palette channels 0-3 and 4-7. Two RGBA8 textures rather than one, because
  // that is all a texel holds; see MAX_SPLAT_LAYERS.
  private _splatTexture: GPUTexture;
  private _splatTextureExt: GPUTexture;
  private _noiseTexture: GPUTexture;
  private _splatSampler: GPUSampler;
  private _seamlessSampler: GPUSampler;
  private _paramsBuffer: GPUBuffer;
  private _paramsData: Float32Array = new Float32Array(PARAMS_SIZE / 4);
  private _water: TerrainWater | null = null;
  private _stream: GPUTexture | null = null;
  private _patchSurface: GPUBuffer | null = null;

  constructor(group: number) {
    this.group = group;
    this.requiresBuild = true;
  }

  destroy(): void {
    if (this._paramsBuffer) this._paramsBuffer.destroy();
  }

  build(renderer: Renderer, pipelineLayout: GPUBindGroupLayout): void {
    const { device } = renderer;

    if (!this._splatTexture)
      this._splatTexture = renderer.textureManager.get('grid-data').gpuTexture;
    if (!this._splatTextureExt)
      this._splatTextureExt =
        renderer.textureManager.get('grid-data').gpuTexture;
    // Must be the *smooth* field, not `data-rgba-noise-256`: that one is white
    // noise, and the shader floors this into a region index.
    if (!this._noiseTexture)
      this._noiseTexture =
        renderer.textureManager.get('smooth-noise-256').gpuTexture;
    if (!this._splatSampler)
      this._splatSampler = renderer.samplerManager.get('linear-clamped');
    if (!this._seamlessSampler)
      this._seamlessSampler = renderer.samplerManager.get('linear');
    if (!this._albedoView)
      this._albedoView = renderer.textureManager
        .get('grid-data')
        .gpuTexture.createView({ dimension: '2d-array' });
    if (!this._normalView)
      this._normalView = renderer.textureManager
        .get('flat-normal-1x1')
        .gpuTexture.createView({ dimension: '2d-array' });
    // white-1x1 ⇒ the ARM green channel reads 1 ⇒ roughness 1 ⇒ zero specular,
    // the safe fallback before the real ARM array is bound.
    if (!this._armView)
      this._armView = renderer.textureManager
        .get('white-1x1')
        .gpuTexture.createView({ dimension: '2d-array' });
    // flat-normal-1x1's red channel is 0.5 — the shader centres height on 0.5,
    // so this reads as zero displacement until the real height array is bound.
    if (!this._heightView)
      this._heightView = renderer.textureManager
        .get('flat-normal-1x1')
        .gpuTexture.createView({ dimension: '2d-array' });

    if (this._paramsBuffer) this._paramsBuffer.destroy();
    this._paramsBuffer = device.createBuffer({
      size: PARAMS_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._writeParams(device);

    // A chunk with no water map binds any texture: the shader reads none of it
    // while `water.y` is 0.
    const dry = renderer.textureManager.get('white-1x1').gpuTexture;
    const water = this._water;
    const shoreField = renderer.terrainRenderer.shoreField;

    this.bindGroup = device.createBindGroup({
      label: 'terrain textures',
      layout: pipelineLayout,
      entries: [
        { binding: 0, resource: this._splatSampler },
        { binding: 1, resource: this._splatTexture.createView() },
        { binding: 2, resource: this._albedoView },
        { binding: 3, resource: this._seamlessSampler },
        { binding: 4, resource: this._normalView },
        { binding: 5, resource: this._noiseTexture.createView() },
        { binding: 6, resource: { buffer: this._paramsBuffer } },
        { binding: 7, resource: this._armView },
        { binding: 8, resource: this._heightView },
        { binding: 9, resource: this._splatTextureExt.createView() },
        { binding: 10, resource: (water?.surface ?? dry).createView() },
        { binding: 11, resource: (water?.types ?? dry).createView() },
        {
          binding: 12,
          resource: {
            buffer: renderer.terrainRenderer.waterWaves.buffer(device),
          },
        },
        { binding: 13, resource: shoreField.swashTexture.createView() },
        {
          binding: 15,
          resource: (this._stream ?? noStreamTexture(device)).createView(),
        },
        ...(this._patchSurface
          ? [{ binding: 14, resource: { buffer: this._patchSurface } }]
          : []),
      ],
    });

    this.requiresBuild = false;
  }

  private _writeParams(device: GPUDevice): void {
    const data = this._paramsData;
    data[0] = this.detailFadeStart;
    data[1] = this.detailFadeEnd;
    data[2] = this.noiseScale;
    data[3] = this.heightBlendDepth;
    data[4] = this.uvPerMetre;
    data[5] = this._fade;
    data[6] = this.chunkU;
    data[7] = this.chunkV;

    // Channels the palette does not use keep weight 0 in the splat, so the
    // shader's epsilon skips them — but zero them anyway so a stale layer can
    // never be read if a future palette grows. (Most climates use fewer than
    // MAX_SPLAT_LAYERS materials, so this is the common case, not a corner.)
    for (let i = 0; i < MAX_SPLAT_LAYERS; i++) {
      const layer = this.layers[i];
      const base = LAYERS_OFFSET_FLOATS + i * FLOATS_PER_LAYER;
      data[base] = layer ? layer.layerIndex : 0;
      data[base + 1] = layer ? layer.uvScale : 1;
      data[base + 2] = layer ? layer.macroUvScale : 0;
      // 1 for an unused slot, not 0: these multiply the ARM map, so 1 means
      // "trust it" while 0 would claim a mirror-smooth, fully-occluded surface.
      data[base + 3] = layer ? layer.roughnessFactor : 1;
      data[base + 4] = layer ? layer.normalYSign : 1;
      data[base + 5] = layer ? layer.heightScale : 0;
      data[base + 6] = layer ? layer.occlusionStrength : 1;
      // Never 0 for an unused slot: the shader subtracts this from the winning
      // score, and a 0 there would make an empty slot's cutoff exclude
      // everything if it ever won.
      data[base + 7] = layer ? layer.blendDepth : this.heightBlendDepth;
      data[base + 8] = layer ? layer.macroLayerIndex : 0;
      data[base + 9] = layer ? layer.macroNormalYSign : 1;
      data[base + 10] = layer ? layer.macroStrength : 0;
      data[base + 11] = 0; // _pad
      data[base + 12] = layer ? layer.macroFadeStart : 0;
      data[base + 13] = layer ? layer.macroFadeEnd : 0;
      data[base + 14] = 0; // _pad
      data[base + 15] = 0; // _pad
    }

    const water = this._water;
    data[WATER_OFFSET_FLOATS] = water ? water.baseLevel : 0;
    data[WATER_OFFSET_FLOATS + 1] = water ? water.texels : 0;
    data[WATER_OFFSET_FLOATS + 2] = water ? water.originX : 0;
    data[WATER_OFFSET_FLOATS + 3] = water ? water.originZ : 0;
    for (let i = 0; i < MAX_WATER_TYPES; i++) {
      const type = water?.palette[i];
      const e = WATER_EXTINCTION_OFFSET_FLOATS + i * 4;
      data[e] = type ? type.absorption[0] : 0;
      data[e + 1] = type ? type.absorption[1] : 0;
      data[e + 2] = type ? type.absorption[2] : 0;
      data[e + 3] = type ? type.turbidity : 0;
    }

    device.queue.writeBuffer(
      this._paramsBuffer,
      0,
      data as ArrayBufferView<ArrayBuffer>
    );
  }

  get fade(): number {
    return this._fade;
  }

  /** Sets the fade, written straight to the GPU once the params exist. */
  setFade(device: GPUDevice, fade: number): void {
    if (fade === this._fade) return;
    this._fade = fade;
    if (!this._paramsBuffer) return;
    this._paramsData[5] = fade;
    device.queue.writeBuffer(
      this._paramsBuffer,
      20,
      this._paramsData as ArrayBufferView<ArrayBuffer>,
      5,
      1
    );
  }

  /**
   * Writes where the displaced patch sits on this chunk, straight to the GPU
   * once the params exist. Null clears it.
   */
  setPatch(
    device: GPUDevice,
    placement: TerrainPatchPlacement | null,
    metresPerSample: number
  ): void {
    const data = this._paramsData;
    const o = PATCH_OFFSET_FLOATS;
    if (placement && placement.active) {
      data[o] = placement.minX;
      data[o + 1] = placement.minZ;
      data[o + 2] = placement.maxX;
      data[o + 3] = placement.maxZ;
      data[o + 4] = placement.gridX;
      data[o + 5] = placement.gridZ;
      data[o + 6] = placement.spacing;
      data[o + 7] = metresPerSample;
      data[o + 8] = placement.eyeX;
      data[o + 9] = placement.eyeZ;
      data[o + 10] = placement.fadeStart;
      data[o + 11] = placement.fadeEnd;
    } else {
      data.fill(0, o, o + PATCH_FLOATS);
    }
    if (!this._paramsBuffer) return;
    device.queue.writeBuffer(
      this._paramsBuffer,
      o * 4,
      data as ArrayBufferView<ArrayBuffer>,
      o,
      PATCH_FLOATS
    );
  }

  /**
   * Takes everything the source binds, so a patch pass shades exactly as the
   * chunk it belongs to does. The patch block is left alone.
   */
  copyFrom(source: TerrainUniforms): void {
    this.detailFadeStart = source.detailFadeStart;
    this.detailFadeEnd = source.detailFadeEnd;
    this.noiseScale = source.noiseScale;
    this.heightBlendDepth = source.heightBlendDepth;
    this.uvPerMetre = source.uvPerMetre;
    this.chunkU = source.chunkU;
    this.chunkV = source.chunkV;
    this._fade = source._fade;
    this.layers = source.layers;
    this._albedoView = source._albedoView;
    this._normalView = source._normalView;
    this._armView = source._armView;
    this._heightView = source._heightView;
    this._splatTexture = source._splatTexture;
    this._splatTextureExt = source._splatTextureExt;
    this._noiseTexture = source._noiseTexture;
    this._splatSampler = source._splatSampler;
    this._seamlessSampler = source._seamlessSampler;
    this._water = source._water;
    this._stream = source._stream;
    this.requiresBuild = true;
  }

  /**
   * The chunk's LOD-0 surface, one vec4f (height, normal) per sample, for the
   * patch's vertex shader. Only a patch pass binds one.
   */
  set patchSurface(buffer: GPUBuffer | null) {
    this._patchSurface = buffer;
    this.requiresBuild = true;
  }

  /** The chunk's water map, or null for a chunk with none. */
  set water(water: TerrainWater | null) {
    this._water = water;
    this.requiresBuild = true;
  }

  /** The chunk's stream map as rg8unorm (coverage, wet) per LOD-0 sample, or
   *  null for a chunk with none. */
  set stream(texture: GPUTexture | null) {
    if (texture === this._stream) return;
    this._stream = texture;
    this.requiresBuild = true;
  }

  set splatTexture(texture: GPUTexture) {
    this._splatTexture = texture;
    this.requiresBuild = true;
  }

  get splatTexture(): GPUTexture {
    return this._splatTexture;
  }

  set splatTextureExt(texture: GPUTexture) {
    this._splatTextureExt = texture;
    this.requiresBuild = true;
  }

  get splatTextureExt(): GPUTexture {
    return this._splatTextureExt;
  }

  set albedoView(view: GPUTextureView) {
    this._albedoView = view;
    this.requiresBuild = true;
  }

  get albedoView(): GPUTextureView {
    return this._albedoView;
  }

  set normalView(view: GPUTextureView) {
    this._normalView = view;
    this.requiresBuild = true;
  }

  get normalView(): GPUTextureView {
    return this._normalView;
  }

  set armView(view: GPUTextureView) {
    this._armView = view;
    this.requiresBuild = true;
  }

  get armView(): GPUTextureView {
    return this._armView;
  }

  set heightView(view: GPUTextureView) {
    this._heightView = view;
    this.requiresBuild = true;
  }

  get heightView(): GPUTextureView {
    return this._heightView;
  }

  set splatSampler(sampler: GPUSampler) {
    this._splatSampler = sampler;
    this.requiresBuild = true;
  }

  get splatSampler(): GPUSampler {
    return this._splatSampler;
  }

  get seamlessSampler(): GPUSampler {
    return this._seamlessSampler;
  }

  set seamlessSampler(sampler: GPUSampler) {
    this._seamlessSampler = sampler;
    this.requiresBuild = true;
  }

  setNumInstances(numInstances: number): void {}
  prepare(renderer: Renderer, camera: Camera, meshes: Mesh[]): void {}
}
