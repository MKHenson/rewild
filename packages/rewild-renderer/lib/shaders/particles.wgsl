// Particles (ParticleSystem): camera-facing puffs from a pool, each placed by
// its age from where and how it set off. A particle below the sea is lit by
// the light that reaches it through the water; one above, by the sun and sky.
// With the camera above the water, those below the sea draw before the
// refraction capture, so the water refracts them, and those above after the
// atmosphere composite. Those below also weigh their depth by their opacity
// (fs_sea), which the capture blends into the scene's, so the water absorbs
// them by their own depth, not the bed's. With the camera in the water all
// draw after the composite and fog themselves with the water's fog. Each
// fades softly against the scene behind it.

#include "./shader-lib/under-water.wgsl"
#include "./shader-lib/water-fog.wgsl"

// Metres of scene behind a puff over which it fades in.
const SOFT_DEPTH: f32 = 0.5;
// Metres from the camera over which a puff fades in.
const NEAR_FADE: f32 = 0.5;
// Share of its life over which a puff fades in, and from which it fades out.
const FADE_IN: f32 = 0.05;
const FADE_OUT: f32 = 0.4;
// Metres under the sea's rest level an underSea particle's centre stays, at
// least.
const UNDER_SEA: f32 = 0.3;
// Which particles a pass draws: ParticleStage in ParticleSystem.
const PASS_BELOW_SEA: f32 = 0.0;
const PASS_ABOVE_SEA: f32 = 1.0;
const PASS_IN_WATER: f32 = 2.0;

struct Particle {
  // xyz: world position it was born at. w: seconds on the clock it was born.
  place : vec4f,
  // xyz: metres a second it set off at. w: seconds it lives.
  velocity : vec4f,
  // x: metres across at birth. y: at death. z: drag per second. w: metres a
  // second² it is pushed up.
  shape : vec4f,
  // rgb: linear albedo. a: opacity.
  color : vec4f,
  // x: share of its light it takes as at the surface. y: its random value.
  // z: radians a second it turns. w: 1 if it stays under the sea.
  extra : vec4f,
}

struct ParticleParams {
  // Camera-relative world to clip, and back.
  viewProj : mat4x4f,
  invViewProj : mat4x4f,
  // xyz: camera world position. w: seconds on the clock.
  camera : vec4f,
  // xyz: the camera's right and up in world space.
  right : vec4f,
  up : vec4f,
  // rgb: the sun's radiance in the air. w: sea level.
  sun : vec4f,
  // xyz: toward the sun. w: which particles this pass draws, a PASS_.
  toSun : vec4f,
}

@group(0) @binding(0) var<uniform> params : ParticleParams;
@group(0) @binding(1) var<storage, read> particles : array<Particle>;
@group(0) @binding(2) var<uniform> underWater : UnderWater;
@group(0) @binding(3) var particleTexture : texture_2d<f32>;
@group(0) @binding(4) var particleSampler : sampler;
@group(0) @binding(5) var sceneDepth : texture_depth_2d;
@group(0) @binding(6) var irradiance : texture_cube<f32>;
@group(0) @binding(7) var irradianceSampler : sampler;

struct VertexOutput {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
  // From the camera to the puff, in world space.
  @location(1) relative : vec3f,
  // The light it sends toward the camera, fogged.
  @location(2) color : vec3f,
  // Its opacity at this age.
  @location(3) alpha : f32,
}

// The light reaching a point `depth` metres under the sea, scattered toward
// the camera along `dir`, per unit of albedo.
fn lightInWater(depth : f32, dir : vec3f, sky : vec3f) -> vec3f {
  let sigma = underWater.extinction.rgb;
  var light = sky * exp(-sigma * depth * WATER_SKY_SLANT);
  let mu = underWater.sun.a;
  if (mu > 0.0) {
    light += underWater.sun.rgb * exp(-sigma * depth / mu) * waterPhase(dot(dir, underWater.sunDirection.xyz));
  }
  return light / (4.0 * WATER_PI);
}

