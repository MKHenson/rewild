// Where the side projection starts and finishes taking over, as 1 - |ny| —
// which is 1 - cos(slope), so these are 45 and 72 degrees. Below the first,
// nothing but the planar projection is sampled and a fragment costs exactly
// what it always did; above the second, the planar tap is skipped instead. Only
// the band between them pays for both.
const BIPLANAR_START: f32 = 0.293;
const BIPLANAR_END: f32 = 0.69;

// Never foliage, but the shared shadow include branches on this to take a
// cheaper tap for grass and leaves. A literal rather than a define: these
// materials have no foliage mode to plumb.
const HAS_FOLIAGE_SHADING: bool = false;

// Compile the parallax march in at all. The tier that turns it off keeps the
// height sample the blend needs and drops the loop around it — see
// TerrainQuality.
const HAS_TERRAIN_PARALLAX: bool = ${ HAS_TERRAIN_PARALLAX };
// View distance in metres over which the march fades out. The displaced patch
// carries the coarse relief further out; the march only adds the detail finer
// than its vertices, which is invisible past a few tens of metres.
const PARALLAX_FADE_START: f32 = ${ PARALLAX_FADE_START };
const PARALLAX_FADE_END: f32 = ${ PARALLAX_FADE_END };

// Take the second no-tile tap in the seam band between regions (see
// NO_TILE_BAND). Turning it off lets the texture repeat show. See TerrainQuality.
const HAS_TERRAIN_NO_TILE: bool = ${ HAS_TERRAIN_NO_TILE };
// Whether this chunk is fading in over the horizon ring. Off compiles the
// discard out, which keeps the early depth test for every chunk not fading.
const HAS_TERRAIN_FADE: bool = ${ HAS_TERRAIN_FADE };

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/material-debug.wgsl"
#include "./shader-lib/tbn.frag.wgsl"
#include "./shader-lib/cloud-shadow.wgsl"
#include "./shader-lib/pcf.wgsl"
#include "./shader-lib/directional-shadow.wgsl"
#include "./shader-lib/spot-light-shadow.wgsl"
#include "./shader-lib/water-waves.wgsl"
#include "./shader-lib/shore-waves.wgsl"
#include "./shader-lib/caustics.wgsl"
#include "./shader-lib/rain-wet.wgsl"
#include "./shader-lib/lod-fade.wgsl"

struct Uniforms {
  normalMatrix: mat3x3f,
  projMatrix : mat4x4f,
  modelViewMatrix : mat4x4<f32>,
  // Written by ProjModelView. Terrain is never selected.
  selected: f32,
  previousModelViewMatrix: mat4x4f,
}

// One material the splat map can select. `layerIndex` is the palette
// indirection: splat channel i weights the material in the texture arrays at
// layer getLayer(i).layerIndex. It is the identity today, and is what lets
// per-chunk palettes land later without touching this shader.
struct TerrainLayer {
  layerIndex  : f32,
  uvScale     : f32,
  // 0 ⇒ this material has no macro normal.
  macroUvScale: f32,
  // Multiplies the ARM map's roughness (G), as glTF's roughnessFactor does.
  // 1 ⇒ trust the map; below 1 polishes the material, above 1 dulls it.
  roughnessFactor : f32,
  // +1 for a DirectX-convention normal map, -1 for an OpenGL one. See
  // decodeNormal.
  normalYSign : f32,
  // Depth of the parallax-occlusion volume, in tile-UV units (one tile = 1.0).
  // 0 ⇒ this material samples flat, no parallax.
  heightScale : f32, 
  occlusionStrength : f32,
  // Width of this material's transition to its neighbours, in blend-score
  // units. Small ⇒ a hard interlocking edge where per-texel relief decides
  // every fragment; large ⇒ the splat weight carries a soft crossfade. Averaged
  // across the active layers by splat weight (see the combine), so it is this
  // material's *vote* on how the transition reads, not a unilateral answer.
  blendDepth  : f32,
  // Normal-array layer the macro normal samples. Usually the same as
  // layerIndex, but a material may borrow another material's normal map when
  // its own reads badly at metre scale — so this is indexed separately.
  macroLayerIndex : f32,
  // Green-channel sign of the *macro* map. Belongs to whichever material the
  // map came from, so it need not match normalYSign.
  macroNormalYSign: f32,
  // Macro-normal amplitude: 0 flat, 1 the source map's full tilt.
  macroStrength   : f32,
  // View distance in metres over which the macro normal replaces the detail
  // normal. macroFadeEnd 0 ⇒ the global detailFadeStart/detailFadeEnd.
  macroFadeStart  : f32,
  macroFadeEnd    : f32,
}

struct TerrainParams {
  // View distance over which the detail normal fades toward flat.
  detailFadeStart : f32,
  detailFadeEnd   : f32,
  // Size of the no-tile offset regions, as a fraction of a layer's own tile
  // (it multiplies scaledUV, not fragUV). Smaller ⇒ larger regions.
  noiseScale      : f32,
  // Height-blend transition width, in blend-score units. Only layers within this
  // of the winning score contribute: small ⇒ a hard interlocking silhouette
  // (just the tallest material shows), large ⇒ softens toward a plain crossfade.
  heightBlendDepth: f32,
  // UV units per world metre. The biplanar projection puts world height into
  // the same units the horizontal axes use, so a layer's uvScale tiles a cliff
  // at the rate it tiles the ground. 0 disables the side projection.
  uvPerMetre      : f32,
  // How far the chunk has faded in over the horizon ring, 0 to 1.
  fade            : f32,
  // The chunk's origin in UV continuous across chunks; fragUV + chunkUV keys
  // the no-tile noise so neighbours agree along their shared edge.
  chunkUV         : vec2f,
  // Packed TerrainLayer, four vec4f per splat channel (SPLAT_SLOTS channels):
  //   [slot*4    ] = (layerIndex, uvScale, macroUvScale, roughnessFactor)
  //   [slot*4 + 1] = (normalYSign, heightScale, occlusionStrength, blendDepth)
  //   [slot*4 + 2] = (macroLayerIndex, macroNormalYSign, macroStrength, _pad)
  //   [slot*4 + 3] = (macroFadeStart, macroFadeEnd, _pad, _pad)
  // vec4f rather than array<TerrainLayer, N> because a uniform array's element
  // stride must be a multiple of 16 — a vec4f guarantees that, whereas a struct
  // depends on alignment rules that are easy to get subtly wrong. The spare
  // lanes are where the next per-layer parameters go.
  // Unpack through getLayer().
  layers          : array<vec4f, 64>,
  // The chunk's water map: x the height its levels are relative to, in the
  // chunk's space; y its texels per side, 0 for a chunk without one; zw the
  // chunk's centre in world xz.
  water           : vec4f,
  // Per water palette entry: rgb absorption and a turbidity, per metre.
  waterExtinction : array<vec4f, 4>,
  // The displaced patch around the eye, in the chunk's space: the whole patch
  // as (minX, minZ, maxX, maxZ), empty when there is none.
  patchRect       : vec4f,
  // This chunk's part of the patch grid: (x, z) of its first vertex, metres
  // between vertices, and metres between terrain samples.
  patchGrid       : vec4f,
  // The eye's xz and the radii over which displacement fades out.
  patchView       : vec4f,
}

struct VertexInput {
    @location(0) position : vec4<f32>,
    @location(1) uv : vec2<f32>,
    @location(2) normal : vec3<f32>,
};

