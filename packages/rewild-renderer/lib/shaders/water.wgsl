// Water is drawn three times per chunk. `fs_depth` writes the nearest layer's
// depth; `fs_absorb` replaces the scene behind with the refracted scene times
// what survives the trip through the water, per channel; `fs_light` then adds
// what the surface reflects and what the water scatters back.
//
// Both faces draw. From above the front faces shade; from below, with the
// camera under the surface (under-water.wgsl), the back faces do: the view
// leaves through Snell's window or reflects off the surface, back down into
// the water.
//
// The surface is the FFT ocean (OceanFFT): each cascade's displacement moves
// the grid, sampled at a mip the grid can hold, and each cascade's slopes
// shade the pixel. A palette type weights the cascades, so a lake keeps only
// the short ones.

const HAS_FOLIAGE_SHADING: bool = false;

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/rain-wet.wgsl"
#include "./shader-lib/cloud-shadow.wgsl"
#include "./shader-lib/pcf.wgsl"
#include "./shader-lib/directional-shadow.wgsl"
#include "./shader-lib/spot-light-shadow.wgsl"
#include "./shader-lib/water-waves.wgsl"
#include "./shader-lib/shore-waves.wgsl"
#include "./shader-lib/water-surface.wgsl"
#include "./shader-lib/under-water.wgsl"
#include "./shader-lib/water-fog.wgsl"
#include "./shader-lib/lod-fade.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/screen-reflection.wgsl"

// Air to water at normal incidence.
const WATER_F0: f32 = 0.02;

// Floor on N·V for the slant path through the water, so a grazing view does
// not read as infinitely deep.
const MIN_PATH_NOV: f32 = 0.1;
// Metres of shore distance the debug view spans, SHORE_CAP in WaterMap.ts.
const SHORE_DISTANCE_CAP: f32 = 255.0;
// Metres between the debug view's contour lines.
const SHORE_DISTANCE_BAND: f32 = 32.0;

// Air over water's index of refraction, and water over air's.
const AIR_TO_WATER: f32 = 0.75;
const WATER_TO_AIR: f32 = 1.333;
// Metres an in-water ray that meets nothing is taken to run.
const ENDLESS_WATER: f32 = 1e4;
// Share of the light foam passes down to a viewer below it.
const FOAM_BELOW: f32 = 0.3;
// Metres the refracted ray is followed down, at most, to find how far the
// waves bend it on screen. Shallow water bends it less, so the offset fades
// out at the shore.
const REFRACTION_REACH: f32 = 3.0;

const MAX_WATER_TYPES: u32 = 4u;
const MAX_WATER_TINTS: u32 = 4u;
const MAX_WATER_COVERS: u32 = 4u;
// Water covers (scum, algae) are a film on the surface. Each draws a noise
// pattern of its own size: where the cover's weight passes the noise, it
// covers the water. Light a cover from below this much, as foam.
const COVER_BELOW: f32 = 0.2;
// A cover lies in the water's wet skin, which mirrors the sky over it. Its
// reflection blurs this far from the water's toward the cover's roughness;
// the sun's highlight takes the cover's own.
const COVER_SKIN_BLUR: f32 = 0.3;
// Metres per texel of the finest cascade.
const FINEST_TEXEL: f32 = 0.0277;

// Depth in metres over which crest foam fades out toward the waterline.
const SHORE_FOAM_DEPTH: f32 = 1.5;
// Slopes are divided by the stretch of the surface, floored so a folding
// crest does not blow them up.
const MIN_STRETCH: f32 = 0.2;
// Mean square slope of a wind sea (Cox and Munk): a + b × wind speed. The
// share of it too fine for the mip a pixel samples widens the highlight
// instead: log2 of the pixel over the finest texel, over UNRESOLVED_OCTAVES.
const MSS_BASE: f32 = 0.003;
const MSS_PER_WIND: f32 = 0.00512;
const UNRESOLVED_OCTAVES: f32 = 10.0;

// Foam. Each cascade keeps its own crest foam where its surface folded, and
// lets it decay (OceanFFT). The pixel sums it over the cascades, filtered to
// its footprint: the coverage, times FOAM_COVERAGE and the palette's foam
// amount. The coverage is coarse, so it only says where foam may show. The
// lace says where inside that it does: the whole surface's stretch at the
// pixel, from LACE_FLAT (none) down to LACE_SQUEEZED (all). Foam shows first
// where the small waves squeeze the surface, and grows out from there as the
// coverage rises.
const FOAM_COVERAGE: f32 = 1.0;
const LACE_FLAT: f32 = 1.1;
const LACE_SQUEEZED: f32 = 0.5;
// Lace over which the coverage fades foam in.
const LACE_SOFTNESS: f32 = 0.3;
// Metres of water per pixel over which the lace gives way to the plain
// coverage: far out the small waves average away and the lace fails.
const FOAM_FAR_NEAR: f32 = 0.3;
const FOAM_FAR_FAR: f32 = 2.5;
// Opacity of all foam.
const FOAM_OPACITY: f32 = 0.9;
const FOAM_ALBEDO: f32 = 0.65;
// The foam texture over FOAM_TILE metres, and again over FOAM_TILE_LARGE
// turned by a 3-4-5 angle, so its repeat does not show; FOAM_TILE_LARGE share
// of it. Each tile turns a whole number of times over the 1024 m the origin
// snaps by, so the pattern does not jump when it moves.
const FOAM_TILE: f32 = 4.0;
const FOAM_TILE_LARGE: f32 = 12.8;
const FOAM_LARGE_SHARE: f32 = 0.4;
// How much the texture shapes where foam shows, against the lace and the
// breakup noise.
const FOAM_TEXTURE_SHAPE: f32 = 0.6;
// Foam's albedo in the texture's darkest bubbles, as a share of its brightest.
const FOAM_TEXTURE_SHADE: f32 = 0.5;
// Foam churned up where things break the water (SurfaceFoam): metres its map
// spans before it wraps, and metres inside its edge over which it fades out.
const SURFACE_FOAM_SPAN: f32 = 128.0;
const SURFACE_FOAM_EDGE: f32 = 8.0;
const FOAM_ROUGHNESS: f32 = 0.6;

// Crest glow: sunlight through the thin top of a wave, lit from behind (after
// the height term of the Atlas water talk). It fades in with the wave's height
// from SSS_LOW to SSS_HIGH metres, on faces turned away from the sun by
// SSS_TURN, and takes the water's scatter colour shifted toward green by
// SSS_TINT: the short trip through a crest keeps more green than the long
// trip up from the deep. SSS_STRENGTH is its brightness at a strength of 1.
const SSS_LOW: f32 = 0.5;
const SSS_HIGH: f32 = 3.0;
const SSS_TURN: f32 = 4.0;
const SSS_TINT: vec3f = vec3f(0.9, 1.4, 0.8);
const SSS_STRENGTH: f32 = 0.2;

// Troughs are darker than crests. A trough sees less sky, since much of what
// it reflects is the next wave, so the sky reflection and ambient fall to
// TROUGH_SKY. Less light reaches the water under it than under a thin crest,
// so its scatter falls to TROUGH_SCATTER. Both reach their floor at
// TROUGH_DEPTH metres below rest, scaled by the trough strength. Water at
// rest or above is unchanged, so a calm sea is too.
const TROUGH_SKY: f32 = 0.84;
const TROUGH_SCATTER: f32 = 0.84;
const TROUGH_DEPTH: f32 = 3.5;

// Metres of depth by which the finest cascade's ripples show in full. The
// depth limits how far the waves move the surface, not the wind's ripples on
// it, so shallow water keeps its texture.
const RIPPLE_DEPTH: f32 = 0.05;

