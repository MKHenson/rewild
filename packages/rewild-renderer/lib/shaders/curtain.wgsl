// A stream's curtain: the sheet its water falls in from a lip to where the
// ground eases, flying where the ground falls away and sliding down it where
// it is steep. Clear and glassy at the lip, it breaks into white water as it
// falls.
// Strands of thicker water hang down it, and streaks run down them at the
// speed of the falling water. Its edges fray and its foot fades into the
// splash.
//
// It is as wide as the stream ribbon draws the water at the lip, by the same
// sum, and widens toward its foot.
//
// The sheet's uv is (metres across from the middle at the widest the ribbon
// draws, seconds since the water left the lip), its normal attribute the direction the water moves in, and
// its falls (metres down the sheet to its foot, metres fallen). It draws a
// little toward the eye, as the stream does, so coarser distant terrain does
// not bury where it lies on the ground.

const HAS_FOLIAGE_SHADING: bool = false;

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/lod-fade.wgsl"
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

struct CurtainParams {
  // Seconds on a looping clock.
  time: f32,
  // Metres from the stream's centre line to its banks (halfWidth in
  // stream.wgsl).
  halfWidth: f32,
  // Metres a second the water leaves the lip at.
  speed: f32,
  // Metres the sheet falls.
  drop: f32,
  // Linear colour of light the water scatters back out.
  scatter: vec4f,
  // Share of DRAWN_MARGIN, and of the stream's flow, at the lip.
  margin: f32,
  share: f32,
}

struct VertexInput {
  @location(0) position : vec4f,
  @location(1) uv : vec2f,
  @location(2) fall : vec3f,
  @location(3) falls : vec2f,
}

struct VertexOutput {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
  @location(1) viewPosition : vec3f,
  @location(2) normal : vec3f,
  @location(3) falls : vec2f,
  @location(4) motionClip : vec4f,
  @location(5) motionPreviousClip : vec4f,
  // Metres from the middle to the edge at the lip, as drawn.
  @location(6) halfWidth : f32,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<uniform> frameMotion : FrameMotion;
@group(1) @binding(0) var<uniform> curtain : CurtainParams;
// The water's tiling foam, with the repeating linear sampler.
@group(1) @binding(1) var foamMap : texture_2d<f32>;
@group(1) @binding(2) var foamSampler : sampler;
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

// Air to water at normal incidence, and the sheet's roughness.
const CURTAIN_F0: f32 = 0.02;
const CURTAIN_ROUGHNESS: f32 = 0.15;
// Share the sheet widens by from lip to foot (SPREAD in StreamCurtains.ts).
const SPREAD: f32 = 0.25;
// Strands: value noise STRAND_WIDTH metres across, changing over
// STRAND_SECONDS. Streaks: value noise STREAK_WIDTH metres across, STREAK_RATE
// a second of the water's fall. Both run down with the water.
const STRAND_WIDTH: f32 = 0.45;
const STRAND_SECONDS: f32 = 3.0;
const STREAK_WIDTH: f32 = 0.12;
const STREAK_RATE: f32 = 7.0;
// Bubbles: the foam texture over FOAM_TILE metres across, FOAM_RATE tiles a
// second of the water's fall, opaque from FOAM_BUBBLE_HIGH. Its gaps shade
// down to FOAM_GAP_SHADE of the rims.
const FOAM_TILE: f32 = 1.2;
const FOAM_RATE: f32 = 2.5;
const FOAM_BUBBLE_HIGH: f32 = 0.8;
const FOAM_GAP_SHADE: f32 = 0.4;
const FOAM_ALBEDO: f32 = 0.75;
// Metres the water falls before it is fully white, and how white it starts.
const WHITE_FALL: f32 = 2.5;
const WHITE_AT_LIP: f32 = 0.15;
// The glassy water's least opacity, and the white water's least and most.
const GLASS_ALPHA: f32 = 0.3;
const WHITE_ALPHA_LOW: f32 = 0.45;
const WHITE_ALPHA_HIGH: f32 = 0.95;
// Share of the half-width the edges fray inward by, over FRAY_WIDTH metres
// along the edge, and the share of the half-width they fade over.
const FRAY: f32 = 0.3;
const FRAY_WIDTH: f32 = 0.6;
const EDGE_FADE: f32 = 0.25;
// Seconds over which the sheet fades in from its lip, about the time the
// water takes to cross the ribbon's fade out past the lip (CURTAIN_OVERLAP in
// StreamCurtains.ts), LIP_RAGGED more or less across it by noise over
// LIP_RAGGED_WIDTH metres, and the metres down the sheet over which it fades
// into its foot.
const LIP_FADE: f32 = 0.25;
const LIP_RAGGED: f32 = 0.7;
const LIP_RAGGED_WIDTH: f32 = 0.5;
const FOOT_FADE: f32 = 2.5;
// The stream ribbon's width at the lip, as stream.wgsl sums it: its least
// half-width, the margin drawn past its banks, the swell over SWELL_LENGTH
// metres, its narrowing with the flow, and its least half-width on screen.
const MIN_HALF_WIDTH: f32 = 1.0;
const DRAWN_MARGIN: f32 = 3.5;
const SWELL_LENGTH: f32 = 9.0;
const SWELL_LEAST: f32 = 0.7;
const SWELL_MOST: f32 = 1.0;
const WIDTH_PER_SHARE_EXPONENT: f32 = 0.5;
const MIN_HALF_WIDTH_PER_METRE: f32 = 0.002;
// Metres the sheet draws toward the eye, and more per metre away from it
// (PULL and PULL_PER_METRE in stream.wgsl).
const PULL: f32 = 0.15;
const PULL_PER_METRE: f32 = 0.01;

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
  let over = normalize(vec3f(input.fall.x, 0.0, input.fall.z) + vec3f(1e-5, 0.0, 0.0));
  let across = vec3f(-over.z, 0.0, over.x);
  // Each row's middle, on the stream's path: the swell is read there, as the
  // ribbon reads it on its centre line, so the two meet at the lip and foot.
  let centre = input.position.xyz - across * input.uv.x;
  let widest = max(curtain.halfWidth, MIN_HALF_WIDTH) + DRAWN_MARGIN * curtain.margin;
  let swell = mix(SWELL_LEAST, SWELL_MOST, valueNoise(centre.xz / SWELL_LENGTH));
  let half = widest * swell * pow(max(curtain.share, 1e-4), WIDTH_PER_SHARE_EXPONENT);
  let centreEye = length((uniforms.modelViewMatrix * vec4f(centre, 1.0)).xyz);
  let drawnHalf = max(half, MIN_HALF_WIDTH_PER_METRE * centreEye);
  let side = input.uv.x * drawnHalf / widest;
  let position = centre + across * side;
  let mvSurface = uniforms.modelViewMatrix * vec4f(position, 1.0);
  let eye = length(mvSurface.xyz);
  let pull = min(PULL + PULL_PER_METRE * eye, 0.5 * eye);
  let mvPosition = vec4f(mvSurface.xyz - normalize(mvSurface.xyz) * pull, 1.0);
  let clip = uniforms.projMatrix * mvPosition;
  output.position = motionJitter(clip);
  output.motionClip = clip;
  output.motionPreviousClip = motionPreviousClip((uniforms.previousModelViewMatrix * vec4f(position, 1.0)).xyz);
  output.viewPosition = mvSurface.xyz;
  output.normal = uniforms.normalMatrix * normalize(cross(across, input.fall));
  output.uv = vec2f(side, input.uv.y);
  output.falls = input.falls;
  output.halfWidth = drawnHalf;
  return output;
}