@vertex
fn vs(@builtin(vertex_index) vertex : u32, @builtin(instance_index) instance : u32) -> VertexOutput {
  var out : VertexOutput;
  // Behind the far plane, so the rasteriser drops it.
  out.position = vec4f(0.0, 0.0, 2.0, 1.0);
  let particle = particles[instance];
  let age = params.camera.w - particle.place.w;
  let t = age / max(particle.velocity.w, 1e-3);
  if (particle.velocity.w <= 0.0 || t < 0.0 || t >= 1.0) {
    return out;
  }

  let k = max(particle.shape.z, 1e-3);
  let spent = (1.0 - exp(-k * age)) / k;
  var centre = particle.place.xyz + particle.velocity.xyz * spent
    + vec3f(0.0, particle.shape.w / k * (age - spent), 0.0);
  if (particle.extra.w > 0.5) {
    centre.y = min(centre.y, params.sun.w - UNDER_SEA);
  }
  let depth = params.sun.w - centre.y;
  let stage = params.toSun.w;
  if ((stage == PASS_BELOW_SEA && depth <= 0.0) || (stage == PASS_ABOVE_SEA && depth > 0.0)) {
    return out;
  }

  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0)
  );
  let corner = corners[vertex];
  let random = particle.extra.y;
  let angle = random * 2.0 * WATER_PI + particle.extra.z * age;
  let turned = vec2f(
    corner.x * cos(angle) - corner.y * sin(angle),
    corner.x * sin(angle) + corner.y * cos(angle)
  );
  // Blooms fast, then slowly.
  let grown = 1.0 - (1.0 - t) * (1.0 - t);
  let half = 0.5 * mix(particle.shape.x, particle.shape.y, grown);
  let relative = centre - params.camera.xyz
    + (params.right.xyz * turned.x + params.up.xyz * turned.y) * half;
  out.position = params.viewProj * vec4f(relative, 1.0);
  out.uv = corner * vec2f(1.0, -1.0) * 0.5 + 0.5;
  out.relative = relative;

  let distance = length(relative);
  let dir = relative / max(distance, 1e-3);
  let sky = textureSampleLevel(irradiance, irradianceSampler, vec3f(0.0, 1.0, 0.0), 0.0).rgb;
  var light : vec3f;
  if (depth > 0.0) {
    let skyInWater = sky * WATER_PI;
    light = mix(lightInWater(depth, dir, skyInWater), lightInWater(0.0, dir, skyInWater), particle.extra.x);
  } else {
    light = sky + params.sun.rgb * (0.5 / WATER_PI) * max(dot(params.toSun.xyz, vec3f(0.0, 1.0, 0.0)), 0.0);
  }
  var color = particle.color.rgb * light;
  if (stage == PASS_IN_WATER && lensInWater(dir)) {
    let scatter = waterInScatter(dir, cameraWaterDepth(), cameraBedBelow(), distance, sky * WATER_PI);
    color = color * waterTransmittanceAlong(distance) + scatter;
  }
  out.color = color;
  out.alpha = particle.color.a
    * smoothstep(0.0, FADE_IN, t) * (1.0 - smoothstep(FADE_OUT, 1.0, t));
  return out;
}

// Premultiplied colour and opacity.
fn shade(input : VertexOutput) -> vec4f {
  let texel = textureSample(particleTexture, particleSampler, input.uv);
  var alpha = texel.a * input.alpha;

  // Soft against the scene behind, and faded right by the camera.
  let distance = length(input.relative);
  let size = vec2f(textureDimensions(sceneDepth));
  let depth = textureLoad(sceneDepth, vec2i(input.position.xy), 0);
  let ndc = vec2f(input.position.x / size.x * 2.0 - 1.0, 1.0 - input.position.y / size.y * 2.0);
  let behind = params.invViewProj * vec4f(ndc, depth, 1.0);
  let sceneDistance = select(1e9, length(behind.xyz / behind.w), depth < 1.0);
  alpha *= saturate((sceneDistance - distance) / SOFT_DEPTH);
  alpha *= smoothstep(0.0, NEAR_FADE, distance);
  if (alpha <= 0.002) {
    discard;
  }
  return vec4f(input.color * texel.rgb * alpha, alpha);
}

@fragment
fn fs(input : VertexOutput) -> @location(0) vec4f {
  return shade(input);
}

struct SeaOutput {
  @location(0) color : vec4f,
  // r: view depth times opacity, g: opacity, both summed. a: what the scene
  // keeps, multiplied (refraction-capture.wgsl).
  @location(1) depth : vec4f,
}

@fragment
fn fs_sea(input : VertexOutput) -> SeaOutput {
  var out : SeaOutput;
  out.color = shade(input);
  let alpha = out.color.a;
  let viewDepth = dot(input.relative, cross(params.up.xyz, params.right.xyz));
  out.depth = vec4f(viewDepth * alpha, alpha, 0.0, alpha);
  return out;
}
