// The far scatter tier: one camera-facing billboard per instance, textured
// from the octahedral atlas ScatterImpostorBake.ts captured off the model.
//
// Same instance buffer and same per-draw uniform as scatter-instanced.wgsl,
// with the band test keeping the instances beyond the last mesh tier. The
// quad is framed in model space from the direction to the camera, so it
// rotates with the instance's yaw the way the model did, and the three atlas
// tiles nearest that direction are blended so walking round a tree crossfades
// between captures instead of snapping.
//
// Shading is the mesh tier's: the atlas holds base colour and the model-space
// normal, and the fragment shades them through the same shadow taps and the
// same model the layer's cutout piece uses — the foliage lobes for a foliage
// layer, a rough dielectric through the BRDF and IBL for anything else.
//
// So is the wind: the quad's top edge sways through the same field the mesh
// tier's crown does, with a bend weight ramping from the quad's foot to its
// head, so the handover crossfades between two copies moving together and a
// gust keeps rolling through the wood past the last mesh.

// Only the shared shadow include reads this, to pick a cheaper tap for grass
// and leaves. A billboard is one layer of overdraw whatever it shows, so it
// keeps the full tap; whether it shades as foliage is impostor.atlas.z.
const HAS_FOLIAGE_SHADING: bool = false;

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/water-light.wgsl"
#include "./shader-lib/rain-wet.wgsl"
#include "./shader-lib/caustics.wgsl"
#include "./shader-lib/foliage-lighting.wgsl"
#include "./shader-lib/cloud-shadow.wgsl"
#include "./shader-lib/pcf.wgsl"
#include "./shader-lib/directional-shadow.wgsl"
#include "./shader-lib/spot-light-shadow.wgsl"
#include "./shader-lib/scatter-impostor.wgsl"
#include "./shader-lib/scatter-impostor-shading.wgsl"
#include "./shader-lib/lod-fade.wgsl"
#include "./shader-lib/scatter-wind.wgsl"

struct Uniforms {
  projMatrix : mat4x4f,
  modelViewMatrix : mat4x4f,
  // Unused here: the billboard has no place within a model. Kept so the
  // group's one uniform buffer serves both passes.
  nodeMatrix : mat4x4f,
  // The tier's distance band: fades in over [x, y] and out over [z, w].
  band : vec4f,
  // x = the tier index, y = 1 to tint by tier for the LOD debug view, z = the
  // reciprocal of the camera exposure, so the tint lands in scene units, w = how
  // far the chunk's scatter has faded in since it first drew, 0 to 1.
  debug : vec4f,
  // The weather: xy = world-space direction the air moves, z = strength,
  // w = seconds. See scatter-wind.wgsl.
  wind : vec4f,
  // The layer's wind block: x = amplitude, y = frequency, z = flutter.
  windParams : vec4f,
  // xy = the chunk's world origin, so the wind field is read in world space;
  // zw = metres the gust field has drifted.
  windOrigin : vec4f,
  // Unused here: the mesh tiers' water ceiling. Kept so the members after it
  // line up with scatter-instanced.wgsl.
  ceiling : vec4f,
  // The chunk's model-view, wind, windParams and windOrigin as the previous
  // frame drew with them, for motion vectors.
  previousModelViewMatrix : mat4x4f,
  previousWind : vec4f,
  previousWindParams : vec4f,
  previousWindOrigin : vec4f,
}

const TIER_TINTS = array<vec3f, 4>(
  vec3f(0.2, 1.0, 0.2),
  vec3f(1.0, 1.0, 0.2),
  vec3f(1.0, 0.5, 0.1),
  vec3f(1.0, 0.1, 0.1)
);

const CULLED_POSITION = vec4f(0.0, 0.0, 2.0, 1.0);
// How much further the billboard's head travels than the mesh crown's tips.
const IMPOSTOR_SWAY_GAIN = 2.5;

struct ScatterInstance {
  posScale : vec4f,
  rotation : vec4f,
  params : vec4f,
};