// Breaker foam (shoreWave) breaks up into grain over the lace and
// SHORE_FOAM_CELL metre noise (SHORE_FOAM_CELLS to a repeat), with an edge
// SHORE_FOAM_SOFTNESS wide.
const SHORE_FOAM_CELL: f32 = 2.0;
const SHORE_FOAM_CELLS: i32 = 512;
const SHORE_FOAM_SOFTNESS: f32 = 0.12;
// Edge foam on lapping water: its strength at full wind, and the share of it
// left between laps.
const LAKE_FOAM_AMOUNT: f32 = 0.9;
const LAKE_FOAM_EBB: f32 = 0.4;
// Edge foam fades in over the water's first LAKE_FOAM_THIN metres at the
// waterline, then thins with depth to none at the palette's edge foam depth.
// Noise over LAKE_NOISE_CELL metres varies it along the shore down to
// LAKE_FOAM_PATCHY. It shows the foam texture between LAKE_FOAM_TEXTURE_LOW
// and LAKE_FOAM_TEXTURE_HIGH, so it reads as bubbles, never as a solid band.
const LAKE_FOAM_THIN: f32 = 0.04;
const LAKE_FOAM_PATCHY: f32 = 0.4;
const LAKE_FOAM_TEXTURE_LOW: f32 = 0.25;
const LAKE_FOAM_TEXTURE_HIGH: f32 = 0.85;
// Swash foam rides the sheet's edge while it runs up, over the sheet's last
// SWASH_FOAM_EDGE metres of thickness, and thins as it drains.
// The sine of the view ray's angle below level over which sheetThickness
// hands over from the water map's depth to the capture's.
const SHEET_GRAZING_LOW: f32 = 0.02;
const SHEET_GRAZING_HIGH: f32 = 0.1;
const SWASH_FOAM_EDGE: f32 = 0.06;
const SWASH_FOAM_AMOUNT: f32 = 0.9;

// ProjModelView with motion. `selected` is unused here. It keeps
// previousModelViewMatrix at byte 192.
struct Uniforms {
  normalMatrix: mat3x3f,
  projMatrix : mat4x4f,
  modelViewMatrix : mat4x4<f32>,
  selected : f32,
  previousModelViewMatrix : mat4x4f,
}

struct WaterParams {
  // Texels per side of the water map.
  texels : f32,
  roughness : f32,
  // The chunk's centre in world xz.
  originX : f32,
  originZ : f32,
  // Per palette entry: linear colour scattered back out of deep water; a the
  // crest foam amount.
  scatter : array<vec4f, 4>,
  // Per palette entry: rgb absorption per metre, a = turbidity per metre.
  extinction : array<vec4f, 4>,
  // Per sea tint, as `scatter` without the foam.
  tintScatter : array<vec4f, 4>,
  // Per sea tint, as `extinction`.
  tintExtinction : array<vec4f, 4>,
  // Per water cover: x the pattern's size in metres, y the softness of its
  // edge (0..1 of the noise), z its perceptual roughness, w its layer in
  // coverTextures.
  coverPattern : array<vec4f, 4>,
  // Per water cover: x its normal map's layer in coverTextures, below 0 for
  // none, y how strongly it tilts the film, z the sign of its green channel.
  coverDetail : array<vec4f, 4>,
  // Per water cover: x how far it streaks along the shore, y its opacity.
  coverShape : array<vec4f, 4>,
  // World height the level and terrain heights are relative to.
  baseLevel : f32,
  // How far the chunk has faded in over the horizon ring, 0 to 1.
  fade : f32,
}


struct VertexInput {
  @location(0) position : vec3f,
  @location(1) uv : vec2f,
}

struct VertexOutput {
  // Invariant, so the depth draw and the two shading draws agree exactly.
  @builtin(position) @invariant Position : vec4f,
  @location(0) uv : vec2f,
  @location(1) viewPosition : vec3f,
  // xz the vertex rests at before the waves move it, from the origin. The
  // ocean's textures are sampled here: where the water came from.
  @location(2) rest : vec2f,
  // Metres the waves lift the surface above its rest height.
  @location(3) height : f32,
  // Unjittered clip positions now and last frame, for fs_depth's motion.
  @location(4) motionClip : vec4f,
  @location(5) motionPreviousClip : vec4f,
}

// fs_depth writes the motion and the reactive mask of the nearest layer. The
// colour and indirect targets have a zero write mask in that pipeline.
struct WaterMotionOutput {
  @location(2) motion : vec2f,
  @location(3) reactive : vec4f,
}

// How far the temporal upscale may not trust the water's history. The
// motion carries the surface, but crests, glints and foam travel faster than
// the water under them, so a long history smears them.
const WATER_REACTIVE: f32 = 0.75;

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<uniform> frameMotion : FrameMotion;
@group(1) @binding(0) var surfaceSampler : sampler;
// (level, terrain height, coverage, _) relative to the base level, which the
// mesh transform carries.
@group(1) @binding(1) var surfaceMap : texture_2d<f32>;
@group(1) @binding(2) var<uniform> params : WaterParams;
// Weights over the water palette.
@group(1) @binding(3) var typeMap : texture_2d<f32>;
@group(1) @binding(4) var<uniform> waves : Waves;
// The opaque scene behind the water (RefractionCapture): rgb colour, a view
// depth in metres. Bound for the absorb draw only.
@group(1) @binding(5) var refraction : texture_2d<f32>;
// Around the camera (ShoreField): seconds a shore wave takes to get here from
// deep water, its world xz gradient, and the waves' strength.
@group(1) @binding(6) var shoreMap : texture_2d<f32>;
// The swash field over the same grid (ShoreField): seconds a wave takes to
// get to the nearest water it reaches, and its strength there.
@group(1) @binding(7) var swashMap : texture_2d<f32>;
// The ocean (OceanFFT), one layer per cascade: displacement (Dx, Dy, Dz,
// foam) and slopes (dDy/dx, dDy/dz, dDx/dx, dDz/dz). The slopes are bound for
// the absorb and light draws.
@group(1) @binding(8) var oceanDisplacement : texture_2d_array<f32>;
// oceanDisplacement as the previous frame drew with it. Only vs_motion reads
// it, so only the depth draw binds it.
@group(1) @binding(14) var oceanPreviousDisplacement : texture_2d_array<f32>;
@group(1) @binding(9) var oceanSlopes : texture_2d_array<f32>;
@group(1) @binding(10) var oceanSampler : sampler;
// Tiling foam (WaterTextures) with the repeating linear sampler. Bound for the
// shading draws only.
@group(1) @binding(11) var foamMap : texture_2d<f32>;
@group(1) @binding(12) var foamSampler : sampler;
@group(1) @binding(13) var<uniform> underWater : UnderWater;
// Churned foam (SurfaceFoam), wrapped every SURFACE_FOAM_SPAN metres. Bound for
// the shading draws only.
@group(1) @binding(15) var surfaceFoamMap : texture_2d<f32>;
// What the biomes do to the water, one texture so the shading draws stay
// within 16 sampled textures. Layer BIOME_TINTS: weights over the sea's tints.
// Layer BIOME_COVERS: how much of the surface each water cover covers. Bound
// for the shading draws only.
@group(1) @binding(16) var biomeMap : texture_2d_array<f32>;
const BIOME_TINTS: i32 = 0;
const BIOME_COVERS: i32 = 1;
// The covers' images (WaterCoverTextures), sampled with the repeating
// foamSampler. A colour layer holds the film's sRGB colour, which the shader
// decodes, and in a how much of the water it hides. A normal layer holds a
// tangent-space normal map. Linear, so the normal maps read true. Bound for
// the shading draws only.
@group(1) @binding(18) var coverTextures : texture_2d_array<f32>;
@group(2) @binding(0) var<storage, read> lighting : LightingUniforms;
@group(3) @binding(0) var cloudShadowMap: texture_2d<f32>;
@group(3) @binding(1) var cloudShadowSampler: sampler;
@group(3) @binding(2) var<uniform> cloudShadowParams: CloudShadowParams;
@group(3) @binding(3) var shadowAtlas: texture_depth_2d;
@group(3) @binding(4) var shadowSampler: sampler_comparison;
@group(3) @binding(5) var<uniform> directionalShadowParams: DirectionalShadowParams;
@group(3) @binding(6) var<uniform> spotLightShadowParams: SpotLightShadowParams;
@group(3) @binding(7) var iblIrradianceMap: texture_cube<f32>;
@group(3) @binding(8) var iblSpecularMap: texture_cube<f32>;
@group(3) @binding(9) var iblBrdfLut: texture_2d<f32>;
@group(3) @binding(10) var iblSampler: sampler;
@group(3) @binding(11) var<uniform> iblParams: IblParams;

