// A stream: a ribbon along its path, its surface a little below the ground
// there, in the channel carved under it. It shows the refraction capture
// through it, bent by its ripples, under what the sky and sun reflect.
// Ripples and foam move downstream at the stream's speed: lace of the foam
// texture where the water thins against the ground, and more of it on steep
// water.
//
// The ribbon's uv is (metres across from the centre line at full flow, metres
// downstream at the stream's speed), its normal attribute the direction
// downstream in world x and z, with the drop per metre along it in y, and its
// share the part of the stream's flow it carries there: it narrows and
// shallows with it. Its width swells and pinches along it, and its banks
// fray, by noise over the world. The ribbon keeps a
// least width on screen, and draws a little toward the eye so the coarser
// distant terrain does not bury it.

const HAS_FOLIAGE_SHADING: bool = false;

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/cloud-shadow.wgsl"
#include "./shader-lib/pcf.wgsl"
#include "./shader-lib/directional-shadow.wgsl"
#include "./shader-lib/spot-light-shadow.wgsl"

struct Uniforms {
  normalMatrix: mat3x3f,
  projMatrix : mat4x4f,
  modelViewMatrix : mat4x4f,
  selected: f32,
  previousModelViewMatrix: mat4x4f,
}

struct StreamParams {
  // Seconds on a looping clock.
  time: f32,
  // Metres a second the surface moves downstream.
  speed: f32,
  // Metres from the centre line to the banks.
  halfWidth: f32,
  _pad: f32,
}

struct VertexInput {
  @location(0) position : vec4f,
  @location(1) uv : vec2f,
  @location(2) downstream : vec3f,
  @location(3) share : vec2f,
}