struct VertexOutput {
  @builtin(position) Position : vec4f,
  @location(0) uv : vec2f,
  @location(1) viewPosition : vec3f,
  // The hemisphere direction the tiles are picked by, model space.
  @location(2) @interpolate(flat) octDir : vec3f,
  @location(3) @interpolate(flat) rotation : vec4f,
  @location(4) fade : vec2f,
  // The billboard's half-edge in metres, for the shadow receiver offset.
  @location(5) @interpolate(flat) reach : f32,
  @location(6) motionClip : vec4f,
  @location(7) motionPreviousClip : vec4f,
}

@group(0) @binding(0) var atlasSampler : sampler;
@group(0) @binding(1) var albedoAtlas : texture_2d<f32>;
@group(0) @binding(2) var normalAtlas : texture_2d<f32>;
@group(0) @binding(3) var<uniform> impostor : ImpostorParams;

@group(1) @binding(0) var<uniform> uniforms : Uniforms;
@group(1) @binding(1) var<storage, read> instances : array<ScatterInstance>;
@group(1) @binding(2) var<uniform> frameMotion : FrameMotion;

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
@group(3) @binding(12) var causticsMap: texture_2d<f32>;
@group(3) @binding(13) var causticsSampler: sampler;
@group(3) @binding(14) var<uniform> caustics: CausticsParams;
@group(3) @binding(15) var waterLevelMap: texture_2d<f32>;
@group(3) @binding(16) var waterOpticsMap: texture_2d<f32>;