// Texels sit on the grid's vertices, so uv 0 and 1 land on texel centres.
fn surfaceUV(uv: vec2f) -> vec2f {
  return (uv * (params.texels - 1.0) + 0.5) / params.texels;
}

struct WaterSample {
  coverage : f32,
  depth : f32,
  weights : vec4f,
  scatter : vec3f,
  extinction : vec3f,
  // 0..1: how much crest foam the wind raises.
  foam : f32,
}

// Type weights summing to 1; a texel with none reads as the first type.
fn normalizeWeights(weights: vec4f) -> vec4f {
  let total = weights.x + weights.y + weights.z + weights.w;
  return select(vec4f(1.0, 0.0, 0.0, 0.0), weights / total, total > 1e-4);
}

fn sampleWater(uv: vec2f) -> WaterSample {
  let suv = surfaceUV(uv);
  let surface = textureSample(surfaceMap, surfaceSampler, suv);
  let weights = normalizeWeights(textureSample(typeMap, surfaceSampler, suv));

  var out: WaterSample;
  out.coverage = surface.b;
  out.depth = max(surface.r - surface.g, 0.0);
  out.weights = weights;
  out.scatter = vec3f(0.0);
  out.extinction = vec3f(0.0);
  out.foam = 0.0;
  for (var i: u32 = 0u; i < MAX_WATER_TYPES; i++) {
    let e = params.extinction[i];
    out.scatter += params.scatter[i].rgb * weights[i];
    out.foam += params.scatter[i].a * weights[i];
    out.extinction += (e.rgb + vec3f(e.a)) * weights[i];
  }

  // A sea biome's tint takes the place of the palette's optics by its weight.
  // The waves and the foam stay the palette's. Rounding can lift the tints'
  // sum a little past 1, and they take at most the whole.
  let raw = textureSample(biomeMap, surfaceSampler, suv, BIOME_TINTS);
  let sum = raw.x + raw.y + raw.z + raw.w;
  let tints = raw / max(sum, 1.0);
  let tinted = min(sum, 1.0);
  var scatter = out.scatter * (1.0 - tinted);
  var extinction = out.extinction * (1.0 - tinted);
  for (var i: u32 = 0u; i < MAX_WATER_TINTS; i++) {
    let e = params.tintExtinction[i];
    scatter += params.tintScatter[i].rgb * tints[i];
    extinction += (e.rgb + vec3f(e.a)) * tints[i];
  }
  out.scatter = scatter;
  out.extinction = extinction;
  return out;
}

// A 0..1 hash of an integer cell, the same at any distance from the origin.
fn coverHash(cell: vec2i, salt: u32) -> f32 {
  var h = (bitcast<u32>(cell.x) * 1597334673u) ^ (bitcast<u32>(cell.y) * 3812015801u) ^ (salt * 2654435761u);
  h = (h ^ (h >> 16u)) * 2246822519u;
  h = (h ^ (h >> 13u)) * 3266489917u;
  h = h ^ (h >> 16u);
  return f32(h) * (1.0 / 4294967295.0);
}