struct VertexOutput {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
  @location(1) viewPosition : vec3f,
  @location(2) up : vec3f,
  @location(3) downstream : vec3f,
  @location(4) motionClip : vec4f,
  @location(5) motionPreviousClip : vec4f,
  // Metres from the centre line to the banks as drawn.
  @location(6) halfWidth : f32,
  // Metres the surface drops per metre downstream.
  @location(7) drop : f32,
  // World x and z.
  @location(9) world : vec2f,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<uniform> frameMotion : FrameMotion;
@group(1) @binding(0) var<uniform> stream : StreamParams;
// The opaque scene behind: rgb the colour, a the view depth in metres.
@group(1) @binding(1) var refraction : texture_2d<f32>;
// The water's tiling foam, with the repeating linear sampler.
@group(1) @binding(2) var foamMap : texture_2d<f32>;
@group(1) @binding(3) var foamSampler : sampler;
// The water's tangent-space normal map.
@group(1) @binding(4) var normalMap : texture_2d<f32>;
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

// Air to water at normal incidence.
const STREAM_F0: f32 = 0.02;
const STREAM_ROUGHNESS: f32 = 0.08;
// Ripples: the water normal map over NORMAL_TILE metres, stretched
// NORMAL_STRETCH times along the flow, and again over NORMAL_TILE_SECOND,
// turned and moving at NORMAL_SECOND_SPEED of the stream's speed so the two
// do not move as one. RIPPLE_SLOPE scales the tilt they give. The map's
// alpha is height: the surface rises and falls RIPPLE_HEIGHT metres about
// its rest, so where the bed comes near it the waterline breaks up.
const NORMAL_TILE: f32 = 8.5;
const NORMAL_STRETCH: f32 = 1.6;
const NORMAL_TILE_SECOND: f32 = 0.9;
const NORMAL_SECOND_SPEED: f32 = 0.7;
const NORMAL_SECOND_SHARE: f32 = 0.7;
const RIPPLE_SLOPE: f32 = 0.5;
const RIPPLE_HEIGHT: f32 = 0.04;
// Metres the ground sinks under the middle of the stream (STREAM_CARVE in
// StreamMap.ts), and the surface sits below the ground along its path
// (STREAM_SURFACE_SINK).
const CHANNEL_CARVE: f32 = 0.4;
const SURFACE_SINK: f32 = 0.15;
// Metres of water over which the waterline fades in.
const WATERLINE_SOFT: f32 = 0.01;
// Metres inside the banks over which the water fades into them.
const BANK_FADE: f32 = 0.5;
// Air over water's index of refraction.
const AIR_TO_WATER: f32 = 0.75;
// The ripples' tilt is scaled by this for refraction, and the bent ray
// followed at least this many metres: a stream a few centimetres deep would
// barely bend what lies under it.
const BEND_GAIN: f32 = 3.0;
const MIN_BEND_DEPTH: f32 = 0.5;
// Metres of water over the ground over which contact foam fades in and out
// again: none on the ground itself, most just off it. CONTACT_FOAM is the
// share of the foam texture it shows at most.
const CONTACT_FOAM_IN: f32 = 0.005;
const CONTACT_FOAM_OUT: f32 = 0.03;
const CONTACT_FOAM: f32 = 0.5;
// Share of the foam texture fully white water shows.
const RAPIDS_COVER: f32 = 0.6;
// The foam texture over FOAM_TILE metres, stretched FOAM_STRETCH times along
// the flow, and again over FOAM_TILE_LARGE turned, FOAM_LARGE_SHARE of it.
// FOAM_SOFT is the texture range its coverage edge fades over.
const FOAM_TILE: f32 = 6.5;
const FOAM_STRETCH: f32 = 1.0;
const FOAM_TILE_LARGE: f32 = 4.0;
const FOAM_LARGE_SHARE: f32 = 0.4;
const FOAM_SOFT: f32 = 0.3;
// Below the eye's view of the water the steep gap along the view ray says
// nothing of its depth: between these cosines to the up axis the bed depth
// takes over.
const GRAZING_LOW: f32 = 0.1;
const GRAZING_HIGH: f32 = 0.3;
// Share of the sky reflected where the reflected ray runs along the ground,
// where the banks stand in it, and the rise at which the sky shows in full.
const LOW_SKY: f32 = 0.35;
const OPEN_SKY_RISE: f32 = 0.3;
// How much more the ripples tilt on fully white water.
const RAPIDS_RIPPLE: f32 = 2.0;
// Width goes as flow^0.5. The least half-width drawn
// at full flow (MIN_DRAWN_WIDTH in stream.rs); a dying stream still narrows
// from it to nothing.
const MIN_HALF_WIDTH: f32 = 1.0;
const WIDTH_PER_SHARE_EXPONENT: f32 = 0.5;
// Sun highlight sharpness.
const SUN_GLINT_POWER: f32 = 400.0;
// Least half-width, in metres per metre from the eye: a few pixels.
const MIN_HALF_WIDTH_PER_METRE: f32 = 0.002;
// Metres the ribbon draws toward the eye, and more per metre away from it.
const PULL: f32 = 0.15;
const PULL_PER_METRE: f32 = 0.01;
// Drop per metre over which the water turns white, and the foam's albedo.
const WHITE_DROP_START: f32 = 0.08;
const WHITE_DROP_FULL: f32 = 0.5;
const FOAM_ALBEDO: f32 = 0.8;
// Metres over which the width swells and pinches, and its least and most
// share of the width the flow gives.
const SWELL_LENGTH: f32 = 9.0;
const SWELL_LEAST: f32 = 0.7;
const SWELL_MOST: f32 = 1.3;
// Share of the half-width the banks fray inward by, over two scales of
// metres.
const FRAY: f32 = 0.35;
const FRAY_COARSE: f32 = 2.5;
const FRAY_FINE: f32 = 0.7;

fn latticeHash(cell: vec2f) -> f32 {
  let c = cell - 289.0 * floor(cell / 289.0);
  return fract(sin(dot(c, vec2f(127.1, 311.7))) * 43758.5453);
}

// Smooth value noise, 0..1.
fn valueNoise(p: vec2f) -> f32 {
  let cell = floor(p);
  let f = p - cell;
  let u = f * f * (3.0 - 2.0 * f);
  let a = latticeHash(cell);
  let b = latticeHash(cell + vec2f(1.0, 0.0));
  let c = latticeHash(cell + vec2f(0.0, 1.0));
  let d = latticeHash(cell + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

@vertex
fn vs(input: VertexInput) -> VertexOutput {
  var output : VertexOutput;
  let flow = vec3f(input.downstream.x, 0.0, input.downstream.z);
  let across = vec3f(-flow.z, 0.0, flow.x);
  let centre = input.position.xyz - across * input.uv.x;
  let eye = length((uniforms.modelViewMatrix * vec4f(centre, 1.0)).xyz);
  let share = max(input.share.x, 1e-4);
  let swell = mix(SWELL_LEAST, SWELL_MOST, valueNoise(centre.xz / SWELL_LENGTH));
  let half = max(stream.halfWidth, MIN_HALF_WIDTH) * swell * pow(share, WIDTH_PER_SHARE_EXPONENT);
  let drawnHalf = max(half, MIN_HALF_WIDTH_PER_METRE * eye);
  let side = input.uv.x / max(stream.halfWidth, 1e-4) * drawnHalf;
  let position = centre + across * side + vec3f(0.0, -SURFACE_SINK, 0.0);

  let mvSurface = uniforms.modelViewMatrix * vec4f(position, 1.0);
  let pull = min(PULL + PULL_PER_METRE * eye, 0.5 * length(mvSurface.xyz));
  let mvPosition = vec4f(mvSurface.xyz - normalize(mvSurface.xyz) * pull, 1.0);
  let clip = uniforms.projMatrix * mvPosition;
  output.position = motionJitter(clip);
  output.motionClip = clip;
  output.motionPreviousClip = motionPreviousClip((uniforms.previousModelViewMatrix * vec4f(position, 1.0)).xyz);
  output.viewPosition = mvSurface.xyz;
  output.uv = vec2f(side, input.uv.y);
  output.up = uniforms.normalMatrix * vec3f(0.0, 1.0, 0.0);
  output.downstream = uniforms.normalMatrix * flow;
  output.halfWidth = drawnHalf;
  output.drop = input.downstream.y;
  output.world = position.xz;
  return output;
}

// The ripples at (across, along) metres, the pattern moving with the water.
struct Ripple {
  // (d/d across, d/d along).
  slope: vec2f,
  // Metres above the surface's rest.
  height: f32,
}

fn ripple(across: f32, along: f32) -> Ripple {
  let s = along - stream.time * stream.speed;
  let firstTexel = textureSample(normalMap, foamSampler, vec2f(across, s / NORMAL_STRETCH) / NORMAL_TILE);
  let turn = mat2x2f(0.8, 0.6, -0.6, 0.8);
  let s2 = along - stream.time * stream.speed * NORMAL_SECOND_SPEED;
  let secondTexel = textureSample(normalMap, foamSampler, turn * vec2f(across, s2) / NORMAL_TILE_SECOND);
  let first = firstTexel.xyz * 2.0 - 1.0;
  let second = secondTexel.xyz * 2.0 - 1.0;
  let a = first.xy / max(first.z, 0.2);
  let b = transpose(turn) * (second.xy / max(second.z, 0.2));
  var out: Ripple;
  out.slope = (a + NORMAL_SECOND_SHARE * b) * RIPPLE_SLOPE;
  let height = (firstTexel.a - 0.5) + NORMAL_SECOND_SHARE * (secondTexel.a - 0.5);
  out.height = height / (1.0 + NORMAL_SECOND_SHARE) * 2.0 * RIPPLE_HEIGHT;
  return out;
}

fn screenUV(view: vec3f) -> vec2f {
  let clip = uniforms.projMatrix * vec4f(view, 1.0);
  let ndc = clip.xy / clip.w;
  return vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

// Metres the surface stands above the scene seen through it at the capture's
// texel `pixel`: below zero, that ground stands out of the water.
fn heightAbove(input: VertexOutput, pixel: vec2i, up: vec3f) -> f32 {
  let behind = textureLoad(refraction, pixel, 0).a;
  let near = max(-input.viewPosition.z, 1e-4);
  let path = length(input.viewPosition) * (behind / near - 1.0);
  return path * abs(dot(normalize(input.viewPosition), up));
}

// Metres of water over the ground seen at the capture's texel `pixel`, from
// the gap between the surface and the scene behind it along the view ray;
// `rest`, the depth the channel gives, where the ray runs too near level to
// tell.
fn thicknessAt(input: VertexOutput, pixel: vec2i, up: vec3f, rest: f32) -> f32 {
  let behind = textureLoad(refraction, pixel, 0).a;
  let near = max(-input.viewPosition.z, 1e-4);
  let path = length(input.viewPosition) * max(behind / near - 1.0, 0.0);
  let steep = abs(dot(normalize(input.viewPosition), up));
  return mix(rest, path * steep, smoothstep(GRAZING_LOW, GRAZING_HIGH, steep));
}

// The foam texture at `flowing` (metres across, metres downstream), 0..1.
fn foamTexture(flowing: vec2f) -> f32 {
  let small = textureSample(foamMap, foamSampler, vec2f(flowing.x, flowing.y / FOAM_STRETCH) / FOAM_TILE).r;
  let turn = mat2x2f(0.8, 0.6, -0.6, 0.8) * (1.0 / FOAM_TILE_LARGE);
  let large = textureSample(foamMap, foamSampler, turn * flowing).r;
  return mix(small, large, FOAM_LARGE_SHARE);
}

// The capture's texel seen through the water at the pixel, the ray bent by N
// and followed `reach` metres. It moves by how far that lands from where a
// flat surface bends it. A texel in front of the water is not under it, so
// the pixel keeps its own.
fn refractedPixel(input: VertexOutput, N: vec3f, up: vec3f, reach: f32) -> vec2i {
  let size = vec2i(textureDimensions(refraction));
  let pixel = vec2i(input.position.xy);
  let direction = normalize(input.viewPosition);
  let bent = screenUV(input.viewPosition + refract(direction, N, AIR_TO_WATER) * reach);
  let level = screenUV(input.viewPosition + refract(direction, up, AIR_TO_WATER) * reach);
  let shifted = clamp(pixel + vec2i(round((bent - level) * vec2f(size))), vec2i(0), size - 1);
  let behind = textureLoad(refraction, shifted, 0).a;
  return select(pixel, shifted, behind > -input.viewPosition.z);
}

@fragment
fn fs(input: VertexOutput) -> SceneFragment {
  sceneMotion = motionVector(input.motionClip, input.motionPreviousClip);

  let up = normalize(input.up);
  let along = normalize(input.downstream - up * dot(input.downstream, up));
  let across = cross(along, up);
  let white = smoothstep(WHITE_DROP_START, WHITE_DROP_FULL, input.drop);
  let waves = ripple(input.uv.x, input.uv.y);
  let slope = waves.slope * (1.0 + RAPIDS_RIPPLE * white);
  let normalizedNormal = normalize(up - across * slope.x - along * slope.y);
  let normal = up;
  let viewPosition = input.viewPosition;

  #include "./shader-lib/total-lighting.frag.wgsl"
  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  let V = normalize(-viewPosition);
  let NoV = clamp(dot(normalizedNormal, V), 1e-4, 1.0);
  let worldN = normalize((iblParams.viewToWorld * vec4f(normalizedNormal, 0.0)).xyz);
  let worldR = normalize((iblParams.viewToWorld * vec4f(reflect(-V, normalizedNormal), 0.0)).xyz);
  let lod = STREAM_ROUGHNESS * iblParams.maxSpecularMip;
  let skyShare = mix(LOW_SKY, 1.0, smoothstep(0.0, OPEN_SKY_RISE, worldR.y));
  let sky = textureSampleLevel(iblSpecularMap, iblSampler, worldR, lod).rgb * iblParams.intensity * skyShare;
  let ambient = textureSampleLevel(iblIrradianceMap, iblSampler, worldN, 0.0).rgb * iblParams.intensity;
  let ab = textureSampleLevel(iblBrdfLut, iblSampler, vec2f(NoV, STREAM_ROUGHNESS), 0.0).rg;
  let fresnel = STREAM_F0 * ab.x + ab.y;

  let sunShadow = cloudShadowFactor * directionalShadowFactor;
  var glint = vec3f(0.0);
  for (var i: u32 = 0u; i < lighting.numLights; i++) {
    let light = lighting.lights[i];
    if (light.lightType == 1.0) {
      let H = normalize(-light.positionOrDirection + V);
      glint += pow(max(dot(normalizedNormal, H), 0.0), SUN_GLINT_POWER) * light.intensity * light.color;
    }
  }
  let lit = directionalLight * sunShadow + otherLight + shadowCastingSpotContrib * spotShadowFactor + ambient;

  let pixel = vec2i(input.position.xy);
  let across01 = saturate(abs(input.uv.x) / max(input.halfWidth, 1e-3));
  let channel = max(CHANNEL_CARVE * (1.0 - across01 * across01) - SURFACE_SINK, 0.0);
  let thickness = thicknessAt(input, pixel, up, channel) + waves.height;
  let bentNormal = normalize(up + (normalizedNormal - up) * BEND_GAIN);
  let bent = refractedPixel(input, bentNormal, up, max(thickness, MIN_BEND_DEPTH));
  let under = textureLoad(refraction, bent, 0).rgb;
  let reflected = sky * fresnel + glint * fresnel * sunShadow;
  let water = under * (1.0 - fresnel) + reflected;

  let fray = 0.6 * valueNoise(input.world / FRAY_COARSE) + 0.4 * valueNoise(input.world / FRAY_FINE);
  let bank = input.halfWidth * (1.0 - FRAY * fray);
  let fade = min(BANK_FADE, 0.5 * bank);
  let edge = 1.0 - smoothstep(bank - fade, bank, abs(input.uv.x));

  let flowing = vec2f(input.uv.x, input.uv.y - stream.time * stream.speed);
  let lace = foamTexture(flowing);
  let thin = smoothstep(0.0, CONTACT_FOAM_IN, thickness) * (1.0 - smoothstep(CONTACT_FOAM_IN, CONTACT_FOAM_OUT, thickness));
  let cover = max(CONTACT_FOAM * thin, RAPIDS_COVER * white);
  let foam = smoothstep(1.0 - cover, 1.0 - cover + FOAM_SOFT, lace) * step(1e-3, cover);

  sceneReactive = 1.0;
  let covered = smoothstep(0.0, WATERLINE_SOFT, heightAbove(input, pixel, up) + waves.height);
  return sceneFragment(vec4f(mix(water, FOAM_ALBEDO * lit, foam), edge * covered));
}