fn rotateByQuat(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

@vertex
fn vs(
  @location(0) position : vec3f,
  @location(1) uv : vec2f,
  @builtin(instance_index) instanceIndex : u32
) -> VertexOutput {
  var output : VertexOutput;
  let instance = instances[instanceIndex];
  let scale = instance.posScale.w;
  let q = instance.rotation;

  // The billboard stands on the model's bounding sphere, not its origin, so
  // it covers the crown of a tree rather than the ground under it.
  let centre = instance.posScale.xyz + rotateByQuat(q, impostor.centre.xyz * scale);

  // The camera in chunk-local space: the model-view is rigid, so its inverse
  // is the transpose of the rotation applied to the negated translation.
  let mv3 = mat3x3f(
    uniforms.modelViewMatrix[0].xyz,
    uniforms.modelViewMatrix[1].xyz,
    uniforms.modelViewMatrix[2].xyz
  );
  let cameraLocal = -(transpose(mv3) * uniforms.modelViewMatrix[3].xyz);

  // Measured to the instance origin like every mesh tier, so the handover
  // between them is one distance and no instance draws twice or not at all.
  let viewDistance = distance(cameraLocal, instance.posScale.xyz);
  if (viewDistance < uniforms.band.x || viewDistance >= uniforms.band.w) {
    output.Position = CULLED_POSITION;
    return output;
  }
  output.fade = lodFadeWeights(viewDistance, uniforms.band);
  output.fade.y *= uniforms.debug.w;

  // Into model space, where the atlas was captured, then framed there and
  // turned back — so the quad follows the instance's yaw as the model would.
  let dirModel = rotateByQuat(quatConjugate(q), normalize(cameraLocal - centre));
  let octDir = impostorHemiDir(dirModel);
  let right = impostorRight(octDir);
  let up = impostorUp(octDir, right);
  let radius = impostor.centre.w * scale;
  let corner = (right * position.x + up * position.y) * radius;
  let restPosition = centre + rotateByQuat(q, corner);

  // The quad's foot is the model's, so it stays planted like a trunk, and the
  // lean grows linearly to the head: the weight is square-rooted because the
  // wind squares it, and a quadratic ramp would leave most of the crown still.
  // Then gained up. A mesh crown reads as moving through its leaves shifting
  // against each other; a flat sheet has only its shear, and the same metres
  // are a pixel at this range. No flutter: a leaf's own motion is under one.
  let bend = sqrt((position.y + 1.0) * 0.5);
  let chunkPosition = restPosition + scatterWindOffset(
    uniforms.wind,
    uniforms.windParams,
    uniforms.windOrigin,
    vec4f(bend, 0.0, 0.0, 1.0),
    instance.params.x,
    scale,
    restPosition
  ) * IMPOSTOR_SWAY_GAIN;
  // The same sway with the previous frame's wind, for motion vectors. The
  // quad keeps its current framing: its turn toward the camera is not motion
  // of the tree.
  let previousChunkPosition = restPosition + scatterWindOffset(
    uniforms.previousWind,
    uniforms.previousWindParams,
    uniforms.previousWindOrigin,
    vec4f(bend, 0.0, 0.0, 1.0),
    instance.params.x,
    scale,
    restPosition
  ) * IMPOSTOR_SWAY_GAIN;

  let mvPosition = uniforms.modelViewMatrix * vec4f(chunkPosition, 1.0);
  let clip = uniforms.projMatrix * mvPosition;
  output.Position = motionJitter(clip);
  output.motionClip = clip;
  output.motionPreviousClip = motionPreviousClip(
    (uniforms.previousModelViewMatrix * vec4f(previousChunkPosition, 1.0)).xyz
  );
  output.viewPosition = mvPosition.xyz;
  output.uv = uv;
  output.octDir = octDir;
  output.rotation = q;
  output.reach = radius;
  return output;
}

// The direction toward the sun in view space, or zero without one.
fn sunDirection() -> vec3f {
  for (var i : u32 = 0u; i < lighting.numLights; i++) {
    if (lighting.lights[i].lightType == 1.0) {
      return -lighting.lights[i].positionOrDirection;
    }
  }
  return vec3f(0.0);
}

@fragment
fn fs(
  @location(0) uv : vec2f,
  @location(1) surfaceViewPosition : vec3f,
  @location(2) @interpolate(flat) octDir : vec3f,
  @location(3) @interpolate(flat) rotation : vec4f,
  @location(4) fade : vec2f,
  @location(5) @interpolate(flat) reach : f32,
  @location(6) motionClip : vec4f,
  @location(7) motionPreviousClip : vec4f,
  @builtin(position) fragCoord : vec4f
) -> SceneFragment {
  sceneMotion = motionVector(motionClip, motionPreviousClip);
  if (!lodFadeKeeps(fragCoord.xy, fade)) {
    discard;
  }

  let texel = sampleImpostor(uv, octDir);
  if (texel.coverage < impostor.atlas.y) {
    discard;
  }

  let mv3 = mat3x3f(
    uniforms.modelViewMatrix[0].xyz,
    uniforms.modelViewMatrix[1].xyz,
    uniforms.modelViewMatrix[2].xyz
  );
  let normal = normalize(mv3 * rotateByQuat(rotation, texel.normal));

  // Shadows are received a diameter toward the sun from the texel. The
  // billboard faces the camera while its caster faces the sun, so half of it
  // lies behind its own caster in light space and would shadow itself along
  // the line where the two planes cross. Pushed clear of the sphere it is
  // still under whatever hill or neighbour shades the tree.
  let viewPosition = surfaceViewPosition + sunDirection() * (2.0 * reach);

  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  var outColor = shadeImpostor(
    texel.baseColor,
    normal,
    surfaceViewPosition,
    cloudShadowFactor * directionalShadowFactor,
    spotShadowFactor
  );

  if (directionalShadowParams.debugMode != 0u) {
    outColor = vec4f(mix(outColor.rgb, cascadeDebugTint, 0.5), outColor.a);
  }

  // A floor of a third of the exposed range plus the surface's own light, so
  // the colour reads in shadow and the shading still shows through.
  if (uniforms.debug.y > 0.5) {
    let tier = min(u32(uniforms.debug.x), 3u);
    let luma = dot(outColor.rgb, vec3f(0.299, 0.587, 0.114));
    outColor = vec4f(TIER_TINTS[tier] * (0.35 * uniforms.debug.z + luma), outColor.a);
    sceneIndirect = vec3f(0.0);
  }

  return sceneFragment(outColor);
}