// Smooth value noise over unit cells, 0..1.
fn coverValueNoise(p: vec2f, salt: u32) -> f32 {
  let cell = vec2i(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = coverHash(cell, salt);
  let b = coverHash(cell + vec2i(1, 0), salt);
  let c = coverHash(cell + vec2i(0, 1), salt);
  let d = coverHash(cell + vec2i(1, 1), salt);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Clumps per pattern size that a patch's edge breaks into.
const COVER_CLUMPS: f32 = 30.0;
// 0..0.5 of the patch mask over which each clump fades in. Small is cut out.
const COVER_CLUMP_FADE: f32 = 0.15;

// Times longer along the shore than across it a fully streaked patch runs.
const COVER_STREAK_LENGTH: f32 = 6.0;

// The share of the surface cover `index` covers at `rest`, `shore` metres
// from dry ground, for a `weight` from the cover map: 0 at weight 0, all of
// it at weight 1, in a pattern of `scale` metres. `streak` 0..1 stretches the
// patches along the shore's contours into drift lines. Patches have hard
// edges: over a band `softness` wide they break into small clumps, each
// wholly there or not, with strays drifting past the edge. A pixel `size`
// metres across blends toward the weight itself as the pattern grows too
// fine to resolve.
fn coverMask(rest: vec2f, shore: f32, scale: f32, softness: f32, streak: f32, weight: f32, size: f32, index: u32) -> f32 {
  let p = rest / (scale * mix(1.0, COVER_STREAK_LENGTH, streak)) + vec2f(shore / scale * streak, 0.0);
  let n = 0.6 * coverValueNoise(p, index * 3u + 1u)
        + 0.3 * coverValueNoise(p * 2.7 + vec2f(5.2, 1.3), index * 3u + 2u)
        + 0.1 * coverValueNoise(p * 7.3 + vec2f(-3.1, 8.7), index * 3u + 3u);
  let soft = max(softness, 1e-3);
  let threshold = mix(1.0 + soft, -soft, weight);
  let share = smoothstep(threshold - soft, threshold + soft, n);
  let clumpSize = scale / COVER_CLUMPS;
  let edge = clamp(size / clumpSize * 0.5, COVER_CLUMP_FADE, 0.5);
  let cut = mix(edge, 1.0 - edge, coverValueNoise(rest / clumpSize, index + 200u));
  let clumped = mix(smoothstep(cut - edge, cut + edge, share), share, saturate(size / clumpSize - 0.5));
  return mix(clumped, weight, saturate(size / scale * 2.0));
}

// A cover's texture with its tiling hidden. A slow noise field picks one of
// COVER_VARIANTS copies of the tile at each point, each shifted and turned,
// and the two copies either side of the pick blend where it changes, so the
// image no longer repeats on a grid. `uv` is in tiles, `dx` and `dy` its
// screen derivatives, `salt` keeps covers apart.
const COVER_VARIANTS: f32 = 8.0;
// Tiles across which the pick runs through all of its copies.
const COVER_VARIANT_SPAN: f32 = 3.0;

fn coverVariant(index: f32) -> mat3x2f {
  let angle = index * 2.39996;
  let c = cos(angle);
  let s = sin(angle);
  return mat3x2f(vec2f(c, s), vec2f(-s, c), sin(vec2f(3.0, 7.0) * index));
}

// A cover's colour and the tilt of its normal map at one point.
struct CoverTexel {
  // Linear rgb, and a how much of the water it hides.
  colour : vec4f,
  // The normal map's tilt along world x and z, before its strength.
  slope : vec2f,
}

fn coverSrgbToLinear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

// One copy of the tile: its colour, and its normal map turned back into the
// tile's own axes. `normalLayer` below 0 reads no normal map.
fn coverCopy(layer: i32, normalLayer: i32, ySign: f32, uv: vec2f, dx: vec2f, dy: vec2f, copy: mat3x2f) -> CoverTexel {
  let turn = mat2x2f(copy[0], copy[1]);
  let at = turn * uv + copy[2];
  var out: CoverTexel;
  out.colour = textureSampleGrad(coverTextures, foamSampler, at, layer, turn * dx, turn * dy);
  out.slope = vec2f(0.0);
  if (normalLayer >= 0) {
    let n = textureSampleGrad(coverTextures, foamSampler, at, normalLayer, turn * dx, turn * dy).xy * 2.0 - 1.0;
    // The map's axes are the turned copy's; the inverse turn brings them back
    // to world x and z.
    out.slope = transpose(turn) * vec2f(n.x, n.y * ySign);
  }
  return out;
}

fn coverTexture(layer: i32, normalLayer: i32, ySign: f32, uv: vec2f, dx: vec2f, dy: vec2f, salt: u32) -> CoverTexel {
  let pick = coverValueNoise(uv / COVER_VARIANT_SPAN, salt) * COVER_VARIANTS;
  let index = floor(pick);
  let a = coverCopy(layer, normalLayer, ySign, uv, dx, dy, coverVariant(index));
  let b = coverCopy(layer, normalLayer, ySign, uv, dx, dy, coverVariant(index + 1.0));
  // Lean the blend toward where the two copies differ least, so the seam
  // between them follows the image rather than a straight line.
  let lean = 0.1 * dot(a.colour - b.colour, vec4f(1.0));
  let t = smoothstep(0.2, 0.8, fract(pick) - lean);
  var out: CoverTexel;
  let colour = mix(a.colour, b.colour, t);
  out.colour = vec4f(coverSrgbToLinear(colour.rgb), colour.a);
  out.slope = mix(a.slope, b.slope, t);
  return out;
}

struct WaterCover {
  // 0..1: how much the covers hide of the water beneath.
  amount : f32,
  albedo : vec3f,
  roughness : f32,
  // The films' normal maps' tilt along world x and z, strength included.
  slope : vec2f,
}

// The swash carries what floats up the beach and back: a cover moves toward
// the shore by the sheet's lift over the beach's slope, the depth over the
// metres to dry ground, taken no gentler than COVER_SWASH_SLOPE.
const COVER_SWASH_SLOPE: f32 = 0.08;

struct CoverPlace {
  // Where the covers are read, in the chunk's uv and in rest metres.
  uv : vec2f,
  rest : vec2f,
  // Metres from there to dry ground.
  shore : f32,
}

// Where the covers seen at `rest` float from, over water with palette
// `weights`, as the swash carries them.
fn coverPlace(uv: vec2f, rest: vec2f, footprint: Footprint, weights: vec4f) -> CoverPlace {
  let suv = surfaceUV(uv);
  let surface = textureSampleLevel(surfaceMap, surfaceSampler, suv, 0.0);
  var out: CoverPlace;
  out.uv = uv;
  out.rest = rest;
  out.shore = surface.a;
  let depth = max(surface.r - surface.g, 0.0);
  if (depth >= SWASH_DEPTH) {
    return out;
  }
  let lift = sampleSwash(rest, weights).edge * (1.0 - smoothstep(0.0, SWASH_DEPTH, depth));
  if (lift <= 0.0) {
    return out;
  }
  let texel = 1.0 / params.texels;
  let du = textureSampleLevel(surfaceMap, surfaceSampler, suv + vec2f(texel, 0.0), 0.0).a - out.shore;
  let dv = textureSampleLevel(surfaceMap, surfaceSampler, suv + vec2f(0.0, texel), 0.0).a - out.shore;
  // uv runs along +x and -z.
  let seaward = vec2f(du, -dv);
  if (dot(seaward, seaward) < 1e-8) {
    return out;
  }
  let run = lift / max(depth / max(out.shore, 0.1), COVER_SWASH_SLOPE);
  let carried = normalize(seaward) * run;
  out.rest = rest + carried;
  out.uv = uv + vec2f(carried.x, -carried.y) / footprint.span;
  out.shore += run;
  return out;
}

// The films on the surface at `rest`, over the pixel's `footprint`, on water
// with palette `waterWeights`. The noise lays each cover in patches. Within
// them each cover shows its image, one tile every pattern size, with its
// tiling hidden (coverTexture). The image's alpha and the cover's opacity set
// how much of the water it hides.
fn waterCover(uv: vec2f, rest: vec2f, footprint: Footprint, waterWeights: vec4f) -> WaterCover {
  var out: WaterCover;
  out.amount = 0.0;
  out.albedo = vec3f(0.0);
  out.roughness = 0.0;
  out.slope = vec2f(0.0);
  if (params.coverPattern[0].x <= 0.0) {
    return out;
  }
  let place = coverPlace(uv, rest, footprint, waterWeights);
  let weights = textureSampleLevel(biomeMap, surfaceSampler, surfaceUV(place.uv), BIOME_COVERS, 0.0);
  for (var i: u32 = 0u; i < MAX_WATER_COVERS; i++) {
    let weight = weights[i];
    if (weight <= 0.0) {
      continue;
    }
    let pattern = params.coverPattern[i];
    let detail = params.coverDetail[i];
    let shape = params.coverShape[i];
    let s = 1.0 / pattern.x;
    let offset = vec2f(0.37, 0.71) * f32(i);
    let texel = coverTexture(i32(pattern.w), i32(detail.x), detail.z, place.rest * s + offset, footprint.dx * s, footprint.dy * s, i * 3u + 101u);
    let m = coverMask(place.rest, place.shore, pattern.x, pattern.y, shape.x, weight, footprint.size, i) * texel.colour.a * shape.y;
    out.amount += m;
    out.albedo += texel.colour.rgb * m;
    out.roughness += pattern.z * m;
    out.slope += texel.slope * detail.y * m;
  }
  if (out.amount > 0.0) {
    out.albedo /= out.amount;
    out.roughness /= out.amount;
    out.slope /= out.amount;
  }
  out.amount = min(out.amount, 1.0);
  return out;
}

// 0..1 breakup for the shore foam, two octaves of fine noise.
fn shoreFoamBreakup(rest: vec2f) -> f32 {
  let coarse = shoreNoise(rest, SHORE_FOAM_CELL, SHORE_FOAM_CELLS, 2u).x;
  let fine = shoreNoise(rest, SHORE_FOAM_CELL * 0.5, SHORE_FOAM_CELLS * 2, 3u).x;
  return saturate(0.5 + 0.3 * coarse + 0.3 * fine);
}

// Foam the wind drives into the shallows where water laps (see
// lakeSwashState): the foam texture's bubbles (`foamShade`), strongest in the
// shallowest water and gone by the palette's edge foam depth, read per pixel
// from the sheet's thickness, surging as each lap runs up and ebbing to
// LAKE_FOAM_EBB. It is not thresholded, so it has no hard edge.
fn lakeEdgeFoam(input: VertexOutput, water: WaterSample, foamShade: f32) -> f32 {
  let rest = input.rest;
  let width = dot(waves.lakeFoamWidth, water.weights);
  let strength = waves.lake.w * dot(waves.lakeTypes, water.weights);
  if (width <= 0.0 || strength <= 0.0) {
    return 0.0;
  }
  let thickness = sheetThickness(input, water.depth);
  let shallow = smoothstep(0.0, LAKE_FOAM_THIN, thickness) * (1.0 - smoothstep(0.0, width, thickness));
  let patches = mix(LAKE_FOAM_PATCHY, 1.0, smoothstep(-0.6, 0.6, shoreNoise(rest, LAKE_NOISE_CELL, LAKE_NOISE_CELLS, 6u).x));
  let bubbles = smoothstep(LAKE_FOAM_TEXTURE_LOW, LAKE_FOAM_TEXTURE_HIGH, foamShade);
  let lap = lakeSwashState(rest, 1.0);
  let draining = saturate((lap.cycle - SWASH_UPRUSH) / (1.0 - SWASH_UPRUSH));
  return shallow * patches * bubbles * strength * mix(1.0, LAKE_FOAM_EBB, draining) * LAKE_FOAM_AMOUNT;
}

// Metres of water over the ground straight below the pixel, from the gap to
// the scene behind in the refraction capture: the height texture is too coarse
// for a sheet a few centimetres thick. The gap is along the view ray, so near
// level it says nothing of the depth below, and on the level ray itself it
// reads zero; there the water map's `mapDepth` takes over.
fn sheetThickness(input: VertexOutput, mapDepth: f32) -> f32 {
  return thicknessAt(input, mapDepth, vec2i(input.Position.xy));
}

// The water map's depth at the pixel, raised to the capture's from above:
// the map holds one ground height per texel, which over a slope can stand
// above the level where water still shows between texels.
fn pixelDepth(input: VertexOutput, mapDepth: f32, front: bool) -> f32 {
  return select(mapDepth, max(mapDepth, sheetThickness(input, mapDepth)), front);
}

// As sheetThickness, to the capture's texel at `pixel`.
fn thicknessAt(input: VertexOutput, mapDepth: f32, pixel: vec2i) -> f32 {
  let behind = textureLoad(refraction, pixel, 0).a;
  let near = max(-input.viewPosition.z, 1e-4);
  let direction = normalize(input.viewPosition);
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let path = length(input.viewPosition) * max(behind / near - 1.0, 0.0);
  let steep = abs(dot(direction, up));
  return mix(mapDepth, path * steep, smoothstep(SHEET_GRAZING_LOW, SHEET_GRAZING_HIGH, steep));
}

// Foam on the swash sheet's leading edge: all of it while the sheet runs up,
// thinning as it drains. Lapping water has none; its foam is lakeEdgeFoam.
fn swashFoam(input: VertexOutput, weights: vec4f, depth: f32) -> f32 {
  let swash = sampleSwash(input.rest, weights);
  if (swash.runup <= 0.0) {
    return 0.0;
  }
  let draining = saturate((swash.cycle - SWASH_UPRUSH) / (1.0 - SWASH_UPRUSH));
  let edge = 1.0 - smoothstep(0.0, SWASH_FOAM_EDGE, sheetThickness(input, depth));
  let ocean = 1.0 - saturate(dot(waves.lakeTypes, weights));
  return edge * (1.0 - draining) * SWASH_FOAM_AMOUNT * ocean;
}

// The shore field painted for the debug view: blue where deep water reaches,
// red by how strongly shore waves show, green on the first train's crests.
fn shoreDebug(rest: vec2f, depth: f32) -> vec3f {
  let shore = sampleShore(rest);
  let reached = select(0.0, 1.0, length(shore.yz) > 1e-4);
  let fade = (1.0 - smoothstep(SHORE_FADE_SHALLOW, SHORE_FADE_DEEP, depth)) * shore.w;
  let wobble = shoreNoise(rest, SHORE_NOISE_CELL, SHORE_NOISE_CELLS, 0u).x * SHORE_WOBBLE;
  let crest = step(0.7, cos(shorePhase(0, shore.x, wobble))) * fade;
  return vec3f(fade, crest * 0.8, reached * 0.4);
}

// Shore distance painted for the debug view: red at the coast, green half way
// to the cap, blue at it, with a dark line every SHORE_DISTANCE_BAND metres.
fn shoreDistanceDebug(uv: vec2f) -> vec3f {
  let metres = textureSampleLevel(surfaceMap, surfaceSampler, surfaceUV(uv), 0.0).a;
  let t = saturate(metres / SHORE_DISTANCE_CAP);
  let near = mix(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), saturate(t * 2.0));
  let far = mix(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), saturate(t * 2.0 - 1.0));
  let line = 1.0 - 0.6 * step(fract(metres / SHORE_DISTANCE_BAND), 0.08);
  return select(far, near, t < 0.5) * line;
}

