// A stream: a ribbon along its path, its surface a little below the ground
// there, in the channel carved under it. It shows the refraction capture
// through it, bent by its ripples, under what it mirrors of the scene on
// screen, the sky where that misses, and the sun. Its surface rises and falls
// over bumps from the water normal map's height. Bumps, ripples and foam move
// downstream at the stream's speed. Foam lies in thin streaks along the
// flow that hold still while its bubbles run through them: in the wake below
// what stands near or out of fast water, on its bump crests, and on steep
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

// DEBUG: 0 off, 1 wake strength in red and the lanes' foam in green,
// 2 wake strength in bands, 3 the foam's final opacity.
const FOAM_DEBUG: i32 = 0;

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/lod-fade.wgsl"
#include "./shader-lib/screen-reflection.wgsl"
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
  // Steps the reflected ray marches across the screen, 0 for the sky alone.
  reflectionSteps: f32,
  // The water's absorption plus turbidity per metre, per channel.
  extinction: vec4f,
  // Linear colour of light the water scatters back out.
  scatter: vec4f,
}

struct VertexInput {
  @location(0) position : vec4f,
  @location(1) uv : vec2f,
  @location(2) downstream : vec3f,
  // (share of the flow, share of DRAWN_MARGIN, opacity: none where it runs
  // under a curtain's ends).
  @location(3) share : vec3f,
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
  // The bumps' slope: (d/d across, d/d downstream).
  @location(10) bumpSlope : vec2f,
  // The bump's height mapped to -1..1.
  @location(11) bumpRise : f32,
  // Metres the bumps lift the surface above its rest.
  @location(12) bumpHeight : f32,
  // Opacity: none where it runs under a curtain's ends.
  @location(13) opacity : f32,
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
// The second set fades out from SECOND_FADE_NEAR to SECOND_FADE_FAR metres
// from the eye, where it reads as noise.
const NORMAL_TILE: f32 = 12.0;
const NORMAL_STRETCH: f32 = 1.6;
const NORMAL_TILE_SECOND: f32 = 3.5;
const NORMAL_SECOND_SPEED: f32 = 0.7;
const NORMAL_SECOND_SHARE: f32 = 0.7;
const SECOND_FADE_NEAR: f32 = 15.0;
const SECOND_FADE_FAR: f32 = 60.0;
// The water's colour: its extinction over the path the light takes down to
// the bed and back up the view ray, TINT times. The light it takes scatters
// back as the water's own colour.
const TINT: f32 = 1.0;
const MIN_PATH_NOV: f32 = 0.2;
const RIPPLE_SLOPE: f32 = 0.5;
const RIPPLE_HEIGHT: f32 = 0.04;
// Bumps: the water normal map's height over BUMP_TILE metres across,
// stretched BUMP_STRETCH times along the flow, mapped to -1..1 and scaled
// to BUMP_HEIGHT metres, BUMP_RAPIDS times more on fully white water. The
// vertices rise and fall with it, read at the mip whose texels are
// BUMP_SPACING metres apart, the ribbon's vertex spacing, so it stays smooth
// between them.
const BUMP_TILE: f32 = 6.0;
const BUMP_STRETCH: f32 = 2.0;
const BUMP_HEIGHT: f32 = 0.07;
const BUMP_RAPIDS: f32 = 1.5;
const BUMP_SPACING: f32 = 0.5;
// Metres the ground sinks under the middle of the stream (STREAM_CARVE in
// StreamMap.ts), and the surface sits below the ground along its path
// (STREAM_SURFACE_SINK).
const CHANNEL_CARVE: f32 = 0.4;
const SURFACE_SINK: f32 = 0.05;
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
// ---------------------------------------------------------------------------
// FOAM
//
// Foam is drawn in three layers, each feeding the next:
//
//   1. WHERE it can lie: two patterns of thin lines along the flow.
//      - Lanes (the STREAK_ constants): long lines that hold still on the
//        bed, the stream's standing foam lines. A lane shows only where
//        something gives it "cover": steep water or bump crests.
//      - Wake lines (the WAKE_LINE_ constants): finer lines, shown only
//        downstream of something that stands in the water, such as a rock.
//   2. HOW MUCH of a line shows: "cover", 0..1. Each source of foam (steep
//      water, crests, wakes) gives a cover. Low cover shows only the lines'
//      middles. High cover widens and joins them. Clumps then break the lines
//      into pieces that run downstream with the water, so the foam moves
//      while its lines stay put.
//   3. WHAT it looks like: the foam texture's bubbles fill whatever shows,
//      setting its opacity and shade (the FOAM_ constants, and FOAM_ALBEDO
//      further down).
// ---------------------------------------------------------------------------

// Lanes: the standing foam lines. Ridges of value noise STREAK_WIDTH metres
// across and STREAK_LENGTH metres downstream, raised to STREAK_SHARPNESS so
// they narrow to their middles. They drift STREAK_DRIFT of the stream's speed
// (0 holds them still). Where a cover shows them, their edge fades over
// STREAK_SOFT.
const STREAK_WIDTH: f32 = 0.6;
const STREAK_LENGTH: f32 = 12.0;
const STREAK_SOFT: f32 = 0.12;
const STREAK_DRIFT: f32 = 0.0;
const STREAK_SHARPNESS: f32 = 3.0;

// Clumps: what moves. Value noise CLUMP_WIDTH metres across and CLUMP_LENGTH
// metres downstream, running at the stream's speed, from CLUMP_LOW to
// CLUMP_HIGH. It breaks CLUMP_SHARE of every shown lane and wake line into
// pieces (0 leaves the lines solid).
const CLUMP_WIDTH: f32 = 0.3;
const CLUMP_LENGTH: f32 = 0.8;
const CLUMP_LOW: f32 = 0.3;
const CLUMP_HIGH: f32 = 0.7;
const CLUMP_SHARE: f32 = 0.7;

// Cover from steep water: the lanes' cover on fully white water. White water
// is where the drop per metre passes WHITE_DROP_START, in full by
// WHITE_DROP_FULL. It shows at any speed.
const RAPIDS_COVER: f32 = 0.35;

// Cover from crests: where a bump's height, mapped to -1..1, is CREST_LOW to
// CREST_HIGH, up to CREST_FOAM more lane cover. 0 turns it off.
const CREST_FOAM: f32 = 0.3;
const CREST_LOW: f32 = 0.3;
const CREST_HIGH: f32 = 0.7;

// Speed: crests and wakes need fast water. None below CALM_SPEED metres a
// second, in full from ROUGH_SPEED. Wakes keep WAKE_CALM of themselves below
// CALM_SPEED.
const CALM_SPEED: f32 = 0.5;
const ROUGH_SPEED: f32 = 2.0;

// Wakes: foam trailing downstream of what stands in the water. Each pixel
// looks WAKE_TAPS times up to WAKE_LENGTH metres upstream in the refraction
// capture for ground within WAKE_DEPTH metres of the surface at rest, or out
// of it. Whatever the capture shows there is placed over the surface, and its
// distance upstream from the pixel sets the wake's strength, so a rock hiding
// the water behind it still counts as the rock. What lies more than
// WAKE_REACH metres to the side of the line upstream is left out, fading from
// half of that. A wake shows only while what makes it is on screen, weaker
// the further upstream that is. Its strength times WAKE_FOAM is the cover of
// the wake lines. Wakes fade from WAKE_BANK_START of the way to the bank,
// gone at the bank.
const WAKE_FOAM: f32 = 0.6;
const WAKE_DEPTH: f32 = 0.05;
const WAKE_LENGTH: f32 = 3.0;
const WAKE_TAPS: i32 = 6;
const WAKE_REACH: f32 = 0.5;
const WAKE_BANK_START: f32 = 0.5;
const WAKE_CALM: f32 = 0.4;

// Wake lines: ridges of value noise WAKE_LINE_WIDTH metres across and
// WAKE_LINE_LENGTH metres downstream, raised to WAKE_LINE_SHARPNESS. They hold
// still like the lanes, and the clumps run along them.
const WAKE_LINE_WIDTH: f32 = 0.35;
const WAKE_LINE_LENGTH: f32 = 3.0;
const WAKE_LINE_SHARPNESS: f32 = 1.0;

// Bubbles: the foam texture over FOAM_TILE metres, stretched FOAM_STRETCH
// times along the flow, moving with the water. Its holes, below
// FOAM_BUBBLE_LOW, stay clear. It is opaque from FOAM_BUBBLE_HIGH, up to
// FOAM_OPACITY. Its gaps shade down to FOAM_GAP_SHADE of the rims.
const FOAM_TILE: f32 = 1.5;
const FOAM_STRETCH: f32 = 1.5;
const FOAM_BUBBLE_LOW: f32 = 0.15;
const FOAM_BUBBLE_HIGH: f32 = 0.9;
const FOAM_OPACITY: f32 = 0.6;
const FOAM_GAP_SHADE: f32 = 0.35;

// Depth: lanes need water under them. None over less than FOAM_LEAST_DEPTH
// metres, in full from FOAM_FULL_DEPTH, so they part where the bed nearly
// breaks the surface. Wakes keep theirs, since they rise from such places.
const FOAM_LEAST_DEPTH: f32 = 0.0;
const FOAM_FULL_DEPTH: f32 = 0.03;
// ---------------------------------------------------------------------------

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
const FOAM_ALBEDO: f32 = 0.6;
// Metres over which the width swells and pinches, and its least and most
// share of the width the flow gives.
const SWELL_LENGTH: f32 = 9.0;
const SWELL_LEAST: f32 = 0.7;
const SWELL_MOST: f32 = 1.0;
// Metres each side it draws past the channel cut for it, so it covers the
// ground falling away beside it, times share.y: none at a run's ends
// (STREAM_DRAWN_MARGIN in StreamCurtains.ts).
const DRAWN_MARGIN: f32 = 3.5;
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

struct Bump {
  // Metres above the surface's rest.
  height: f32,
  // The map's height mapped to -1..1.
  rise: f32,
  // (d/d across, d/d downstream).
  slope: vec2f,
}

// The bumps at (across, along) metres, the pattern moving with the water,
// `gain` times BUMP_HEIGHT. The slope is the height's difference
// BUMP_SPACING either side on each axis.
fn bump(across: f32, along: f32, gain: f32) -> Bump {
  let s = along - stream.time * stream.speed;
  let scale = vec2f(1.0, 1.0 / BUMP_STRETCH) / BUMP_TILE;
  let size = f32(textureDimensions(normalMap).x);
  let lod = max(log2(BUMP_SPACING / BUMP_TILE * size), 0.0);
  let p = vec2f(across, s);
  let dx = vec2f(BUMP_SPACING, 0.0);
  let dy = vec2f(0.0, BUMP_SPACING);
  let metres = BUMP_HEIGHT * gain;
  let h = textureSampleLevel(normalMap, foamSampler, p * scale, lod).a;
  let east = textureSampleLevel(normalMap, foamSampler, (p + dx) * scale, lod).a;
  let west = textureSampleLevel(normalMap, foamSampler, (p - dx) * scale, lod).a;
  let north = textureSampleLevel(normalMap, foamSampler, (p + dy) * scale, lod).a;
  let south = textureSampleLevel(normalMap, foamSampler, (p - dy) * scale, lod).a;
  var out: Bump;
  out.rise = h * 2.0 - 1.0;
  out.height = out.rise * metres;
  out.slope = vec2f(east - west, north - south) * 2.0 / (2.0 * BUMP_SPACING) * metres;
  return out;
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
  let half = (max(stream.halfWidth, MIN_HALF_WIDTH) + DRAWN_MARGIN * input.share.y) * swell * pow(share, WIDTH_PER_SHARE_EXPONENT);
  let drawnHalf = max(half, MIN_HALF_WIDTH_PER_METRE * eye);
  let side = input.uv.x / max(stream.halfWidth, 1e-4) * drawnHalf;
  let white = smoothstep(WHITE_DROP_START, WHITE_DROP_FULL, input.downstream.y);
  let bumps = bump(side, input.uv.y, 1.0 + BUMP_RAPIDS * white);
  let position = centre + across * side + vec3f(0.0, bumps.height - SURFACE_SINK, 0.0);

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
  output.bumpSlope = bumps.slope;
  output.bumpRise = bumps.rise;
  output.bumpHeight = bumps.height;
  output.opacity = input.share.z;
  return output;
}

// The ripples at (across, along) metres, the pattern moving with the water.
struct Ripple {
  // (d/d across, d/d along).
  slope: vec2f,
  // Metres above the surface's rest.
  height: f32,
}

fn ripple(across: f32, along: f32, eye: f32) -> Ripple {
  let s = along - stream.time * stream.speed;
  let firstTexel = textureSample(normalMap, foamSampler, vec2f(across, s / NORMAL_STRETCH) / NORMAL_TILE);
  let turn = mat2x2f(0.8, 0.6, -0.6, 0.8);
  let s2 = along - stream.time * stream.speed * NORMAL_SECOND_SPEED;
  let secondTexel = textureSample(normalMap, foamSampler, turn * vec2f(across, s2) / NORMAL_TILE_SECOND);
  let first = firstTexel.xyz * 2.0 - 1.0;
  let second = secondTexel.xyz * 2.0 - 1.0;
  let a = first.xy / max(first.z, 0.2);
  let b = transpose(turn) * (second.xy / max(second.z, 0.2));
  let share = NORMAL_SECOND_SHARE * (1.0 - smoothstep(SECOND_FADE_NEAR, SECOND_FADE_FAR, eye));
  var out: Ripple;
  out.slope = (a + share * b) * RIPPLE_SLOPE;
  let height = (firstTexel.a - 0.5) + share * (secondTexel.a - 0.5);
  out.height = height / (1.0 + share) * 2.0 * RIPPLE_HEIGHT;
  return out;
}

fn screenUV(view: vec3f) -> vec2f {
  let clip = uniforms.projMatrix * vec4f(view, 1.0);
  let ndc = clip.xy / clip.w;
  return vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

// Metres the surface stands above the scene seen through it at the capture's
// texel `pixel`, along the sloped surface's normal `surfaceN`: below zero,
// that ground stands out of the water. Measured along world up instead, a
// ray level with the eye up a sloping stream gives no depth at all.
fn heightAbove(input: VertexOutput, pixel: vec2i, surfaceN: vec3f) -> f32 {
  let behind = textureLoad(refraction, pixel, 0).a;
  let near = max(-input.viewPosition.z, 1e-4);
  let path = length(input.viewPosition) * (behind / near - 1.0);
  return path * abs(dot(normalize(input.viewPosition), surfaceN));
}

// Metres of water over the ground seen at the capture's texel `pixel`, from
// the gap between the surface and the scene behind it along the view ray,
// taken along the sloped surface's normal `surfaceN`; `rest`, the depth the
// channel gives, where the ray runs too near the surface to tell.
fn thicknessAt(input: VertexOutput, pixel: vec2i, surfaceN: vec3f, rest: f32) -> f32 {
  let behind = textureLoad(refraction, pixel, 0).a;
  let near = max(-input.viewPosition.z, 1e-4);
  let path = length(input.viewPosition) * max(behind / near - 1.0, 0.0);
  let steep = abs(dot(normalize(input.viewPosition), surfaceN));
  return mix(rest, path * steep, smoothstep(GRAZING_LOW, GRAZING_HIGH, steep));
}

struct FoamTexture {
  // Ridges along the flow, 0..1, highest on the streaks' middles.
  streaks: f32,
  // The wakes' thin lines along the flow, 0..1.
  wakeLines: f32,
  // The clumps running along both, 0..1: how much of a line shows.
  clumps: f32,
  // The bubbles, 0..1.
  bubbles: f32,
}

// The foam at (`across`, `along`) metres on the ribbon.
fn foamTexture(across: f32, along: f32) -> FoamTexture {
  var out: FoamTexture;
  let flowing = vec2f(across, along - stream.time * stream.speed);
  let laneUV = vec2f(across, along - stream.time * stream.speed * STREAK_DRIFT) / vec2f(STREAK_WIDTH, STREAK_LENGTH);
  let lane = pow(1.0 - abs(2.0 * valueNoise(laneUV) - 1.0), STREAK_SHARPNESS);
  let clumpUV = flowing / vec2f(CLUMP_WIDTH, CLUMP_LENGTH) + 7.1;
  let clumps = 0.6 * valueNoise(clumpUV) + 0.4 * valueNoise(clumpUV * 2.3 + 3.7);
  let clumped = mix(1.0, smoothstep(CLUMP_LOW, CLUMP_HIGH, clumps), CLUMP_SHARE);
  out.streaks = lane;
  out.clumps = clumped;
  let lineUV = vec2f(across / WAKE_LINE_WIDTH, along / WAKE_LINE_LENGTH) + 13.3;
  out.wakeLines = pow(1.0 - abs(2.0 * valueNoise(lineUV) - 1.0), WAKE_LINE_SHARPNESS);
  out.bubbles = textureSample(foamMap, foamSampler, vec2f(flowing.x, flowing.y / FOAM_STRETCH) / FOAM_TILE).r;
  return out;
}

// The wake at the surface point `view`: the nearest ground near or out of
// the surface `surfaceN` that the capture shows upstream along `upstream`,
// weaker the further upstream it stands and the deeper under the surface.
fn wakeAt(view: vec3f, upstream: vec3f, surfaceN: vec3f) -> f32 {
  let size = vec2f(textureDimensions(refraction));
  let course = normalize(upstream - surfaceN * dot(upstream, surfaceN));
  var wake = 0.0;
  for (var i = 0; i < WAKE_TAPS; i++) {
    let tap = view + upstream * ((f32(i) + 0.5) / f32(WAKE_TAPS) * WAKE_LENGTH);
    if (tap.z > -1e-3) {
      continue;
    }
    let uv = screenUV(tap);
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
      continue;
    }
    let behind = textureLoad(refraction, vec2i(uv * (size - 1.0)), 0).a;
    let offset = tap * (behind / -tap.z) - view;
    let height = dot(offset, surfaceN);
    let level = offset - surfaceN * height;
    let ahead = dot(level, course);
    let side = length(level - course * ahead);
    let shallow = 1.0 - smoothstep(0.0, WAKE_DEPTH, -height);
    let near = 1.0 - smoothstep(0.5 * WAKE_REACH, WAKE_REACH, side);
    let fade = saturate(1.0 - ahead / WAKE_LENGTH) * step(0.0, ahead);
    wake = max(wake, shallow * near * fade);
  }
  return wake;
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
  // The surface drops `drop` metres per metre downstream, so its normal leans
  // upstream by that slope.
  let surfaceN = normalize(up + along * input.drop);
  let across = cross(along, up);
  let white = smoothstep(WHITE_DROP_START, WHITE_DROP_FULL, input.drop);
  let waves = ripple(input.uv.x, input.uv.y, length(input.viewPosition));
  let slope = waves.slope * (1.0 + RAPIDS_RIPPLE * white) + input.bumpSlope;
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
  let thickness = thicknessAt(input, pixel, surfaceN, channel) + waves.height;
  let bentNormal = normalize(up + (normalizedNormal - up) * BEND_GAIN);
  let bent = refractedPixel(input, bentNormal, up, max(thickness, MIN_BEND_DEPTH));
  let path = max(thickness, 0.0) * (1.0 + 1.0 / max(abs(dot(normalize(input.viewPosition), surfaceN)), MIN_PATH_NOV)) * TINT;
  let transmittance = exp(-stream.extinction.rgb * path);
  let under = textureLoad(refraction, bent, 0).rgb * transmittance + stream.scatter.rgb * (vec3f(1.0) - transmittance) * lit;
  let mirrored = screenReflection(viewPosition, normalizedNormal, input.position.xy, STREAM_ROUGHNESS, i32(stream.reflectionSteps));
  let reflected = mix(sky, mirrored.colour, mirrored.confidence) * fresnel + glint * fresnel * sunShadow;
  let water = under * (1.0 - fresnel) + reflected;

  let fray = 0.6 * valueNoise(input.world / FRAY_COARSE) + 0.4 * valueNoise(input.world / FRAY_FINE);
  let bank = input.halfWidth * (1.0 - FRAY * fray);
  let fade = min(BANK_FADE, 0.5 * bank);
  let edge = 1.0 - smoothstep(bank - fade, bank, abs(input.uv.x));

  let lace = foamTexture(input.uv.x, input.uv.y);
  let upstream = normalize(up * input.drop - along);
  let inside = 1.0 - smoothstep(WAKE_BANK_START, 1.0, abs(input.uv.x) / max(bank, 1e-3));
  let rough = smoothstep(CALM_SPEED, ROUGH_SPEED, stream.speed);
  // Wakes look from the surface at rest, so the bumps' troughs, which bare
  // the bed as they pass, do not start them.
  let rest = viewPosition - up * input.bumpHeight;
  let wakeStrength = wakeAt(rest, upstream, surfaceN) * inside * mix(WAKE_CALM, 1.0, rough);
  let wakeCover = WAKE_FOAM * wakeStrength;
  let wake = smoothstep(1.0 - wakeCover, 1.0 - wakeCover + STREAK_SOFT, lace.wakeLines) * step(1e-3, wakeCover) * lace.clumps;
  let crest = CREST_FOAM * smoothstep(CREST_LOW, CREST_HIGH, input.bumpRise);
  let cover = saturate(max(RAPIDS_COVER * white, crest * rough));
  let lanes = smoothstep(1.0 - cover, 1.0 - cover + STREAK_SOFT, lace.streaks) * step(1e-3, cover) * lace.clumps;
  let lies = max(lanes * smoothstep(FOAM_LEAST_DEPTH, FOAM_FULL_DEPTH, thickness), wake);
  let foam = lies * smoothstep(FOAM_BUBBLE_LOW, FOAM_BUBBLE_HIGH, lace.bubbles) * FOAM_OPACITY;
  let foamColour = FOAM_ALBEDO * lit * mix(FOAM_GAP_SHADE, 1.0, lace.bubbles);

  sceneReactive = 1.0;
  let covered = smoothstep(0.0, WATERLINE_SOFT, heightAbove(input, pixel, surfaceN) + waves.height);
  // DEBUG: remove before commit.
  if (FOAM_DEBUG == 1) {
    return sceneFragment(vec4f(vec3f(wakeStrength, lanes, 0.0) * 8.0, edge));
  }
  if (FOAM_DEBUG == 2) {
    // Wake strength: black under 0.1, blue to 0.25, green to 0.5, yellow to
    // 0.75, white above.
    var band = vec3f(0.0);
    if (wakeStrength > 0.75) { band = vec3f(1.0); }
    else if (wakeStrength > 0.5) { band = vec3f(1.0, 1.0, 0.0); }
    else if (wakeStrength > 0.25) { band = vec3f(0.0, 1.0, 0.0); }
    else if (wakeStrength > 0.1) { band = vec3f(0.0, 0.0, 1.0); }
    return sceneFragment(vec4f(band * 8.0, edge));
  }
  if (FOAM_DEBUG == 3) {
    // White: the foam's final opacity. Red: where the depth fade removes it.
    let cut = 1.0 - smoothstep(FOAM_LEAST_DEPTH, FOAM_FULL_DEPTH, thickness);
    return sceneFragment(vec4f((vec3f(foam) + vec3f(cut * 0.3, 0.0, 0.0)) * 8.0, edge));
  }
  return sceneFragment(vec4f(mix(water, foamColour, foam), edge * covered * input.opacity));
}
