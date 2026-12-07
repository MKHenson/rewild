// Particles (ParticleSystem): camera-facing puffs from a pool, each placed by
// its age from where and how it set off. A particle below the sea is lit by
// the light that reaches it through the water; one above, by the sun and sky.
// With the camera above the water, those below the sea draw before the
// refraction capture, so the water refracts them, and those above after the
// atmosphere composite. Those below also weigh their depth by their opacity
// (fs_sea), which the capture blends into the scene's, so the water absorbs
// them by their own depth, not the bed's. With the camera in the water all
// draw after the composite and fog themselves with the water's fog. Each
// fades softly against the scene behind it. A particle above the sea takes
// the shape of a puff (particle-lighting.wgsl) and the scene's fog
// (fog.wgsl, composed ahead of this file). Each shows one image of its
// texture's grid. It spins, or it turns its image's top along its throw and
// stretches by its motion. A normal map in the same grid gives it a surface in place
// of the ball.

#include "./sky/atmosphere-uniforms.wgsl"
#include "./shader-lib/under-water.wgsl"
#include "./shader-lib/water-fog.wgsl"
#include "./shader-lib/particle-lighting.wgsl"
#include "./shader-lib/particle-atlas.wgsl"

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
// Bits of a particle's look flags: LOOK_ in ParticlePool.
const LOOK_ALIGNED: u32 = 1u;
const LOOK_NORMALS: u32 = 2u;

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
  // x, y: images across and down its texture. z: seconds of its motion it
  // is stretched by. w: its LOOK_ flags.
  look : vec4f,
  // x: share of the wind's drift it is carried at. y: share of its image's
  // painted shading it keeps, 0 white to 1 as painted. zw: unused.
  drift : vec4f,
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
  // xy: metres a second the wind carries a particle in world xz. zw: unused.
  wind : vec4f,
}

@group(0) @binding(0) var<uniform> params : ParticleParams;
@group(0) @binding(1) var<storage, read> particles : array<Particle>;
@group(0) @binding(2) var<uniform> underWater : UnderWater;
@group(0) @binding(3) var particleTexture : texture_2d<f32>;
@group(0) @binding(4) var particleSampler : sampler;
@group(0) @binding(5) var sceneDepth : texture_depth_2d;
@group(0) @binding(6) var irradiance : texture_cube<f32>;
@group(0) @binding(7) var irradianceSampler : sampler;
@group(0) @binding(8) var<uniform> object : FinalUniformStruct;
@group(0) @binding(9) var transmittanceLut : texture_2d<f32>;
@group(0) @binding(10) var skyViewLut : texture_2d<f32>;
@group(0) @binding(11) var atmosphereSampler : sampler;
// In the same grid as particleTexture. Its own texture again when the
// particles have no normal map.
@group(0) @binding(12) var normalTexture : texture_2d<f32>;

// fog.wgsl reads the sun's elevation from here.
var<private> sunDotUp : f32;

struct VertexOutput {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
  // From the camera to the puff, in world space.
  @location(1) relative : vec3f,
  // Above the sea: its albedo, lit per pixel. Below: the light it sends
  // toward the camera.
  @location(2) color : vec3f,
  // Its opacity at this age.
  @location(3) alpha : f32,
  // From its centre, in half sizes along the camera's right and up.
  @location(4) offset : vec2f,
  // The water's fog between it and the camera: what of its light gets
  // through, and what the water adds.
  @location(5) transmit : vec3f,
  @location(6) scatter : vec3f,
  // 1 above the sea, 0 below.
  @location(7) above : f32,
  // The image's right along the camera's right and up. Its top is this
  // turned a quarter anticlockwise.
  @location(8) axis : vec2f,
  // 1 when it has a normal map.
  @location(9) mapped : f32,
  // Share of its image's painted shading it keeps.
  @location(10) shading : f32,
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
    + vec3f(0.0, particle.shape.w / k * (age - spent), 0.0)
    + vec3f(params.wind.x, 0.0, params.wind.y) * (particle.drift.x * age);
  let slowed = exp(-k * age);
  let motion = particle.velocity.xyz * slowed
    + vec3f(0.0, particle.shape.w / k * (1.0 - slowed), 0.0)
    + vec3f(params.wind.x, 0.0, params.wind.y) * particle.drift.x;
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
  let flags = u32(particle.look.w);
  // Blooms fast, then slowly.
  let grown = 1.0 - (1.0 - t) * (1.0 - t);
  let half = 0.5 * mix(particle.shape.x, particle.shape.y, grown);