// How a pixel's rest position changes across the screen. Taken before any
// discard, where derivatives are still defined.
struct Footprint {
  dx : vec2f,
  dy : vec2f,
  // Metres of water surface the pixel covers.
  size : f32,
  // Metres across the chunk, per unit of its uv.
  span : f32,
}

fn pixelFootprint(rest: vec2f, uv: vec2f) -> Footprint {
  var out: Footprint;
  out.dx = dpdx(rest);
  out.dy = dpdy(rest);
  out.size = max(length(out.dx), length(out.dy));
  out.span = (length(out.dx) + length(out.dy)) / max(length(dpdx(uv)) + length(dpdy(uv)), 1e-12);
  return out;
}

struct OceanPixel {
  // View space.
  normal : vec3f,
  // Slope variance too fine for the mip the pixel sampled: widens the
  // highlight instead of letting it sparkle.
  variance : f32,
  // Foam coverage before the palette.
  coverage : f32,
  // The whole surface's stretch (the Jacobian without its cross term): 1
  // flat, below 1 squeezed.
  stretch : f32,
  // Breaker foam coverage, and the 0..1 noise that breaks it up.
  shoreFoam : f32,
  shoreBreakup : f32,
  // 0..1: the foam texture, bright where foam is thick.
  foamTexture : f32,
  // Edge foam on lapping water (lakeEdgeFoam), shown as it is.
  lakeFoam : f32,
  // Churned foam coverage, after the palette (surfaceFoam).
  churned : f32,
}

// Foam things breaking the water churned up at `rest`, faded out toward the
// edge of the map around the camera.
fn surfaceFoam(rest: vec2f) -> f32 {
  let fromCentre = abs(rest - waves.surfaceFoam.xy);
  let reach = SURFACE_FOAM_SPAN * 0.5;
  let inside = 1.0 - smoothstep(reach - SURFACE_FOAM_EDGE, reach, max(fromCentre.x, fromCentre.y));
  return textureSampleLevel(surfaceFoamMap, foamSampler, rest / SURFACE_FOAM_SPAN, 0.0).r * inside;
}

// The foam texture at `rest` (see FOAM_TILE), filtered to the pixel.
fn foamTexture(rest: vec2f, footprint: Footprint) -> f32 {
  let small = textureSampleGrad(foamMap, foamSampler, rest / FOAM_TILE, footprint.dx / FOAM_TILE, footprint.dy / FOAM_TILE).r;
  let turn = mat2x2f(0.8, 0.6, -0.6, 0.8) * (1.0 / FOAM_TILE_LARGE);
  let large = textureSampleGrad(foamMap, foamSampler, turn * rest, turn * footprint.dx, turn * footprint.dy).r;
  return mix(small, large, FOAM_LARGE_SHARE);
}

// The ocean at a pixel: the cascades' slopes and foam, filtered to the
// pixel's footprint, give the normal and the foam coverage.
fn oceanPixel(input: VertexOutput, water: WaterSample, footprint: Footprint) -> OceanPixel {
  let shore = shoreWave(input.rest, water.depth, footprint.size);
  var scales = cascadeScales(water.weights, water.depth, shore.variance);
  let finest = dot(waves.cascadeTypes[CASCADES - 1], water.weights);
  scales[CASCADES - 1] = max(scales[CASCADES - 1], finest * smoothstep(0.0, RIPPLE_DEPTH, water.depth));
  // Depth-limited waves are breaking waves, so the crest foam stays with them
  // until the waterline.
  let foamCalm = smoothstep(0.0, SHORE_FOAM_DEPTH, water.depth);
  let bias = exp2(waves.view.x);
  var d = shore.slopes;
  var foam = 0.0;
  for (var c: i32 = 0; c < CASCADES; c++) {
    let w = scales[c];
    let foamWeight = dot(waves.cascadeTypes[c], water.weights) * foamCalm;
    if (w <= 0.0 && foamWeight <= 0.0) {
      continue;
    }
    let size = waves.cascade[c].x;
    let uv = cascadeUV(c, input.rest);
    let ddx = footprint.dx / size;
    let ddy = footprint.dy / size;
    d += textureSampleGrad(oceanSlopes, oceanSampler, uv, c, ddx * bias, ddy * bias) * w;
    foam += textureSampleGrad(oceanDisplacement, oceanSampler, uv, c, ddx, ddy).w * foamWeight;
  }

  let shade = waves.view.y;
  let slopes = vec2f(d.x / max(d.z + 1.0, MIN_STRETCH), d.y / max(d.w + 1.0, MIN_STRETCH)) * shade;
  let unresolved = saturate(log2(max(footprint.size, FINEST_TEXEL) / FINEST_TEXEL) / UNRESOLVED_OCTAVES);

  var out: OceanPixel;
  out.normal = normalize(uniforms.normalMatrix * vec3f(-slopes.x, 1.0, -slopes.y));
  out.variance = (MSS_BASE + MSS_PER_WIND * waves.origin.z) * unresolved * scales[CASCADES - 1] * shade;
  out.coverage = foam;
  out.shoreFoam = max(shore.foam, swashFoam(input, water.weights, water.depth));
  out.shoreBreakup = shoreFoamBreakup(input.rest);
  out.foamTexture = foamTexture(input.rest, footprint);
  out.lakeFoam = lakeEdgeFoam(input, water, out.foamTexture);
  out.stretch = (d.z + 1.0) * (d.w + 1.0);
  out.churned = surfaceFoam(input.rest);
  return out;
}