struct VertexOutput {
  @builtin(position) Position : vec4f,
  @location(0) fragUV : vec2f,
  @location(1) normal : vec3f,
  @location(2) viewPosition : vec3f,
  // Object space, which for a terrain chunk is world space up to a translation:
  // chunks are axis-aligned and never rotated. The biplanar projection needs the
  // world normal to choose a side plane, and world height for its vertical axis.
  @location(3) objectNormal : vec3f,
  @location(4) objectHeight : f32,
  // Metres the patch's geometry already sits carved below the base surface, 0
  // off the patch. The march starts its ray that deep, so it adds only the
  // relief finer than the patch's vertices.
  @location(5) reliefDepth : f32,
  // View-space displacement from the surface `viewPosition` sits on. Shadows
  // look up from the undisplaced surface, which is what the shadow map holds.
  @location(6) surfaceOffset : vec3f,
  @location(7) motionClip : vec4f,
  @location(8) motionPreviousClip : vec4f,
  // How damp a stream leaves the ground, sampled per vertex.
  @location(9) streamDamp : f32,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<uniform> frameMotion : FrameMotion;
@group(1) @binding(0) var splatSampler: sampler;
@group(1) @binding(1) var splatMap: texture_2d<f32>;
@group(1) @binding(2) var albedoArray: texture_2d_array<f32>;
@group(1) @binding(3) var seamlessSampler: sampler;
@group(1) @binding(4) var normalArray: texture_2d_array<f32>;
@group(1) @binding(5) var noiseTexture: texture_2d<f32>;
@group(1) @binding(6) var<uniform> terrainParams: TerrainParams;
@group(1) @binding(7) var armArray: texture_2d_array<f32>;
@group(1) @binding(8) var heightArray: texture_2d_array<f32>;
// The weights of the palette ids in `splatMap`, slot for slot. Same
// dimensions and texels: the pair is one logical map (generateSplatMap).
@group(1) @binding(9) var splatMapExt: texture_2d<f32>;
// The chunk's water map (WaterMapTextures): (level, terrain height, coverage,
// _) relative to terrainParams.water.x, and weights over the water palette.
@group(1) @binding(10) var waterSurface: texture_2d<f32>;
@group(1) @binding(11) var waterTypes: texture_2d<f32>;
@group(1) @binding(12) var<uniform> waves: Waves;
// The swash field (ShoreField): seconds a wave takes to get to the nearest
// water it reaches, and its strength there.
@group(1) @binding(13) var swashMap: texture_2d<f32>;
// The chunk's stream map (StreamMap), one texel per LOD-0 sample: r how much
// is stream, g how wet the banks are.
@group(1) @binding(15) var streamMap: texture_2d<f32>;
@group(2) @binding(0) var<storage, read> lighting : LightingUniforms;
@group(3) @binding(0) var cloudShadowMap: texture_2d<f32>;
@group(3) @binding(1) var cloudShadowSampler: sampler;
@group(3) @binding(2) var<uniform> cloudShadowParams: CloudShadowParams;
@group(3) @binding(3) var shadowAtlas: texture_depth_2d;
@group(3) @binding(4) var shadowSampler: sampler_comparison;
@group(3) @binding(5) var<uniform> directionalShadowParams: DirectionalShadowParams;
@group(3) @binding(6) var<uniform> spotLightShadowParams: SpotLightShadowParams;
// Sky IBL — the same bindings standard.wgsl declares, since terrain now runs
// the same shading. TerrainPass opts its EnvironmentUniforms into populating them.
@group(3) @binding(7) var iblIrradianceMap: texture_cube<f32>;
@group(3) @binding(8) var iblSpecularMap: texture_cube<f32>;
@group(3) @binding(9) var iblBrdfLut: texture_2d<f32>;
@group(3) @binding(10) var iblSampler: sampler;
@group(3) @binding(11) var<uniform> iblParams: IblParams;
@group(3) @binding(12) var causticsMap: texture_2d<f32>;
@group(3) @binding(13) var causticsSampler: sampler;
@group(3) @binding(14) var<uniform> caustics: CausticsParams;

// Splat weight below which a layer is skipped outright, saving its whole block
// of texture samples. One 8-bit quantisation step is 1/255 = 0.0039, so this is
// the smallest weight the splat can even express.
const WEIGHT_EPSILON: f32 = 0.004;

// Weight at which a layer earns its full say in the blend; between the epsilon
// and this it fades in.
//
// Without the fade the skip above is a *cliff*, and the height-aware combine
// makes that cliff enormous. Contribution is not proportional to weight: once a
// layer is active its score is weight + (height - 0.5), and the height term
// spans ±0.5 — far more than a small weight. So a layer carrying 0.4% of the
// splat still clears the cutoff wherever its relief is high and walks off with
// 20-40% of the fragment, and because it also joins blendWeightSum it drags
// every other layer's share down with it. Crossing 0.004 therefore jumped the
// blend discontinuously, and the contour where a smooth weight field crosses
// that threshold drew a hard-edged region across the terrain: a pale material
// with almost no business being there, veiling the ground inside its own
// iso-line. Fading from the epsilon means the faded-in and skipped cases meet at
// exactly zero, so the seam closes.
//
// Raise it if materials still bleed in where the splat barely places them; lower
// it if genuine transitions start to look thin.
const WEIGHT_FADE_END: f32 = 0.05;

// The no-tile seam. A region's fraction f runs 0 to 1 from tap A's region to
// tap B's. Only fragments with f within NO_TILE_BAND + NO_TILE_EDGE_SHIFT of
// 0.5 read both taps. The rest read one tap: A below the band, B above it. So
// 2 × (band + shift) of the ground pays for the second tap, 20% at these values.
//
// NO_TILE_BAND is the half-width of the crossfade. NO_TILE_EDGE_SHIFT is how far
// the taller tap (the brighter one on a side face) pushes the crossfade toward
// itself, so the seam follows the texture's relief and not a straight contour of
// the region field. Raise either if seams show. Each 0.05 adds 10% of the ground
// to the two-tap band.
const NO_TILE_BAND: f32 = 0.05;
const NO_TILE_EDGE_SHIFT: f32 = 0.05;

// Parallax-occlusion march step counts. The count scales with view angle:
// MIN steps head-on (the ray barely moves across UV) up to MAX at grazing
// (where it sweeps far and would stair-step through thin ridges without them).
const POM_MIN_STEPS: f32 = ${ POM_MIN_STEPS };
const POM_MAX_STEPS: f32 = ${ POM_MAX_STEPS };

// Binary-search bisections that refine the bracketed crossing after the linear
// march (relief mapping). Each halves the depth error, so 6 turns the coarsest
// 8-step march into 8·2^6 = 512 effective depth levels — banding gone for six
// extra taps, far cheaper than a linear march fine enough to match.
const POM_REFINE_STEPS: i32 = ${ POM_REFINE_STEPS };

// Grazing floor for the view ray's z (= N·V). The march travel is
// viewTS.xy / viewTS.z, which runs away as the surface turns edge-on: a screen
// pixel then covers a huge texture swath and adjacent pixels march to unrelated
// intersections — the grazing "heat-mirage" smear. Flooring z caps that travel
// uniformly. It trades away literal-correct parallax at extreme grazing (which
// smears anyway) for a stable, shallow offset there. Higher ⇒ less smear, but
// the relief flattens sooner as you tilt toward the horizon. This is the right
// lever for grazing smear: capping travel does not draw the N·V contour rings
// that fading depth by orientation does.
const POM_MIN_VIEW_Z: f32 = 0.6;

// Fewest linear march steps, however few pixels the ray crosses. Two brackets
// the crossing for the bisections to refine.
const POM_FLOOR_STEPS: f32 = 2.0;

// Materials the palette can name. Must match MAX_SPLAT_LAYERS (ClimateQueries)
// and the `layers` array above (4 vec4f each). Raising it costs nothing per
// fragment: a fragment visits only the materials its splat texels name.
const SPLAT_SLOTS: u32 = 16u;

// Most materials one fragment blends: its strongest. See TerrainQuality.
const TERRAIN_MAX_LAYERS: u32 = ${ TERRAIN_MAX_LAYERS };

// Materials one splat texel keeps, as ids in `splatMap` and their weights in
// `splatMapExt`, strongest first (SPLAT_TEXEL_LAYERS in ClimateQueries).
const SPLAT_TEXEL_LAYERS: i32 = 4;

// The materials a fragment blends: up to TERRAIN_MAX_LAYERS palette slots,
// strongest first, and their weights, which sum to 1.
struct TerrainBlend {
  count   : u32,
  slots   : array<u32, TERRAIN_MAX_LAYERS>,
  weights : array<f32, TERRAIN_MAX_LAYERS>,
}

// Most distinct materials four splat texels can name between them.
const SPLAT_GATHER: u32 = 16u;

// The strongest TERRAIN_MAX_LAYERS materials at `uv`.
//
// The texels hold ids, which do not filter, so the four texels around `uv` are
// loaded and each adds its weights to the ids it names. That sums to what a
// bilinear sample of a weight channel per material gave, placed the way the
// linear sampler placed them, with texel centres at (i + 0.5) / size. Only the
// ids present are ranked, so the cost does not grow with the palette.
//
// The cap subtracts the first dropped weight from every kept one. Where a
// dropped material overtakes the weakest kept one, the two are equal, so the
// kept one has faded to exactly 0 as it leaves. No seam is drawn there.
fn terrainWeights(uv: vec2f) -> TerrainBlend {
  let size = vec2i(textureDimensions(splatMap));
  let p = uv * vec2f(size) - 0.5;
  let base = floor(p);
  let f = p - base;

  // The distinct ids the four texels name, and each one's summed weight.
  var ids = array<u32, SPLAT_GATHER>();
  var weights = array<f32, SPLAT_GATHER>();
  var found = 0u;
  for (var corner = 0; corner < 4; corner++) {
    let o = vec2i(corner & 1, corner >> 1);
    let texel = clamp(vec2i(base) + o, vec2i(0), size - 1);
    let share = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
    let texelIds = textureLoad(splatMap, texel, 0);
    let texelWeights = textureLoad(splatMapExt, texel, 0);
    for (var slot = 0; slot < SPLAT_TEXEL_LAYERS; slot++) {
      let weight = texelWeights[slot] * share;
      let id = u32(round(texelIds[slot] * 255.0));
      if (weight <= 0.0 || id >= SPLAT_SLOTS) {
        continue;
      }
      var entry = 0u;
      while (entry < found && ids[entry] != id) {
        entry++;
      }
      if (entry == found) {
        ids[entry] = id;
        found++;
      }
      weights[entry] += weight;
    }
  }

  // The strongest TERRAIN_MAX_LAYERS, then the first one dropped. Ties go to
  // the lower id. A taken entry's weight is set below 0 so it is not taken
  // again.
  var blend: TerrainBlend;
  blend.count = 0u;
  var firstDropped = 0.0;
  for (var rank = 0u; rank <= TERRAIN_MAX_LAYERS; rank++) {
    var best = SPLAT_GATHER;
    for (var e = 0u; e < found; e++) {
      if (weights[e] < 0.0) {
        continue;
      }
      if (best == SPLAT_GATHER || weights[e] > weights[best] ||
          (weights[e] == weights[best] && ids[e] < ids[best])) {
        best = e;
      }
    }
    if (best == SPLAT_GATHER) {
      break;
    }
    if (rank < TERRAIN_MAX_LAYERS) {
      blend.slots[rank] = ids[best];
      blend.weights[rank] = weights[best];
      blend.count = rank + 1u;
    } else {
      firstDropped = weights[best];
    }
    weights[best] = -1.0;
  }

  var keptSum = 0.0;
  for (var k = 0u; k < blend.count; k++) {
    keptSum += blend.weights[k] - firstDropped;
  }
  // Every kept weight equals the first dropped one only where that many
  // materials meet in equal parts. There the plain weights stand in.
  let subtract = select(0.0, firstDropped, keptSum > 1e-4);
  var sum = 0.0;
  for (var k = 0u; k < blend.count; k++) {
    blend.weights[k] = max(blend.weights[k] - subtract, 0.0);
    sum += blend.weights[k];
  }
  let invSum = 1.0 / max(sum, 1e-6);
  for (var k = 0u; k < blend.count; k++) {
    blend.weights[k] *= invSum;
  }
  return blend;
}

fn getLayer(slot: u32) -> TerrainLayer {
  let a = terrainParams.layers[slot * 4u];
  let b = terrainParams.layers[slot * 4u + 1u];
  let c = terrainParams.layers[slot * 4u + 2u];
  let d = terrainParams.layers[slot * 4u + 3u];
  return TerrainLayer(a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w, c.x, c.y, c.z, d.x, d.y);
}

// Decodes a normal map sample from [0,1] to [-1,1] and resolves its green-
// channel convention.
//
// Our tangent frame's Y is dP/dv, and v runs *down* the image (WebGPU samples
// with the origin top-left; see MeshGenerator, where v grows as world -Z). A
// DirectX map encodes green the same way, so it needs no correction. An OpenGL
// map (Poly Haven, Blender) encodes green as *up* the image and must be
// inverted — otherwise its bumps light as though they were dents.
fn decodeNormal(sample: vec3f, ySign: f32) -> vec3f {
  let n = sample * 2.0 - 1.0;
  return vec3f(n.x, n.y * ySign, n.z);
}

// One tap of the layer's height, as *depth* into the volume: 1 at the top
// surface (the polygon), 0 at the deepest crevice. POM references the top and
// only ever carves inward — all a heightmap on a flat face can honestly show —
// so the ray starts at depth 0 and marches down until the surface rises to meet
// it. Grad-sampled so it stays valid in the weight-gated, non-uniform loop.
fn sampleDepth(uv: vec2f, arrayIndex: i32, ddx: vec2f, ddy: vec2f) -> f32 {
  return 1.0 - textureSampleGrad(
    heightArray, seamlessSampler, uv, arrayIndex, ddx, ddy
  ).r;
}

// Parallax occlusion mapping: march the view ray through the layer's height
// volume and return the UV where it first crosses the surface. Unlike the
// single-step offset it self-occludes — near relief hides far relief — which is
// what lets it hold at the grazing angles that make single-step swim.
//
// `viewTS` is the tangent-space surface→eye direction; `amplitude` is the
// volume's depth in this layer's tile UV (heightScale, already faded by
// distance); `startDepth` is how far into the volume, 0 to 1, the surface the
// ray enters through already lies. Called once per no-tile tap, so the marched depth tracks the
// texture region actually shown at this fragment.
//
// Returns vec3f: the displaced UV in .xy, and the surface *height* (1 = peak) at
// the hit in .z — a free byproduct of the march that the height-aware layer
// blend downstream needs, so it costs no extra tap.
fn parallaxOcclusion(
  startUV: vec2f,
  arrayIndex: i32,
  ddx: vec2f,
  ddy: vec2f,
  viewTS: vec3f,
  amplitude: f32,
  startDepth: f32
) -> vec3f {
  // Distant fragments (parallaxFade → 0) carry no relief — skip the whole march,
  // but still report the height at the undisplaced UV for the blend. The tier
  // that compiles parallax out takes the same exit for every fragment, which is
  // why the height sample sits on this side of it.
  if (!HAS_TERRAIN_PARALLAX || amplitude < 1e-4) {
    let h = textureSampleGrad(
      heightArray, seamlessSampler, startUV, arrayIndex, ddx, ddy
    ).r;
    return vec3f(startUV, h);
  }

  // Floor the view ray's z well above 0. The march travel is viewTS.xy/viewZ,
  // which runs away as the surface turns edge-on; there a screen pixel covers a
  // huge swath of texture and adjacent pixels march to unrelated intersections —
  // the grazing "heat-mirage" smear. Flooring z caps that travel uniformly,
  // which tames the smear *without* modulating depth by orientation (that draws
  // N·V contour rings on curved grazing surfaces). The relief just eases toward
  // a shallow offset as the surface goes edge-on, which is invisible anyway.
  let viewZ = max(viewTS.z, POM_MIN_VIEW_Z);
  let angleSteps = mix(POM_MAX_STEPS, POM_MIN_STEPS, clamp(viewZ, 0.0, 1.0));
  // No more steps than the pixels the ray crosses on screen. A step shorter
  // than a pixel finds nothing a longer one misses, and the bisections after
  // the march refine the depth regardless. So a distant fragment, or one seen
  // head-on, takes a few steps where it used to take the full count.
  let travelUV = length(viewTS.xy) / viewZ * amplitude;
  let pixelUV = max(max(length(ddx), length(ddy)), 1e-6);
  let numLayers = clamp(ceil(travelUV / pixelUV), POM_FLOOR_STEPS, angleSteps);
  let layerDepth = 1.0 / numLayers;
  // Total UV the ray sweeps across the full depth of the volume, and the step.
  let deltaUV = (viewTS.xy / viewZ) * amplitude * layerDepth;

  var currentUV = startUV;
  var currentLayerDepth = startDepth;
  var currentDepth = sampleDepth(currentUV, arrayIndex, ddx, ddy);

  // Linear march down the ray until the sampled surface is above the ray depth.
  // This only *brackets* the crossing — the true intersection lies in the last
  // step, between prevUV (ray still above surface) and currentUV (ray now
  // below). The fixed MAX bound is a safety cap; the break fires after
  // `numLayers` steps, when currentLayerDepth reaches 1.0 ≥ any depth.
  for (var s = 0; s < i32(POM_MAX_STEPS); s++) {
    if (currentLayerDepth >= currentDepth) {
      break;
    }
    currentUV -= deltaUV;
    currentDepth = sampleDepth(currentUV, arrayIndex, ddx, ddy);
    currentLayerDepth += layerDepth;
  }

  // Binary-search the bracketed step for the intersection (relief mapping,
  // Policarpo 2005). Linear interpolation across the step assumes the surface is
  // a straight ramp between the two samples, which terraces on curved or steep
  // relief — the banding. Bisection instead re-samples the heightfield each
  // halving, converging on the real surface: POM_REFINE_STEPS doublings turn
  // numLayers depth bands into numLayers·2^REFINE, enough to erase them.
  var uvAbove = currentUV + deltaUV;              // ray above surface
  var uvBelow = currentUV;                        // ray below surface
  var depthAbove = currentLayerDepth - layerDepth;
  var depthBelow = currentLayerDepth;
  for (var b = 0; b < POM_REFINE_STEPS; b++) {
    let uvMid = 0.5 * (uvAbove + uvBelow);
    let depthMid = 0.5 * (depthAbove + depthBelow);
    if (depthMid >= sampleDepth(uvMid, arrayIndex, ddx, ddy)) {
      uvBelow = uvMid;
      depthBelow = depthMid;
    } else {
      uvAbove = uvMid;
      depthAbove = depthMid;
    }
  }
  // The bracket is tight after the bisections, so its midpoint is the hit UV and
  // its mid-depth converts back to a height (1 - depth) with no further tap.
  let uvHit = 0.5 * (uvAbove + uvBelow);
  let heightHit = 1.0 - 0.5 * (depthAbove + depthBelow);
  return vec3f(uvHit, heightHit);
}

// The wet band. Water fills the gaps between grains, so ground the waves reach
// is damp: its albedo falls to WET_DARKEN and its roughness eases WET_GLOSS of
// the way toward WET_ROUGHNESS. The waves reach the swash's highest runup, or
// WAVE_WET_SHARE of the water's significant height where there is no swash,
// plus WET_CAPILLARY that the ground draws up, fading out over WET_FADE. Where
// the swash has just drained, the ground is soaked: a sheen at FILM_ROUGHNESS
// that sinks in by e every SHEEN_SECONDS, and a further SOAK_DARKEN that dries
// by e every SOAK_SECONDS, so the sand lightens back to damp behind the
// backwash. Steep ground drains fast, so the band thins from WET_FLAT_SLOPE to
// WET_STEEP_SLOPE (cosines of 20° and 40°) down to the capillary line.
const WET_DARKEN: f32 = 0.75;
const WET_ROUGHNESS: f32 = 0.35;
const WET_GLOSS: f32 = 0.3;
const WAVE_WET_SHARE: f32 = 0.2;
const WET_CAPILLARY: f32 = 0.15;
const WET_FADE: f32 = 0.3;
// Lapping water (a lake's) draws its capillary rise and fade at this share of
// the sea's: its banks are not soaked by surf, so the damp band stays narrow.
const LAKE_WET_SHARE: f32 = 0.4;
const FILM_ROUGHNESS: f32 = 0.08;
const SHEEN_SECONDS: f32 = 1.0;
const SOAK_DARKEN: f32 = 0.7;
const SOAK_SECONDS: f32 = 3.0;
// Ground a stream wets is soaked through, not just damp: its damp also soaks
// it by this share, glosses it toward the film by STREAM_SHEEN and darkens
// it on top by STREAM_DARKEN.
const STREAM_SOAK: f32 = 1.0;
const STREAM_SHEEN: f32 = 0.6;
const STREAM_DARKEN: f32 = 0.7;
const WET_FLAT_SLOPE: f32 = 0.94;
const WET_STEEP_SLOPE: f32 = 0.766;
// Under water, light reaching the bed has crossed the water: the sun along its
// refracted path, the sky along slant paths WATER_SKY_PATH × the depth. The
// bed is soaked over its first BED_SOAK_DEPTH metres and loses its specular:
// the surface above gives the water's reflections.
const AIR_TO_WATER: f32 = 0.75;
const WATER_SKY_PATH: f32 = 1.2;
const BED_SOAK_DEPTH: f32 = 0.05;

struct TerrainWater {
  // 0..1: how damp the ground is; 1 under water.
  damp : f32,
  // 0..1: the sheen and the soaking the swash leaves; 1 under it.
  sheen : f32,
  soak : f32,
  // 0..1: how far the ground is under water, for dropping its specular.
  submerged : f32,
  // What reaches the bed of the sun and of the sky.
  sunPassed : vec3f,
  skyPassed : vec3f,
}

// The first directional light's cosine to `up`, both in view space.
fn sunCosine(up: vec3f) -> f32 {
  for (var i: u32 = 0u; i < lighting.numLights; i++) {
    let light = lighting.lights[i];
    if (light.lightType == 1.0) {
      return saturate(dot(-light.positionOrDirection, up));
    }
  }
  return 1.0;
}

// How damp the banks of a stream leave the ground at `uv`. The stream map
// already holds how far above the water the banks stay wet. Read in the vertex
// stage: the map has one texel per LOD-0 vertex, and the fragment stage has no
// texture slot to spare.
fn sampleStreamDamp(uv: vec2f) -> f32 {
  return sampleStream(uv).g;
}

// Stream coverage in .r and bank wetness in .g at `uv`.
fn sampleStream(uv: vec2f) -> vec2f {
  let size = vec2f(textureDimensions(streamMap));
  let suv = (uv * (size - 1.0) + 0.5) / size;
  return textureSampleLevel(streamMap, splatSampler, suv, 0.0).rg;
}

// The chunk's water at a fragment `height` metres up in the chunk's space, at
// `uv` across it, on ground whose world normal rises `rise`, `distance`
// metres from the camera.
fn terrainWater(uv: vec2f, height: f32, rise: f32, distance: f32, damp: f32) -> TerrainWater {
  var out: TerrainWater;
  out.damp = 0.0;
  out.sheen = 0.0;
  out.soak = 0.0;
  out.submerged = 0.0;
  out.sunPassed = vec3f(1.0);
  out.skyPassed = vec3f(1.0);
  out.damp = damp;
  out.soak = damp * STREAM_SOAK;
  out.sheen = damp * STREAM_SHEEN;
  let texels = terrainParams.water.y;
  if (texels <= 0.0) {
    return out;
  }
  let suv = (uv * (texels - 1.0) + 0.5) / texels;
  let surface = textureSampleLevel(waterSurface, splatSampler, suv, 0.0);
  let coverage = surface.b;
  if (coverage <= 0.0) {
    return out;
  }
  let raw = textureSampleLevel(waterTypes, splatSampler, suv, 0.0);
  let total = raw.x + raw.y + raw.z + raw.w;
  let weights = select(vec4f(1.0, 0.0, 0.0, 0.0), raw / total, total > 1e-4);
  let above = height - (terrainParams.water.x + surface.r);

  var extinction = vec3f(0.0);
  var variance = 0.0;
  for (var i: u32 = 0u; i < 4u; i++) {
    let e = terrainParams.waterExtinction[i];
    extinction += (e.rgb + vec3f(e.a)) * weights[i];
  }
  for (var c: i32 = 0; c < CASCADES; c++) {
    let rms = waves.cascade[c].y * dot(waves.cascadeTypes[c], weights);
    variance += rms * rms;
  }

  // Chunk-local xz from the uv (+u is +x, +v is −z), then from the wave origin.
  let span = 1.0 / terrainParams.uvPerMetre;
  let rest = terrainParams.water.zw - waves.origin.xy + vec2f(uv.x - 0.5, 0.5 - uv.y) * span;
  let field = textureSampleLevel(swashMap, splatSampler, shoreFieldUV(rest), 0.0).xy;
  let swash = waterSwash(field, rest, weights);

  let strength = waves.swash.y * coverage;
  let gentle = smoothstep(WET_STEEP_SLOPE, WET_FLAT_SLOPE, rise);
  let waveReach = max(WAVE_WET_SHARE * 4.0 * sqrt(variance), swash.highest);
  let wet = mix(1.0, LAKE_WET_SHARE, saturate(dot(waves.lakeTypes, weights)));
  let reach = WET_CAPILLARY * wet + gentle * waveReach;
  out.damp = max(out.damp, (1.0 - smoothstep(reach, reach + WET_FADE * wet, above)) * strength);
  if (swash.runup > 0.0) {
    let drained = swashDrained(swash, above);
    out.sheen = max(out.sheen, exp(-drained / SHEEN_SECONDS) * gentle * strength);
    out.soak = max(out.soak, exp(-drained / SOAK_SECONDS) * gentle * strength);
  }

  let depth = max(-above, 0.0);
  out.submerged = saturate(depth / BED_SOAK_DEPTH) * coverage;
  out.soak = max(out.soak, out.submerged);
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let sunAir = sunCosine(up);
  let sunWater = sqrt(1.0 - AIR_TO_WATER * AIR_TO_WATER * (1.0 - sunAir * sunAir));
  let typeWeight = dot(waves.cascadeTypes[CAUSTIC_CASCADE], weights);
  let focus = causticLight(cascadeUV(CAUSTIC_CASCADE, rest), depth, distance, typeWeight);
  out.sunPassed = mix(vec3f(1.0), exp(-extinction * depth / sunWater) * focus, coverage);
  out.skyPassed = mix(vec3f(1.0), exp(-extinction * depth * WATER_SKY_PATH), coverage);
  return out;
}

// Metres a base vertex under the patch drops, so the patch's carved surface
// shows above it. Must exceed the deepest relief any material carves.
const PATCH_SINK: f32 = 4.0;

// Strictly inside the patch: its edge vertices stay put, so the base triangles
// sloping down from them stay below the patch's undisplaced border.
fn underPatch(p: vec3f) -> bool {
  let r = terrainParams.patchRect;
  let e = 0.01;
  return r.z > r.x && p.x > r.x + e && p.x < r.z - e && p.z > r.y + e && p.z < r.w - e;
}

@vertex
fn vs(input: VertexInput) -> VertexOutput {
  var output : VertexOutput;
  var position = input.position.xyz;
  if (underPatch(position)) {
    position.y -= PATCH_SINK;
  }
  var mvPosition = vec4<f32>(position, 1.0);
  mvPosition = uniforms.modelViewMatrix * mvPosition;
  let clip = uniforms.projMatrix * mvPosition;
  output.Position = motionJitter(clip);
  output.motionClip = clip;
  output.motionPreviousClip = motionPreviousClip((uniforms.previousModelViewMatrix * vec4f(position, 1.0)).xyz);
  output.viewPosition = mvPosition.xyz;
  output.fragUV = input.uv;
  output.normal = uniforms.normalMatrix * input.normal;
  output.objectNormal = input.normal;
  output.objectHeight = input.position.y;
  output.reliefDepth = 0.0;
  output.surfaceOffset = vec3f(0.0);
  output.streamDamp = sampleStreamDamp(input.uv);
  return output;
}

#include "./shader-lib/terrain-patch.vert.wgsl"

@fragment
fn fs(
  @location(0) fragUV: vec2f,
  @location(1) normal: vec3f,
  @location(2) viewPosition: vec3f,
  @location(3) objectNormal: vec3f,
  @location(4) objectHeight: f32,
  @location(5) reliefDepth: f32,
  @location(6) surfaceOffset: vec3f,
  @location(7) motionClip: vec4f,
  @location(8) motionPreviousClip: vec4f,
  @location(9) streamDamp: f32,
  @builtin(position) fragCoord: vec4f
) -> SceneFragment {
  sceneMotion = motionVector(motionClip, motionPreviousClip);
  // The horizon ring draws the pixels a fading chunk leaves.
  if (HAS_TERRAIN_FADE) {
    if (fadePattern(fragCoord.xy) >= terrainParams.fade) {
      discard;
    }
  }

  // --- Uniform control flow: everything needing implicit derivatives ---------
  //
  // Below, layers are skipped by weight, which is non-uniform control flow —
  // where WGSL forbids textureSample and dpdx/dpdy. So every derivative and the
  // no-tile offsets are computed once, here, and the per-layer samples use
  // textureSampleGrad with explicit gradients.
  //
  // The gradients are of the *unscaled* UV; a layer scales them by its own
  // uvScale, which is exact because scaling UV by k scales its derivative by k.
  let duvdx = dpdx(fragUV);
  let duvdy = dpdy(fragUV);

  // The strongest TERRAIN_MAX_LAYERS materials and their weights. A `var` so
  // the loop below can index it at run time.
  var blend = terrainWeights(fragUV);

  // Detail is deleted by mipping at distance anyway — fade it out deliberately
  // so what remains is the macro normal rather than mip-averaged grey.
  let viewDistance = length(viewPosition);
  let detailFade = 1.0 - smoothstep(
    terrainParams.detailFadeStart,
    terrainParams.detailFadeEnd,
    viewDistance
  );
  // The march's own, much shorter fade. Selected rather than computed alone,
  // because the tier without parallax sets both distances to 0.
  let parallaxFade = select(
    0.0,
    1.0 - smoothstep(PARALLAX_FADE_START, PARALLAX_FADE_END, viewDistance),
    HAS_TERRAIN_PARALLAX
  );

  // Stable tangent frame for the parallax march. Unlike an arbitrary mesh, the
  // terrain's UV is an affine map of world XZ — U runs along world +X, V along
  // world -Z (see MeshGenerator) — so its tangent frame is *known*, not
  // something to reconstruct from screen-space derivatives. Rebuilding it from
  // dpdx/dpdy (as perturbNormal does for shading) yields a slightly different,
  // non-orthonormal basis every frame; the march integrates that view-dependent
  // wobble into an apparent depth that shifts as the camera turns — the ground
  // undulating and swelling under rotation. Building it from the fixed UV axes
  // instead gives an orthonormal frame that only *rotates* with the camera, so a
  // point's relief stays put and rotation reads as honest motion parallax.
  //
  // viewTS is the surface→eye direction in that frame: the march walks its xy
  // across UV per unit depth (viewTS.xy / viewTS.z), taking more steps as z
  // shrinks toward grazing. parallaxFade fades the relief out with distance,
  // past which it is smaller than a pixel and the march would only alias.
  let parallaxN = normalize(normal);
  // World +X (the +U axis) carried into view space, then Gram-Schmidt'd into the
  // surface tangent plane so T ⟂ N. normalMatrix carries a direction correctly
  // for the rigid, uniformly-scaled chunk transform (normalize absorbs scale).
  let uAxisView = uniforms.normalMatrix * vec3f(1.0, 0.0, 0.0);
  var tRaw = uAxisView - parallaxN * dot(parallaxN, uAxisView);
  // Degenerate when the face points along world X (a chunk skirt): +X is then
  // parallel to N and the projection vanishes. Fall back to the +Z axis, which
  // cannot also be parallel to N. The frame is then rotated relative to UV, but
  // these faces are hidden edge skirts — this only has to stay finite, not exact.
  if (dot(tRaw, tRaw) < 1e-6) {
    let zAxisView = uniforms.normalMatrix * vec3f(0.0, 0.0, 1.0);
    tRaw = zAxisView - parallaxN * dot(parallaxN, zAxisView);
  }
  let parallaxT = normalize(tRaw);
  // +V runs along world -Z; cross(N, T) yields that direction and is orthonormal.
  let parallaxB = cross(parallaxN, parallaxT);
  // View-space eye is the origin, so the surface→eye direction is -viewPosition.
  // (Named distinctly from the lighting include's own `viewDir` below.)
  let surfaceViewPosition = viewPosition + surfaceOffset;
  let parallaxViewDir = -normalize(surfaceViewPosition);
  let viewTS = vec3f(
    dot(parallaxViewDir, parallaxT),
    dot(parallaxViewDir, parallaxB),
    dot(parallaxViewDir, parallaxN)
  );

  // ── Biplanar projection ────────────────────────────────────────────────────
  //
  // The terrain's UV is an affine map of world XZ, so a face at slope theta has
  // its texels stretched by 1/cos(theta): 1.4x at 45 degrees, 5.8x at 80, 19x at
  // 87. Nothing was ever steep enough for that to show until the terrain grew
  // terrace risers, and on a vertical face it is worse than stretching — the UV
  // does not change at all going up the face, so the texture runs in stripes.
  //
  // The fix is to sample a second projection whose axes lie *in* the face. A
  // general surface needs three planes; a heightfield needs two, because its
  // normal never points downward (see MeshGenerator, where ny is a positive
  // constant), so one of the three is unreachable and the remaining choice is
  // only which of the two side planes to use.
  let nWorld = normalize(objectNormal);
  let sideWeight = select(
    smoothstep(BIPLANAR_START, BIPLANAR_END, 1.0 - abs(nWorld.y)),
    0.0,
    terrainParams.uvPerMetre <= 0.0
  );

  // Which side plane: the face runs along whichever horizontal axis its normal
  // is *least* aligned with. U takes that axis from the existing UV, so the two
  // projections share their horizontal tiling and agree where they cross over.
  let useZAxis = abs(nWorld.x) > abs(nWorld.z);
  // Which way that axis points. The frame below takes V as cross(N, U), and V
  // has to be world *up*, because that is what the UV's second coordinate
  // measures. cross(N, U).y is the normal's own component along the chosen
  // axis, so on faces pointing down -X or -Z it lands on -Y: the frame comes
  // out mirrored, the map's green channel reads inverted, and every bump on
  // half the compass lights as a dent. Flipping the axis with the facing keeps
  // the frame honest; the cost is a mirrored U, invisible on rock. Safe to flip
  // discontinuously because the locus where the chosen component crosses zero
  // forces the other one to zero too (it is the smaller), which is level ground
  // — sideWeight is already 0 there.
  let sideFlip = select(-1.0, 1.0, select(nWorld.z, nWorld.x, useZAxis) > 0.0);
  let heightUV = objectHeight * terrainParams.uvPerMetre;
  let sideUV = vec2f(sideFlip * select(fragUV.x, fragUV.y, useZAxis), heightUV);
  let sideChunkUV = vec2f(
    sideFlip * select(terrainParams.chunkUV.x, terrainParams.chunkUV.y, useZAxis),
    0.0
  );
  // Selected from derivatives already taken, never differentiated *after* the
  // select: the choice flips where |nx| equals |nz|, and a derivative across
  // that flip is a spike that picks a mip from nowhere.
  let dhdx = dpdx(heightUV);
  let dhdy = dpdy(heightUV);
  let sideDuvdx = vec2f(sideFlip * select(duvdx.x, duvdx.y, useZAxis), dhdx);
  let sideDuvdy = vec2f(sideFlip * select(duvdy.x, duvdy.y, useZAxis), dhdy);

  // The side frame's own tangent, carried into view space and squared up
  // against the surface normal. A normal map is read in the frame of the UV
  // that sampled it, so a side-projected normal has to be turned into the
  // planar frame the lighting below works in, or a cliff lights as though its
  // bumps ran sideways. Both frames share N, so the difference is one rotation
  // about it, and these two dot products are its cosine and sine.
  let sideAxisWorld =
    sideFlip * select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, -1.0), useZAxis);
  var sideTRaw = uniforms.normalMatrix * sideAxisWorld;
  sideTRaw = sideTRaw - parallaxN * dot(parallaxN, sideTRaw);
  // Degenerate only where the chosen axis is the normal, which the choice above
  // already avoids; this keeps it finite on a skirt face regardless.
  let sideT = select(
    parallaxT,
    normalize(sideTRaw),
    dot(sideTRaw, sideTRaw) > 1e-6
  );
  let sideCos = dot(parallaxT, sideT);
  let sideSin = dot(parallaxB, sideT);

  // Per-layer results, combined *after* the loop by a height-aware blend rather
  // than a straight splat-weighted sum. Gathering first is what lets the blend
  // compare every active layer's surface height at once, so the taller material
  // wins locally — rock peaks poking through grass along their own silhouette —
  // instead of the two crossfading uniformly across the transition.
  var layerColors = array<vec3f, TERRAIN_MAX_LAYERS>();
  var layerNormals = array<vec3f, TERRAIN_MAX_LAYERS>();
  var layerRoughness = array<f32, TERRAIN_MAX_LAYERS>();
  var layerOcclusion = array<f32, TERRAIN_MAX_LAYERS>();
  var layerScores = array<f32, TERRAIN_MAX_LAYERS>();
  // 1 for a slot the splat selected, 0 otherwise. A separate flag rather than a
  // negative sentinel in layerScores, because the score below is *legitimately*
  // negative: it is weight + (height - 0.5), so a low-weight layer sitting in a
  // crevice scores down to -0.5. Testing `score < 0` for "inactive" therefore
  // culled real layers, and culled them abruptly along the score = 0 contour —
  // an edge of its own, on top of the blendDepth one.
  var layerActive = array<f32, TERRAIN_MAX_LAYERS>();
  // Ramp from the skip threshold to full participation; see WEIGHT_FADE_END.
  var layerWeightFade = array<f32, TERRAIN_MAX_LAYERS>();
  // Running splat-weighted mean of the active layers' blendDepths. See the
  // combine below for why the width cannot be taken from the winner alone.
  var blendDepthSum = 0.0;
  var blendDepthWeight = 0.0;
  var maxScore = -1e9;

  // Per-layer results are kept by `rank`. `layerSlot` is the palette slot.
  for (var rank = 0u; rank < blend.count; rank++) {
    let layerSlot = blend.slots[rank];
    let weight = blend.weights[rank];
    if (weight < WEIGHT_EPSILON) {
      continue;
    }

    layerWeightFade[rank] = smoothstep(WEIGHT_EPSILON, WEIGHT_FADE_END, weight);

    let layer = getLayer(layerSlot);
    // Weighted by the splat rather than by the blend contribution: the
    // contribution depends on the cutoff, which depends on this average, so
    // that would be circular. The splat weight is also the honest measure of
    // "how much of this material is here", and it varies smoothly (bilinear
    // filtering), which is what keeps the resulting width free of creases.
    blendDepthSum += weight * layer.blendDepth;
    blendDepthWeight += weight;
    let arrayIndex = i32(layer.layerIndex);
    let scaledUV = fragUV * layer.uvScale;
    let ddx = duvdx * layer.uvScale;
    let ddy = duvdy * layer.uvScale;

    // A smooth low-frequency field picks which of 8 offset pairs this region
    // uses. Two things about it are load-bearing:
    //
    // The field must be *smooth*. The index is a floor(), so a white-noise
    // source would change it every texel, chopping the surface into tiny
    // patches sampled from unrelated parts of the texture — a warbling mess.
    //
    // It is sampled off `scaledUV`, so its scale tracks the layer's tiling
    // rather than the world. A region has to stay large relative to one texture
    // tile: keyed to a fixed world size instead, a material with a big tile
    // (low uvScale) gets many offset changes inside a single tile and every one
    // of them is a visible seam. Scaling with the tile keeps the technique
    // correct from uvScale 1 to 25, and quietly turns it off (one region per
    // chunk) when the texture is so stretched there is no repeat to hide.
    let noiseUV = (fragUV + terrainParams.chunkUV) * layer.uvScale * terrainParams.noiseScale;
    let noiseDdx = ddx * terrainParams.noiseScale;
    let noiseDdy = ddy * terrainParams.noiseScale;
    let k = textureSampleGrad(
      noiseTexture, seamlessSampler, noiseUV, noiseDdx, noiseDdy
    ).x;
    let index = k * 8.0;
    let i = floor(index);
    let f = fract(index);
    let offa = sin(vec2f(3.0, 7.0) * (i + 0.0));
    let offb = sin(vec2f(3.0, 7.0) * (i + 1.0));

    // Parallax occlusion, applied *per no-tile tap*. The blend below relocates
    // the visible texture by offa/offb, so the relief actually shown is the
    // heightfield at those offset positions — marching a single ray at scaledUV
    // would displace each tap by relief that isn't its own, which warbles. So
    // each tap marches its own height volume; the blend then mixes two self-
    // consistent parallax samples.
    // Faded out as the side projection takes over. The march is at its most
    // expensive on a steep face — its step count rises toward grazing — and its
    // result is about to be mixed away, so this is where the second projection
    // pays for itself: `parallaxOcclusion` skips the whole loop under 1e-4.
    let volumeAmplitude = layer.heightScale * (1.0 - sideWeight);
    // parallaxFade scales only how far the ray travels, so the offset eases to
    // nothing past PARALLAX_FADE_END and the patch's geometry is left alone.
    let amplitude = volumeAmplitude * parallaxFade;
    // The patch's geometry is already carved this far into the volume. Measured
    // against the unfaded volume, the same one the patch displaced by.
    let volumeMetres = volumeAmplitude / max(layer.uvScale * terrainParams.uvPerMetre, 1e-6);
    let startDepth = select(
      0.0,
      clamp(reliefDepth / volumeMetres, 0.0, 1.0),
      volumeMetres > 1e-6
    );

    // Where the side projection has taken over completely, the planar tap is
    // mixed away whatever it holds, so it takes one tap and no seam band, the
    // way the cheap tier does. With the march already off above, a vertical
    // face now costs *less* than it did before this projection existed.
    let wantsNoTile = HAS_TERRAIN_NO_TILE && sideWeight < 1.0;
    // Two offset lookups mixed across the seam between regions: the no-tile
    // blend that hides the repeat of a 1K texture over a 240m chunk. Each tap
    // marches its own parallax, so the second tap doubles this loop's cost.
    // Only the seam band pays for it (see NO_TILE_BAND). Elsewhere the one tap
    // is the region the fragment sits in, which is exactly what the crossfade
    // returns at either end of the band, so the band edges join without a step.
    //
    // The tier without no-tile always takes offa and shows the repeat.
    let inSeam = wantsNoTile && abs(f - 0.5) < NO_TILE_BAND + NO_TILE_EDGE_SHIFT;
    let soloOffset = select(offa, offb, wantsNoTile && f > 0.5);
    let resA = parallaxOcclusion(
      scaledUV + select(soloOffset, offa, inSeam), arrayIndex, ddx, ddy, viewTS, amplitude, startDepth
    );
    let sa = resA.xy;
    // Seeded from A so a single tap makes every mix below a no-op, whatever
    // blendFactor is.
    var layerHeightB = resA.z;

    let cola = textureSampleGrad(albedoArray, seamlessSampler, sa, arrayIndex, ddx, ddy).rgb;

    var sb = sa;
    var colb = cola;
    var blendFactor = 0.0;
    if (inSeam) {
      let resB = parallaxOcclusion(scaledUV + offb, arrayIndex, ddx, ddy, viewTS, amplitude, startDepth);
      sb = resB.xy;
      colb = textureSampleGrad(albedoArray, seamlessSampler, sb, arrayIndex, ddx, ddy).rgb;
      // The taller tap wins the seam early, so the boundary follows rocks and
      // clumps. The shift is bounded by NO_TILE_EDGE_SHIFT, which keeps the
      // crossfade inside the band and both ends at exactly 0 and 1.
      blendFactor = smoothstep(
        0.5 - NO_TILE_BAND,
        0.5 + NO_TILE_BAND,
        f + NO_TILE_EDGE_SHIFT * (resB.z - resA.z)
      );
      layerHeightB = resB.z;
    }

    // A plain lerp, deliberately. Averaging two uncorrelated crops does lose
    // variance (w0² + w1², so ~30% of the contrast at the 50/50 point), and
    // rescaling the deviation from the material's mean is the textbook
    // correction — but the correction factor is a smooth function of the region
    // fraction, so applying it paints the no-tile region structure onto the
    // ground as broad parallel bands. That trade is worse than the contrast it
    // buys back. If this is revisited, the fix for the banding is to make the
    // correction depend on something that is not the region field.
    let layerColor = mix(cola, colb, blendFactor);
    // The layer's surface height at this fragment, through the same no-tile blend
    // as its albedo so the height that arbitrates the splat tracks the texture
    // actually shown (the POM march returned it in .z for free).
    let layerHeight = mix(resA.z, layerHeightB, blendFactor);

    // ── The side projection ───────────────────────────────────────────────
    //
    // No parallax march: its step count rises toward grazing, which is exactly
    // how a riser is seen, and the result would be mixed away regardless.
    //
    // It does take the no-tile blend. A terrace face runs tens of metres tall
    // and hundreds wide, so the repeat of a 1K texture across it is as plain as
    // on open ground, and plainer, because a cliff is one flat plane with
    // nothing to break the grid up. It needs its own region field rather than
    // the planar one's: that field is sampled off the UV it belongs to, so
    // reusing the planar one would carry the ground's region boundaries onto
    // the face.
    let sideScaled = sideUV * layer.uvScale;
    let sideDdx = sideDuvdx * layer.uvScale;
    let sideDdy = sideDuvdy * layer.uvScale;
    var sideUvA = sideScaled;
    var sideUvB = sideScaled;
    var sideBlend = 0.0;
    // The side projection's own seam band, as `inSeam` is the planar one's.
    var sideInSeam = false;
    var finalColor = layerColor;

    if (sideWeight > 0.0) {
      let sideK = textureSampleGrad(
        noiseTexture,
        seamlessSampler,
        (sideUV + sideChunkUV) * layer.uvScale * terrainParams.noiseScale,
        sideDdx * terrainParams.noiseScale,
        sideDdy * terrainParams.noiseScale
      ).x;
      let sideI = floor(sideK * 8.0);
      let sideF = fract(sideK * 8.0);
      let sideOffA = sin(vec2f(3.0, 7.0) * (sideI + 0.0));
      let sideOffB = sin(vec2f(3.0, 7.0) * (sideI + 1.0));
      sideInSeam = HAS_TERRAIN_NO_TILE && abs(sideF - 0.5) < NO_TILE_BAND + NO_TILE_EDGE_SHIFT;
      let sideSolo = select(sideOffA, sideOffB, HAS_TERRAIN_NO_TILE && sideF > 0.5);
      sideUvA = sideScaled + select(sideSolo, sideOffA, sideInSeam);
      sideUvB = sideUvA;

      let sideColA = textureSampleGrad(albedoArray, seamlessSampler, sideUvA, arrayIndex, sideDdx, sideDdy).rgb;
      var sideColB = sideColA;
      if (sideInSeam) {
        sideUvB = sideScaled + sideOffB;
        sideColB = textureSampleGrad(albedoArray, seamlessSampler, sideUvB, arrayIndex, sideDdx, sideDdy).rgb;
        // No parallax here, so no height: the brighter tap stands in for the
        // taller one. Mean brightness is 0 to 1, so the shift stays bounded.
        let brighter = dot(sideColB - sideColA, vec3f(1.0 / 3.0));
        sideBlend = smoothstep(
          0.5 - NO_TILE_BAND,
          0.5 + NO_TILE_BAND,
          sideF + NO_TILE_EDGE_SHIFT * brighter
        );
      }
      finalColor = mix(layerColor, mix(sideColA, sideColB, sideBlend), sideWeight);
    }

    // Detail-to-macro normal crossfade: the material's own range when it sets
    // one, else the tier's. Parallax has its own, shorter parallaxFade.
    let normalFade = select(
      detailFade,
      1.0 - smoothstep(layer.macroFadeStart, layer.macroFadeEnd, viewDistance),
      layer.macroFadeEnd > 0.0
    );

    // Skipped only where the crossfade below would discard it anyway: past the
    // fade, normalFade is 0 and the macro normal stands alone. A layer with no
    // macro normal has no stand-in — its fallback is a flat tangent normal,
    // uniform full diffuse — so it keeps its detail map at every distance.
    let wantsDetailNormal = normalFade > 0.0 || layer.macroUvScale <= 0.0;

    var detailNormal = vec3f(0.0, 0.0, 1.0);
    if (wantsDetailNormal) {
      let nrmA = textureSampleGrad(normalArray, seamlessSampler, sa, arrayIndex, ddx, ddy).rgb;
      var nrmB = nrmA;
      if (inSeam) {
        nrmB = textureSampleGrad(normalArray, seamlessSampler, sb, arrayIndex, ddx, ddy).rgb;
      }
      // Plain lerp for the same reason as the albedo above: rescaling the blended
      // tilt to recover the variance the average costs makes the shading track the
      // no-tile region field, which is far more visible than the slightly shallower
      // relief it corrects.
      detailNormal = normalize(
        decodeNormal(mix(nrmA, nrmB, blendFactor), layer.normalYSign)
      );

      // The side normal joins the *detail*, before the macro crossfade below,
      // rather than after it. Mixed in afterwards it survives past the distance
      // the detail was meant to have handed over at, so the fragment where
      // `wantsDetailNormal` turns off drops from full side relief to bare macro
      // in one step — a hard line across a cliff at exactly detailFadeEnd.
      // Folded in here it fades out with everything else it belongs to.
      if (sideWeight > 0.0) {
        let sideNrmA = textureSampleGrad(normalArray, seamlessSampler, sideUvA, arrayIndex, sideDdx, sideDdy).rgb;
        var sideNrmB = sideNrmA;
        if (sideInSeam) {
          sideNrmB = textureSampleGrad(normalArray, seamlessSampler, sideUvB, arrayIndex, sideDdx, sideDdy).rgb;
        }
        let sideRaw = decodeNormal(mix(sideNrmA, sideNrmB, sideBlend), layer.normalYSign);
        // Turned from the side frame into the planar one by the rotation about
        // the shared normal, so its bumps tilt the way the face runs.
        let sideNormal = normalize(vec3f(
          sideRaw.x * sideCos - sideRaw.y * sideSin,
          sideRaw.x * sideSin + sideRaw.y * sideCos,
          sideRaw.z
        ));
        detailNormal = normalize(mix(detailNormal, sideNormal, sideWeight));
      }
    }

    // Materials with no macro normal keep their detail normal at every
    // distance, and let mipping LOD it. Fading them toward flat instead throws
    // the normal away early for nothing: a mip-averaged normal map is not mush,
    // it still carries the map's low-frequency shape, whereas a flat normal
    // means uniform full diffuse — which saturates a lit surface into a
    // featureless wash. The fade exists only to hand over to a macro normal.
    var layerNormal = detailNormal;

    if (layer.macroUvScale > 0.0) {
      // The macro normal is a normal map from this array at a much coarser UV.
      // Its features stay many pixels wide at range, so mipping cannot average
      // them away — which is what keeps distant mountains from reading flat.
      //
      // Usually it is this material's own map (macroLayerIndex == arrayIndex),
      // but a material whose detail normal reads badly stretched to metres can
      // borrow a coarser material's — same array, same single sample, so the
      // choice is free. Its ySign travels with the borrowed map, not this
      // material, or the macro relief inverts against the detail relief.
      let macroIndex = i32(layer.macroLayerIndex);
      // The macro normal takes the side projection as well. Leaving it planar
      // is only invisible while the detail beside it is planar too: once the
      // detail is projected correctly, the distance at which the macro takes
      // over becomes a line with correct relief on one side and stretched
      // relief on the other, which reads as a hard edge across a cliff that was
      // never there before.
      //
      // Two taps mixed like the detail's above, never one tap at a mixed UV.
      // The projections are unrelated parameterisations: on a cliff they
      // disagree by whole macro tiles, since one reads chunk-relative XZ and
      // the other absolute world height. Interpolating the *coordinates* sweeps
      // that whole gap wherever sideWeight ramps, and the interpolated
      // gradients cannot see the sweep, so it is sampled sharp — macro relief
      // compressed into the slope band and smeared along its contours. That is
      // the onion-ringing on every curved face.
      let macroPlanarUV = fragUV * layer.macroUvScale;
      // Skipped where the side tap takes the mix over whole, exactly as the
      // second no-tile tap is above; the mix below returns its B operand there.
      var macroTurned = vec3f(0.0, 0.0, 1.0);
      if (sideWeight < 1.0) {
        macroTurned = normalize(decodeNormal(
          textureSampleGrad(
            normalArray,
            seamlessSampler,
            macroPlanarUV,
            macroIndex,
            duvdx * layer.macroUvScale,
            duvdy * layer.macroUvScale
          ).rgb,
          layer.macroNormalYSign
        ));
      }
      if (sideWeight > 0.0) {
        let macroSideRaw = decodeNormal(
          textureSampleGrad(
            normalArray,
            seamlessSampler,
            sideUV * layer.macroUvScale,
            macroIndex,
            sideDuvdx * layer.macroUvScale,
            sideDuvdy * layer.macroUvScale
          ).rgb,
          layer.macroNormalYSign
        );
        // Turned from the side frame into the planar one by the rotation about
        // the shared normal, as the detail normal's side tap is.
        let macroSide = normalize(vec3f(
          macroSideRaw.x * sideCos - macroSideRaw.y * sideSin,
          macroSideRaw.x * sideSin + macroSideRaw.y * sideCos,
          macroSideRaw.z
        ));
        macroTurned = normalize(mix(macroTurned, macroSide, sideWeight));
      }
      // Toward flat, before normalizing: macroStrength is an amplitude on the
      // map's tilt, and scaling a decoded normal's xy while z holds is exactly
      // that. Applied here so the crossfade below still interpolates a unit
      // normal, which is what bounds the tilt.
      let macroNormal = normalize(
        vec3f(macroTurned.xy * layer.macroStrength, macroTurned.z)
      );

      // Crossfade, not a sum: the macro *stands in for* the detail at range, so
      // it must be invisible up close where the detail it replaces still
      // resolves. Adding them instead leaves the macro at full strength at
      // every distance — a 240m-wide bump visible from arm's length.
      //
      // Interpolating two *unit* normals also bounds the tilt to between the
      // two. A UDN blend (macro.xy + detail.xy, macro.z) must not be used here:
      // both are full-strength rock-grade normal maps, so their xy sums toward
      // 2 while z stays put, tipping the normal into the tangent plane.
      // perturbNormal then points it sideways — into the hillside on a sheer
      // face — and the face renders black. normalize() bounds length, not tilt.
      layerNormal = select(
        macroNormal,
        normalize(mix(macroNormal, detailNormal, normalFade)),
        wantsDetailNormal
      );
    }

    // The ARM map, sampled through the same no-tile blend as albedo so the
    // shading tracks the texture actually shown: occlusion in R, roughness in
    // G, metallic in B.
    //
    // Both channels finally mean what they say. Under Phong (before #202)
    // roughness could only scale the highlight's *strength*, not its lobe
    // width, and occlusion had no indirect term to attenuate at all — the map
    // carried both and the shader could use neither properly.
    //
    // B is still not read. Every natural material in the palette is a
    // dielectric, so metallic is pinned at 0 below rather than trusted from a
    // channel that is unauthored in most of these textures.
    let armA = textureSampleGrad(armArray, seamlessSampler, sa, arrayIndex, ddx, ddy);
    var armB = armA;
    if (inSeam) {
      armB = textureSampleGrad(armArray, seamlessSampler, sb, arrayIndex, ddx, ddy);
    }
    let arm = mix(armA, armB, blendFactor);

    // The ARM map takes the side projection through the same region blend the
    // albedo did, so occlusion and roughness track the texture actually shown.
    var finalArm = arm;
    if (sideWeight > 0.0) {
      let sideArmA = textureSampleGrad(armArray, seamlessSampler, sideUvA, arrayIndex, sideDdx, sideDdy);
      var sideArmB = sideArmA;
      if (sideInSeam) {
        sideArmB = textureSampleGrad(armArray, seamlessSampler, sideUvB, arrayIndex, sideDdx, sideDdy);
      }
      finalArm = mix(arm, mix(sideArmA, sideArmB, sideBlend), sideWeight);
    }

    layerColors[rank] = finalColor;
    layerNormals[rank] = layerNormal;
    // glTF's roughnessFactor: the map is the detail, the material scalar is its
    // overall character. Clamped because a factor above 1 can push a already-
    // rough texel past the valid range.
    layerRoughness[rank] = clamp(finalArm.g * layer.roughnessFactor, 0.0, 1.0);
    // glTF's occlusionTexture.strength, which lerps the map toward "unoccluded"
    // rather than scaling it — 0 ignores the map, 1 applies it in full.
    layerOcclusion[rank] = 1.0 + layer.occlusionStrength * (finalArm.r - 1.0);
    // Height carves the boundary: a texel standing above its map's midpoint
    // (a rock bump) lifts the score, below it (a crevice) drops it, so the
    // taller layer shows through where it actually protrudes rather than by a
    // flat crossfade. Centred on 0.5 so an average-height texel neither gains nor
    // loses against its splat weight — the weight still sets where a material can
    // appear at all (a slot below WEIGHT_EPSILON was skipped and never scores),
    // and height only decides who wins in the overlap.
    let score = weight + (layerHeight - 0.5);
    layerScores[rank] = score;
    layerActive[rank] = 1.0;
    maxScore = max(maxScore, score);
  }

  // Height-aware combine (Mishkinis): only layers within blendDepth of the
  // winning score contribute, weighted by how far above the cutoff they stand.
  //
  // The score gap between two equally-weighted layers is their surface-height
  // difference, which spans roughly ±0.4 for typical maps — so a narrow depth
  // (~0.2) lets relief pick a single winner per texel, cutting the hard
  // interlocking silhouette rock wants, while a wide one (~0.7) leaves the splat
  // weight in charge and crossfades, which is what litter and sand want.
  //
  // The width is the splat-weighted *mean* of the active layers' depths, not the
  // winning layer's. Reading it from the winner alone looks equivalent — the
  // blended colour is even continuous across the point where the winner changes,
  // since equal scores give equal contributions whatever the depth — but its
  // slope is not. Where a hard material meets a soft one (mountain rock at 0.2
  // against forest litter at 0.7) the width flips in a single fragment and the
  // ramp rate jumps 3.5×, which draws a Mach band along the 50/50 contour: a
  // visible line following the biome border, with a washed-out four-material
  // average on the soft side of it and a crisp cut on the hard side. Averaging
  // makes the width vary as smoothly as the splat does, so a mismatched pair
  // meets at an intermediate width instead of across a seam — and a material
  // still gets its own answer wherever it is the only thing present.
  //
  // The ramp is smoothstepped rather than the raw linear `score - cutoff`. The
  // linear version corners where a layer's contribution reaches zero, and a
  // slope discontinuity in a colour ramp reads as a line for the same reason the
  // one above did. Smoothstep is C1 at both ends, so layers ease in and out.
  //
  // The winner sits at t = 1, so blendWeightSum is ≥ 1 whenever any layer is
  // active — the guard below only catches the all-skipped degenerate splat
  // (which then falls back to a flat geometric normal).
  let blendDepth = max(blendDepthSum / max(blendDepthWeight, 1e-4), 1e-4);
  let cutoff = maxScore - blendDepth;
  var blendedColor = vec3f(0.0);
  var blendedTangentNormal = vec3f(0.0);
  var blendedRoughness = 0.0;
  var blendedOcclusion = 0.0;
  var blendWeightSum = 0.0;
  for (var rank = 0u; rank < blend.count; rank++) {
    if (layerActive[rank] == 0.0) {
      continue;
    }
    let t = clamp((layerScores[rank] - cutoff) / blendDepth, 0.0, 1.0);
    // The weight fade is what closes the seam at the skip threshold; see
    // WEIGHT_FADE_END. It reaches 0 exactly where the skip begins.
    let contribution = t * t * (3.0 - 2.0 * t) * layerWeightFade[rank];
    blendWeightSum += contribution;
    blendedColor += contribution * layerColors[rank];
    blendedTangentNormal += contribution * layerNormals[rank];
    blendedRoughness += contribution * layerRoughness[rank];
    blendedOcclusion += contribution * layerOcclusion[rank];
  }

  // Per-fragment roughness and occlusion, blended across the active materials
  // so damp rock can hold a tight highlight in the same fragment dry grass
  // stays matte. Roughness rather than a Phong exponent means the lobe actually
  // narrows now, instead of a fixed-width highlight merely brightening.
  //
  // Fallbacks are for the degenerate splat below: fully rough and unoccluded,
  // which reads as plain diffuse rather than as anything eye-catching.
  var shadingRoughness = 1.0;
  var shadingOcclusion = 1.0;
  if (blendWeightSum > 1e-6) {
    blendedColor /= blendWeightSum;
    blendedTangentNormal /= blendWeightSum;
    shadingRoughness = blendedRoughness / blendWeightSum;
    shadingOcclusion = blendedOcclusion / blendWeightSum;
  } else {
    // Every layer fell below the epsilon (a degenerate splat) — normalizing a
    // zero vector yields NaN, which propagates through the lighting and renders
    // black. Fall back to the geometric normal.
    blendedTangentNormal = vec3f(0.0, 0.0, 1.0);
  }

  let wet = terrainWater(fragUV, objectHeight, normalize(objectNormal).y, viewDistance, streamDamp);
  blendedColor *= mix(1.0, WET_DARKEN, wet.damp) * mix(1.0, SOAK_DARKEN, wet.soak) * mix(1.0, STREAM_DARKEN, streamDamp);
  shadingRoughness = mix(shadingRoughness, min(shadingRoughness, WET_ROUGHNESS), WET_GLOSS * wet.damp);
  shadingRoughness = mix(shadingRoughness, FILM_ROUGHNESS, wet.sheen);
  let rain = rainWet(blendedColor, shadingRoughness, 0.0, normalize(objectNormal).y, max(wet.damp, wet.soak));
  blendedColor = rain.color;
  shadingRoughness = rain.roughness;

  // One TBN for every layer: perturbNormal derives its basis from screen-space
  // derivatives, and that basis is invariant under uniform UV scaling (the
  // scale cancels through the normalize). So the layers' tangent-space normals
  // are blended first and the basis is applied once.
  // Apply the blended tangent-space normal through the terrain's *stable*
  // orthonormal frame (parallaxT/B/N, built from the UV→world mapping up top)
  // rather than perturbNormal's screen-space derivative frame. That frame is
  // non-orthonormal and rebuilt from the view every frame, so it skews the
  // perturbed normal differently as the camera turns — invisible under the sun,
  // but a head-mounted light (L ≈ V) rides exactly that axis, so the flashlight
  // brightened and dimmed with heading. The UV frame is fixed to world XZ, so
  // the shading normal is view-consistent. (Same fix as the parallax undulation.)
  let ns = normalize(blendedTangentNormal);
  let normalizedNormal = normalize(
    parallaxT * ns.x + parallaxB * ns.y + parallaxN * ns.z
  );

  // Shadow factors are statement fragments, so they splice into the entry point
  // rather than being called. The shading itself is a function call now: the
  // Blinn-Phong include this replaced wrote six named locals into scope and
  // relied on them being assembled correctly below, whereas accumulatePbrLighting
  // takes a surface and returns its buckets.
  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  var surface: PbrSurface;
  // Raindrops ring the film on top (rain-wet.wgsl).
  let patter = rainPatter(normalizedNormal, viewPosition, iblParams.rain.y);
  surface.normal = patter.normal;
  surface.specularNormal = patter.normal;
  // parallaxN is the mesh normal before any map tilts it — the surface the
  // triangle actually has, which is what horizon occlusion needs.
  surface.geometricNormal = parallaxN;
  surface.viewPosition = surfaceViewPosition;
  // Metallic is pinned at 0: every material in the palette is a dielectric, so
  // the diffuse colour is the albedo and F0 is glTF's fixed 4%. If a metallic
  // terrain material ever exists, this is where the ARM map's B channel goes.
  surface.diffuseColor = diffuseColorFromBaseColor(blendedColor * rainGlint(patter.crest), 0.0);
  surface.f0 = f0FromBaseColor(blendedColor, 0.0);
  surface.alpha = perceptualRoughnessToAlpha(shadingRoughness);

  let lit = accumulatePbrLighting(
    surface,
    spotLightShadowParams.hasSpotShadow,
    spotLightShadowParams.lightIndex
  );

  // Shadows attenuate diffuse and specular together — a blocked light delivers
  // neither. Same assembly as shadeStandardSurface, and deliberately so: the
  // two paths shade the same way or the objects standing on the terrain do not
  // look like they belong on it.
  let sunShadow = cloudShadowFactor * directionalShadowFactor;
  // Under water the sun and sky reach the bed through the water, and its
  // specular goes: the water's own surface reflects.
  let dry = 1.0 - wet.submerged;
  let direct = (lit.directionalDiffuse * wet.sunPassed + lit.directionalSpecular * dry) * sunShadow
             + lit.punctualDiffuse + lit.punctualSpecular
             + (lit.spotShadowDiffuse + lit.spotShadowSpecular) * spotShadowFactor;
  var shaded = direct;

  // Sky IBL in place of the flat ambient constant. Occlusion applies to this and
  // only this: direct light already answers the question with N·L and the shadow
  // maps, so multiplying it there would double-darken every crevice.
  let ibl = evaluateIblTerms(surface, shadingRoughness);
  let indirect = (ibl.diffuse * wet.skyPassed + ibl.specular * dry) * shadingOcclusion;
  sceneIndirect = indirect;
  shaded += indirect;

  // Channel visualisation
  if (iblParams.debugChannel != DEBUG_CHANNEL_OFF) {
    return sceneFragment(materialDebugColor(
      blendedColor,
      // Pinned at 0 by this shader, so the channel reports the constant rather
      // than the ARM map's unauthored B.
      0.0,
      shadingRoughness,
      normalizedNormal,
      shadingOcclusion,
      vec3f(0.0), // terrain has no emissive slot
      direct,
      indirect
    ));
  }

  // No multiply by albedo here, unlike the Phong path this replaced. The BRDF
  // already carries it — diffuseColor went into the surface, and specular is
  // tinted by F0 rather than by base colour.
  var color = vec4f(shaded, 1.0);
  if (directionalShadowParams.debugMode != 0u) {
    color = vec4f(mix(color.rgb, cascadeDebugTint, 0.5), 1.0);
  }
  return sceneFragment(color);
}