  // The image's right (axis) and top (topAxis) on screen, and how far its top
  // reaches: turned along its throw and stretched by its motion, or spun.
  var axis : vec2f;
  var reach = half;
  if ((flags & LOOK_ALIGNED) != 0u) {
    let thrown = particle.velocity.xyz;
    let launch = vec2f(dot(thrown, params.right.xyz), dot(thrown, params.up.xyz));
    let launchSpeed = length(launch);
    let along = select(vec2f(0.0, 1.0), launch / max(launchSpeed, 1e-4), launchSpeed > 1e-4);
    axis = vec2f(along.y, -along.x);
    let speed = length(vec2f(dot(motion, params.right.xyz), dot(motion, params.up.xyz)));
    reach = half + 0.5 * particle.look.z * speed;
  } else {
    let angle = random * 2.0 * WATER_PI + particle.extra.z * age;
    axis = vec2f(cos(angle), sin(angle));
  }
  let topAxis = vec2f(-axis.y, axis.x);
  let turned = axis * corner.x + topAxis * corner.y;
  let placed = axis * corner.x * half + topAxis * corner.y * reach;
  let relative = centre - params.camera.xyz
    + params.right.xyz * placed.x + params.up.xyz * placed.y;
  out.position = params.viewProj * vec4f(relative, 1.0);

  out.uv = atlasUV(corner * vec2f(1.0, -1.0) * 0.5 + 0.5, random, particle.look.xy);
  out.relative = relative;
  out.offset = turned;
  out.axis = axis;
  out.mapped = select(0.0, 1.0, (flags & LOOK_NORMALS) != 0u);
  out.shading = particle.drift.y;

  let distance = length(relative);
  let dir = relative / max(distance, 1e-3);
  let sky = textureSampleLevel(irradiance, irradianceSampler, vec3f(0.0, 1.0, 0.0), 0.0).rgb;
  if (depth > 0.0) {
    let skyInWater = sky * WATER_PI;
    let light = mix(lightInWater(depth, dir, skyInWater), lightInWater(0.0, dir, skyInWater), particle.extra.x);
    out.color = particle.color.rgb * light;
    out.above = 0.0;
  } else {
    out.color = particle.color.rgb;
    out.above = 1.0;
  }
  out.transmit = vec3f(1.0);
  out.scatter = vec3f(0.0);
  if (stage == PASS_IN_WATER && lensInWater(dir)) {
    out.transmit = waterTransmittanceAlong(distance);
    out.scatter = waterInScatter(dir, cameraWaterDepth(), cameraBedBelow(), distance, sky * WATER_PI);
  }
  out.alpha = particle.color.a
    * smoothstep(0.0, FADE_IN, t) * (1.0 - smoothstep(FADE_OUT, 1.0, t));
  return out;
}

// Premultiplied colour and opacity.
fn shade(input : VertexOutput) -> vec4f {
  let texel = textureSample(particleTexture, particleSampler, input.uv);
  let mapped = textureSample(normalTexture, particleSampler, input.uv).xyz * 2.0 - 1.0;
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

  var color = input.color * mix(vec3f(1.0), texel.rgb, input.shading);
  if (input.above > 0.5) {
    // Lit as a puff by the sun and the sky, and fogged as the scene is when
    // the camera is out of the water.
    let view = input.relative / max(distance, 1e-3);
    let toSun = params.toSun.xyz;
    var normal = puffNormal(input.offset, params.right.xyz, params.up.xyz, -view);
    if (input.mapped > 0.5) {
      // Green is the image's top, red its right, blue toward the camera.
      let right = params.right.xyz * input.axis.x + params.up.xyz * input.axis.y;
      let top = params.right.xyz * -input.axis.y + params.up.xyz * input.axis.x;
      normal = normalize(right * mapped.x + top * mapped.y - view * max(mapped.z, 0.0));
    }
    let sky = textureSampleLevel(irradiance, irradianceSampler, normal, 0.0).rgb;
    color *= sky + params.sun.rgb * puffSun(normal, view, toSun, puffThin(texel.a));
    if (params.toSun.w == PASS_ABOVE_SEA) {
      sunDotUp = toSun.y;
      let fog = 1.0 - sceneFogTransmittance(object.cameraPosition, view, distance);
      color = mix(color, getFogScatterColor(view, toSun), fog);
    }
  }
  color = color * input.transmit + input.scatter;
  return vec4f(color * alpha, alpha);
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