// Light reaching the eye from the bed: down to it and back up the view ray.
fn waterTransmittance(water: WaterSample, NoV: f32) -> vec3f {
  return waterTransmittanceTo(water, water.depth, NoV);
}

// As waterTransmittance, from something `depth` metres down.
fn waterTransmittanceTo(water: WaterSample, depth: f32, NoV: f32) -> vec3f {
  let path = depth * (1.0 + 1.0 / max(NoV, MIN_PATH_NOV));
  return exp(-water.extinction * path);
}

// Metres down to what is seen from above at the capture's texel `pixel`, such
// as a creature in the water, and never past the bed. Pass refractedPixel's,
// so the depth is that of the colour seen.
fn seenDepth(input: VertexOutput, water: WaterSample, pixel: vec2i) -> f32 {
  return min(water.depth, thicknessAt(input, water.depth, pixel));
}

fn waterFresnel(NoV: f32) -> f32 {
  return WATER_F0 + (1.0 - WATER_F0) * pow(1.0 - NoV, 5.0);
}

// What waterVertex leaves for vs_motion: the inputs to the waves at the
// vertex, and its height before the waves (the level plus the swash's lift).
var<private> vertexRest: vec2f;
var<private> vertexDepth: f32;
var<private> vertexWeights: vec4f;
var<private> vertexSpacing: f32;
var<private> vertexStill: f32;

// The vertex as all three draws place it. Its previous clip position is the
// current one: only vs_motion computes the real one.
fn waterVertex(input: VertexInput) -> VertexOutput {
  let suv = surfaceUV(input.uv);
  let surface = textureSampleLevel(surfaceMap, surfaceSampler, suv, 0.0);
  let weights = normalizeWeights(textureSampleLevel(typeMap, surfaceSampler, suv, 0.0));
  // Chunk origin less wave origin is exact in f32, so `rest` keeps its
  // precision however far the camera is from the world origin.
  let rest = vec2f(
    (params.originX - waves.origin.x) + input.position.x,
    (params.originZ - waves.origin.y) + input.position.z
  );

  // Everything here is a function of world position alone, so two chunks move
  // a shared edge vertex the same way.
  let spacing = surfaceSpacing(rest, params.baseLevel + surface.r);
  let depth = max(surface.r - surface.g, 0.0);
  let surfaceMove = surfaceDisplacement(rest, depth, weights, spacing);
  let displacement = surfaceMove.displacement;

  let local = vec4f(
    input.position.x + displacement.x,
    surface.r + displacement.y + surfaceMove.lift,
    input.position.z + displacement.z,
    1.0
  );
  let viewPosition = uniforms.modelViewMatrix * local;

  vertexRest = rest;
  vertexDepth = depth;
  vertexWeights = weights;
  vertexSpacing = spacing;
  vertexStill = surface.r + surfaceMove.lift;

  let clip = uniforms.projMatrix * viewPosition;
  var out: VertexOutput;
  out.Position = motionJitter(clip);
  out.motionClip = clip;
  out.motionPreviousClip = clip;
  out.uv = input.uv;
  out.viewPosition = viewPosition.xyz;
  out.rest = rest;
  out.height = displacement.y;
  return out;
}

// The absorb and light draws. They do not write motion.
@vertex
fn vs(input: VertexInput) -> VertexOutput {
  return waterVertex(input);
}

// The depth draw, which writes the motion. Its position comes from the same
// function as vs, so the @invariant position agrees exactly.
//
// The previous position evaluates the waves again with the previous frame's
// inputs: the ocean's previous displacement and the shore trains' previous
// phases. The motion then follows the surface as it heaves. Crests travel by
// phase faster than the water moves, so the shading pattern does not follow
// this motion. A temporal resolve treats the water's shading as reactive.
//
// The swash lift stays at its current value. The swash map changes slowly,
// and keeping its previous frame costs a texture copy.
@vertex
fn vs_motion(input: VertexInput) -> VertexOutput {
  var out = waterVertex(input);
  shorePrevious = true;
  let previous = waveDisplacement(oceanPreviousDisplacement, vertexRest, vertexDepth, vertexWeights, vertexSpacing);
  shorePrevious = false;
  let previousLocal = vec4f(
    input.position.x + previous.x,
    vertexStill + previous.y,
    input.position.z + previous.z,
    1.0
  );
  out.motionPreviousClip = motionPreviousClip((uniforms.previousModelViewMatrix * previousLocal).xyz);
  return out;
}

// Whether a face is the side of the surface the pixel looks from: the top
// where its lens is in air, the underside where it is in water.
fn facesCamera(front: bool, viewPosition: vec3f) -> bool {
  let dir = (underWater.viewToWorld * vec4f(normalize(viewPosition), 0.0)).xyz;
  return front != lensInWater(dir);
}

// Writes the nearest layer's depth, so the shading draws skip every layer the
// waves fold behind it. Discards exactly where they do, and where a fading
// chunk leaves the pixel to the horizon ring, which the shading draws then
// skip for want of the depth.
@fragment
fn fs_depth(input: VertexOutput, @builtin(front_facing) front: bool) -> WaterMotionOutput {
  if (textureSample(surfaceMap, surfaceSampler, surfaceUV(input.uv)).b <= 0.0 || !facesCamera(front, input.viewPosition)) {
    discard;
  }
  if (fadePattern(input.Position.xy) >= params.fade) {
    discard;
  }
  return WaterMotionOutput(
    motionVector(input.motionClip, input.motionPreviousClip),
    vec4f(WATER_REACTIVE, 0.0, 0.0, 0.0)
  );
}

// Sunlight through a wave's crest. It needs the viewer to face the sun across
// the water (compared flat, so a high sun still counts) and a face that does
// not turn toward the sun. The higher the crest, the more.
fn crestGlow(height: f32, N: vec3f, V: vec3f, scatter: vec3f) -> vec3f {
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let view = -V - up * dot(-V, up);
  var glow = vec3f(0.0);
  for (var i: u32 = 0u; i < lighting.numLights; i++) {
    let light = lighting.lights[i];
    if (light.lightType != 1.0) {
      continue;
    }
    // positionOrDirection is the way the light travels.
    let L = -light.positionOrDirection;
    let toSun = L - up * dot(L, up);
    let facing = dot(toSun, view) / max(length(toSun) * length(view), 1e-4);
    let behind = pow(saturate(facing), 3.0);
    let turned = pow(1.0 - saturate(dot(L, N)), SSS_TURN);
    glow += light.color * light.intensity * behind * turned;
  }
  let lift = smoothstep(SSS_LOW, SSS_HIGH, height);
  return glow * scatter * SSS_TINT * lift * SSS_STRENGTH * waves.grid.y;
}

// Foam 0..1 for the ocean at a pixel covering `footprint` metres: the lace
// where it passes 1 − coverage, so more coverage grows the foam out from the
// most squeezed spots. The coverage takes the palette's foam amount.
fn waterFoam(ocean: OceanPixel, footprint: f32, water: WaterSample) -> f32 {
  let coverage = saturate(ocean.coverage * FOAM_COVERAGE * water.foam + ocean.churned);
  let squeeze = saturate((LACE_FLAT - ocean.stretch) / (LACE_FLAT - LACE_SQUEEZED));
  // The texture's bubbles and holes break the lace up, so foam grows in from
  // its thick parts.
  let lace = mix(squeeze, saturate(squeeze * 0.5 + ocean.foamTexture * 0.7), FOAM_TEXTURE_SHAPE);
  let shown = smoothstep(1.0 - coverage, 1.0 - coverage + LACE_SOFTNESS, lace);
  let far = smoothstep(FOAM_FAR_NEAR, FOAM_FAR_FAR, footprint);
  // Breaker foam lies on water the small waves may barely squeeze, so noise
  // and the texture join the lace to break it into grain.
  let grain = saturate(mix(ocean.shoreBreakup * 0.7 + squeeze * 0.6, ocean.shoreBreakup * 0.4 + squeeze * 0.3 + ocean.foamTexture * 0.6, FOAM_TEXTURE_SHAPE));
  let shore = smoothstep(1.0 - ocean.shoreFoam, 1.0 - ocean.shoreFoam + SHORE_FOAM_SOFTNESS, grain);
  return max(max(mix(shown, coverage, far), mix(shore, ocean.shoreFoam, far)), ocean.lakeFoam) * FOAM_OPACITY;
}