@fragment
fn fs(input: VertexOutput) -> SceneFragment {
  sceneMotion = motionVector(input.motionClip, input.motionPreviousClip);

  let viewPosition = input.viewPosition;
  let V = normalize(-viewPosition);
  var facing = normalize(input.normal);
  if (dot(facing, V) < 0.0) {
    facing = -facing;
  }
  let normalizedNormal = facing;
  let normal = facing;

  #include "./shader-lib/total-lighting.frag.wgsl"
  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  let NoV = clamp(dot(normalizedNormal, V), 1e-4, 1.0);
  let worldN = normalize((iblParams.viewToWorld * vec4f(normalizedNormal, 0.0)).xyz);
  let worldR = normalize((iblParams.viewToWorld * vec4f(reflect(-V, normalizedNormal), 0.0)).xyz);
  let sky = textureSampleLevel(iblSpecularMap, iblSampler, worldR, CURTAIN_ROUGHNESS * iblParams.maxSpecularMip).rgb * iblParams.intensity;
  let ambient = textureSampleLevel(iblIrradianceMap, iblSampler, worldN, 0.0).rgb * iblParams.intensity;
  let ab = textureSampleLevel(iblBrdfLut, iblSampler, vec2f(NoV, CURTAIN_ROUGHNESS), 0.0).rg;
  let fresnel = CURTAIN_F0 * ab.x + ab.y;
  let sunShadow = cloudShadowFactor * directionalShadowFactor;
  let lit = directionalLight * sunShadow + otherLight + shadowCastingSpotContrib * spotShadowFactor + ambient;

  let across = input.uv.x;
  // Time the water at this point left the lip: features keep it as they fall.
  let left = curtain.time - input.uv.y;
  let strands = valueNoise(vec2f(across / STRAND_WIDTH, left / STRAND_SECONDS));
  let streaks = valueNoise(vec2f(across / STREAK_WIDTH, left * STREAK_RATE));
  let thick = smoothstep(0.25, 0.75, 0.6 * strands + 0.4 * streaks);
  let bubbles = textureSample(foamMap, foamSampler, vec2f(across / FOAM_TILE, left * FOAM_RATE)).r;

  let white = mix(WHITE_AT_LIP, 1.0, smoothstep(0.0, WHITE_FALL, input.falls.y));
  let glassy = mix(curtain.scatter.rgb * lit, sky, fresnel);
  let foamColour = FOAM_ALBEDO * lit * mix(FOAM_GAP_SHADE, 1.0, bubbles);
  let colour = mix(glassy, foamColour, white * mix(0.5, 1.0, thick));
  let glassAlpha = GLASS_ALPHA + (1.0 - GLASS_ALPHA) * fresnel;
  let whiteAlpha = mix(WHITE_ALPHA_LOW, WHITE_ALPHA_HIGH, thick * smoothstep(0.0, FOAM_BUBBLE_HIGH, bubbles));
  var alpha = mix(glassAlpha, whiteAlpha, white);

  let share = saturate(input.falls.y / max(curtain.drop, 1e-3));
  let half = input.halfWidth * (1.0 + SPREAD * share);
  let fray = valueNoise(vec2f(sign(across) * 17.0, left * STREAK_RATE * 0.25) + vec2f(0.0, across / FRAY_WIDTH));
  let edge = half * (1.0 - FRAY * fray);
  alpha *= 1.0 - smoothstep(edge * (1.0 - EDGE_FADE), edge, abs(across));
  let ragged = 1.0 + LIP_RAGGED * (2.0 * valueNoise(vec2f(across / LIP_RAGGED_WIDTH, 3.1)) - 1.0);
  alpha *= smoothstep(0.0, LIP_FADE * ragged, input.uv.y);
  alpha *= smoothstep(0.0, FOOT_FADE, input.falls.x);

  sceneReactive = 1.0;
  return sceneFragment(vec4f(colour, saturate(alpha)));
}