// Where a view-space point lands on screen, in 0..1 texture space. The
// capture was drawn with this frame's jitter, so the point gets it too.
fn screenUV(viewPosition: vec3f) -> vec2f {
  let clip = motionJitter(uniforms.projMatrix * vec4f(viewPosition, 1.0));
  let ndc = clip.xy / clip.w;
  return vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

// The capture's texel seen through the water at the pixel. The ray bends into
// the water by the wave normal N; the sample moves by how far that lands from
// where a flat surface would bend it, since the scene behind is already drawn
// where a flat surface puts it. A sample that lands on something in front of
// the water is not under it, so the pixel keeps its own.
fn refractedPixel(input: VertexOutput, N: vec3f, depth: f32) -> vec2i {
  let size = vec2i(textureDimensions(refraction));
  let pixel = vec2i(input.Position.xy);
  let direction = normalize(input.viewPosition);
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let reach = min(depth, REFRACTION_REACH);
  let bent = screenUV(input.viewPosition + refract(direction, N, AIR_TO_WATER) * reach);
  let level = screenUV(input.viewPosition + refract(direction, up, AIR_TO_WATER) * reach);
  let shifted = clamp(pixel + vec2i(round((bent - level) * vec2f(size))), vec2i(0), size - 1);

  let behind = textureLoad(refraction, shifted, 0).a;
  return select(pixel, shifted, behind > -input.viewPosition.z);
}

// A view ray meeting the surface from below, whose normal there is N (up,
// view space): where it leaves into the air through Snell's window, zero
// outside it, and the share the surface reflects back into the water.
struct FromBelow {
  exit : vec3f,
  mirror : vec3f,
  fresnel : f32,
}

fn fromBelow(viewPosition: vec3f, N: vec3f) -> FromBelow {
  let direction = normalize(viewPosition);
  var out: FromBelow;
  out.exit = refract(direction, -N, WATER_TO_AIR);
  out.mirror = reflect(direction, -N);
  let inside = dot(out.exit, out.exit) > 0.0;
  out.fresnel = select(1.0, waterFresnel(saturate(dot(out.exit, N))), inside);
  return out;
}

// The opaque scene above the water seen from below through Snell's window,
// as refractedPixel: the sample moves by how far the waves bend the ray from
// where a flat surface would. w is 1 where the window shows the scene, 0
// where it shows the sky.
fn sceneAbove(input: VertexOutput, below: FromBelow) -> vec4f {
  let size = vec2i(textureDimensions(refraction));
  let pixel = vec2i(input.Position.xy);
  let direction = normalize(input.viewPosition);
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let calm = refract(direction, -up, WATER_TO_AIR);
  var shifted = pixel;
  if (dot(calm, calm) > 0.0) {
    let bent = screenUV(input.viewPosition + below.exit * REFRACTION_REACH);
    let level = screenUV(input.viewPosition + calm * REFRACTION_REACH);
    shifted = clamp(pixel + vec2i(round((bent - level) * vec2f(size))), vec2i(0), size - 1);
  }
  let behind = textureLoad(refraction, shifted, 0);
  let scene = behind.a > -input.viewPosition.z && behind.a < farPlane() * 0.999;
  return select(vec4f(0.0), vec4f(behind.rgb, 1.0), scene);
}

// What the absorb draw reads at this pixel, bright enough to read through the
// exposure. View 1, three yes/no facts: red, the water map puts the ground
// more than 1 m below the surface; green, the refraction capture puts the
// opaque scene more than 0.5 m behind the surface; blue, the capture makes the
// water more than 1 m deep straight down. Deep water reads white. View 2, the
// palette weights as read, before they are normalised: red, green, blue for
// types 0, 1, 2; yellow where all four sum to under 0.5. View 3, the share of
// the light behind that passes through (waterTransmittance), as grey. View 4,
// how far the drawn surface stands from the lens patch (under-water.wgsl):
// red above it, green below, full at 2 cm; blue past the patch. View 5, the
// sea's tint weights as read: red, green, blue for tints 0, 1, 2. View 6,
// the water covers' weights as read: red, green, blue for covers 0, 1, 2.
fn refractionDebug(input: VertexOutput, water: WaterSample, NoV: f32, view: f32) -> vec3f {
  if (view > 5.5) {
    return textureSampleLevel(biomeMap, surfaceSampler, surfaceUV(input.uv), BIOME_COVERS, 0.0).xyz * 4.0;
  }
  if (view > 4.5) {
    return textureSampleLevel(biomeMap, surfaceSampler, surfaceUV(input.uv), BIOME_TINTS, 0.0).xyz * 4.0;
  }
  if (view > 3.5) {
    let offset = (underWater.viewToWorld * vec4f(input.viewPosition, 0.0)).xyz;
    let at = (offset.xz - underWater.lens.zw) / underWater.lens.y;
    let inside = all(at >= vec2f(0.0)) && all(at <= vec2f(f32(LENS_PATCH_SIDE - 1)));
    let gap = underWater.camera.y + offset.y - lensPatchHeight(offset.xz);
    let shown = saturate(abs(gap) / 0.02);
    let colour = select(vec3f(0.0, shown, 0.0), vec3f(shown, 0.0, 0.0), gap > 0.0);
    return select(vec3f(0.0, 0.0, 0.3), colour, inside) * 4.0;
  }
  if (view > 2.5) {
    return waterTransmittance(water, NoV) * 4.0;
  }
  if (view > 1.5) {
    let raw = textureSampleLevel(typeMap, surfaceSampler, surfaceUV(input.uv), 0.0);
    let total = raw.x + raw.y + raw.z + raw.w;
    return select(raw.xyz, vec3f(1.0, 1.0, 0.0), total < 0.5) * 4.0;
  }
  let behind = textureLoad(refraction, vec2i(input.Position.xy), 0).a;
  let near = -input.viewPosition.z;
  let mapDeep = select(0.0, 1.0, water.depth > 1.0);
  let captureBehind = select(0.0, 1.0, behind > near + 0.5);
  let captureDeep = select(0.0, 1.0, sheetThickness(input, water.depth) > 1.0);
  return vec3f(mapDeep, captureBehind, captureDeep) * 4.0;
}

// Replaces the scene behind the water with the refracted scene times the light
// that survives the trip through the water. Alpha is the coverage, so the
// water's edge fades to the scene.
@fragment
fn fs_absorb(input: VertexOutput, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let footprint = pixelFootprint(input.rest, input.uv);
  var water = sampleWater(input.uv);
  if (water.coverage <= 0.0 || !facesCamera(front, input.viewPosition)) {
    discard;
  }
  water.depth = pixelDepth(input, water.depth, front);

  let ocean = oceanPixel(input, water, footprint);
  let N = ocean.normal;
  let V = normalize(-input.viewPosition);
  let NoV = clamp(dot(N, V), 1e-4, 1.0);
  // Foam and the covers hide the water beneath them.
  let foam = waterFoam(ocean, footprint.size, water);
  let cover = waterCover(input.uv, input.rest, footprint, water.weights);
  let seen = refractedPixel(input, N, water.depth);
  let passed = (1.0 - waterFresnel(NoV)) * waterTransmittanceTo(water, seenDepth(input, water, seen), NoV) * (1.0 - foam) * (1.0 - cover.amount);
  if (waves.origin.w < -0.5) {
    return vec4f(shoreDistanceDebug(input.uv), 1.0);
  }
  if (waves.origin.w > 2.5) {
    return vec4f(refractionDebug(input, water, NoV, waves.origin.w - 2.0), 1.0);
  }
  if (waves.origin.w > 0.5) {
    return vec4f(0.0, 0.0, 0.0, water.coverage);
  }
  // From below, the scene above shows through Snell's window. The water
  // between the camera and the surface is the fog's (waterFog.wgsl).
  if (!front) {
    let below = fromBelow(input.viewPosition, N);
    let above = sceneAbove(input, below);
    return vec4f(above.rgb * (1.0 - below.fresnel) * (1.0 - foam) * (1.0 - cover.amount), water.coverage);
  }
  return vec4f(textureLoad(refraction, seen, 0).rgb * passed, water.coverage);
}

@fragment
fn fs_light(input: VertexOutput, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let footprint = pixelFootprint(input.rest, input.uv);
  var water = sampleWater(input.uv);
  water.depth = pixelDepth(input, water.depth, front);

  let viewPosition = input.viewPosition;
  let ocean = oceanPixel(input, water, footprint);
  // Raindrops ring the open water, their crests a faint foam. Only this
  // draw binds the rain.
  let patter = rainPatter(ocean.normal, viewPosition, 1.0);
  let cover = waterCover(input.uv, input.rest, footprint, water.weights);
  // Where a film lies, its normal map tilts the surface along world x and z.
  let filmTilt = uniforms.normalMatrix * vec3f(cover.slope.x, 0.0, cover.slope.y);
  let normal = normalize(patter.normal + filmTilt * cover.amount);
  let foam = max(waterFoam(ocean, footprint.size, water), patter.crest * RAIN_RING_FOAM);
  // The unresolved slopes spread the microfacets: α² grows by their variance,
  // so the highlight they would have made widens rather than aliases. A cover
  // is a rough film over the water, and foam is over both. The sky and scene
  // reflections see a cover through the wet skin (COVER_SKIN_BLUR).
  let waterAlpha = sqrt(min(pow(perceptualRoughnessToAlpha(params.roughness), 2.0) + ocean.variance, 1.0));
  let coverAlpha = perceptualRoughnessToAlpha(max(cover.roughness, params.roughness));
  let foamAlpha = perceptualRoughnessToAlpha(FOAM_ROUGHNESS);
  let alpha = mix(mix(waterAlpha, coverAlpha, cover.amount), foamAlpha, foam);
  let skinAlpha = mix(waterAlpha, coverAlpha, COVER_SKIN_BLUR);
  let reflectRoughness = sqrt(mix(mix(waterAlpha, skinAlpha, cover.amount), foamAlpha, foam));
  let V = normalize(-viewPosition);
  let NoV = clamp(dot(normal, V), 1e-4, 1.0);
  let seen = refractedPixel(input, ocean.normal, water.depth);
  let transmittance = waterTransmittanceTo(water, select(water.depth, seenDepth(input, water, seen), front), NoV);

  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  // A dielectric whose diffuse lobe is the light the water scatters back: all
  // of it over deep water, none where the bed shows through. Foam is a rough,
  // bright diffuse layer over it.
  var surface: PbrSurface;
  // The scatter comes from under the surface, so it is lit along the
  // vertical, not by each ripple's tilt: shading it by the wave normal makes
  // painted plastic. The waves show through the reflection and the Fresnel.
  // Foam and the covers are surface layers, so they take the wave normal.
  let up = normalize(uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0));
  let trough = smoothstep(0.0, TROUGH_DEPTH, -input.height) * waves.grid.z;
  let scatter = water.scatter * (vec3f(1.0) - transmittance) * mix(1.0, TROUGH_SCATTER, trough);
  surface.normal = normalize(mix(up, normal, max(foam, cover.amount)));
  surface.specularNormal = normal;
  surface.geometricNormal = normal;
  surface.viewPosition = viewPosition;
  let film = mix(scatter, cover.albedo * mix(1.0, TROUGH_SCATTER, trough), cover.amount);
  surface.diffuseColor = mix(film, vec3f(FOAM_ALBEDO * mix(FOAM_TEXTURE_SHADE, 1.0, ocean.foamTexture)), foam);
  surface.f0 = vec3f(WATER_F0);
  surface.alpha = alpha;

  let lit = accumulatePbrLighting(
    surface,
    spotLightShadowParams.hasSpotShadow,
    spotLightShadowParams.lightIndex
  );

  let sunShadow = cloudShadowFactor * directionalShadowFactor;
  let direct = (lit.directionalDiffuse + lit.directionalSpecular) * sunShadow
             + lit.punctualDiffuse + lit.punctualSpecular
             + (lit.spotShadowDiffuse + lit.spotShadowSpecular) * spotShadowFactor;
  // A trough sees less sky than a crest.
  let skySeen = mix(1.0, TROUGH_SKY, trough);
  let ibl = evaluateIblTerms(surface, reflectRoughness);
  // Only deep water glows: where the bed shows, the light passes through.
  let glow = crestGlow(input.height, normal, V, water.scatter) * sunShadow
           * (1.0 - waterFresnel(NoV)) * (1.0 - foam) * (1.0 - cover.amount) * (vec3f(1.0) - transmittance);

  // Last, so every shadow and cube sample above runs in uniform control flow.
  if (water.coverage <= 0.0 || !facesCamera(front, input.viewPosition)) {
    discard;
  }
  if (waves.origin.w > 2.5 || waves.origin.w < -0.5) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  if (waves.origin.w > 1.5) {
    return vec4f(shoreDebug(input.rest, water.depth) * water.coverage, 1.0);
  }
  if (waves.origin.w > 0.5) {
    let churned = vec3f(saturate(ocean.churned), 0.0, 0.0);
    return vec4f((vec3f(saturate(ocean.coverage * FOAM_COVERAGE * water.foam)) + churned) * water.coverage, 1.0);
  }
  if (!front) {
    return vec4f(lightFromBelow(input, normal, foam, cover) * water.coverage, 1.0);
  }
  // What the surface mirrors of the opaque scene takes the cube's place.
  let reflection = screenReflection(viewPosition, normal, input.Position.xy, reflectRoughness, i32(waves.grid.w));
  let specular = mix(ibl.specular, reflection.colour * ibl.reflectance, reflection.confidence);
  let indirect = (ibl.diffuse + specular) * skySeen;
  return vec4f((direct + indirect + glow) * water.coverage, 1.0);
}

// The surface seen from below: the sky through Snell's window where no scene
// stands in front of it, the water below mirrored outside it, and the foam,
// a dim layer lit by the light through it.
fn lightFromBelow(input: VertexOutput, N: vec3f, foam: f32, cover: WaterCover) -> vec3f {
  let below = fromBelow(input.viewPosition, N);
  let toWorld = mat3x3f(iblParams.viewToWorld[0].xyz, iblParams.viewToWorld[1].xyz, iblParams.viewToWorld[2].xyz);
  // The cube holds irradiance over π.
  let sky = textureSampleLevel(iblIrradianceMap, iblSampler, vec3f(0.0, 1.0, 0.0), 0.0).rgb * WATER_PI;
  var window = vec3f(0.0);
  if (below.fresnel < 1.0) {
    let skySeen = textureSampleLevel(iblSpecularMap, iblSampler, toWorld * below.exit, 0.0).rgb;
    window = skySeen * (1.0 - sceneAbove(input, below).w) * (1.0 - below.fresnel);
  }
  let bedBelow = cameraWaterDepth() + cameraBedBelow();
  let mirror = waterInScatter(normalize(toWorld * below.mirror), 0.0, bedBelow, ENDLESS_WATER, sky) * below.fresnel;
  let lit = (underWater.sun.rgb * underWater.sun.a + sky) / WATER_PI;
  let foamLight = FOAM_ALBEDO * FOAM_BELOW * lit;
  // A cover is a dark film overhead: little of the light through it gets in.
  let coverLight = cover.albedo * COVER_BELOW * lit;
  let open = mix((window + mirror) * iblParams.intensity, coverLight, cover.amount);
  return mix(open, foamLight, foam);
}
