// Scatter instancing — standard.wgsl's shading over a persistent buffer of
// per-instance transforms.
//
// The fragment stage is shadeStandardSurface() from shader-lib, byte for byte
// what the per-mesh and instanced passes run. What differs is the vertex stage,
// and only because of where the transforms come from:
//
// standard-instanced.wgsl stores a model-view matrix per instance, which the
// CPU rebuilds every frame because it depends on the camera. A chunk of scatter
// holds thousands of instances that never move, so this stores a compact
// position/rotation/scale per instance — uploaded once when the chunk loads —
// and the camera arrives as a per-draw uniform instead. 48 bytes an instance
// against 112, and no per-frame upload.
//
// `modelViewMatrix` is the owning chunk's, so instance positions stay in the
// chunk-local space the mesh is already in. `nodeMatrix` is the primitive's
// place within its glTF model, applied before the instance transform.

const HAS_VERTEX_TANGENTS: bool = ${ HAS_VERTEX_TANGENTS };
const HAS_PARALLAX: bool = ${ HAS_PARALLAX };
const HAS_AUTHORED_NORMALS: bool = ${ HAS_AUTHORED_NORMALS };
const HAS_FOLIAGE_SHADING: bool = ${ HAS_FOLIAGE_SHADING };
const HAS_FOLIAGE_NORMAL_MAP: bool = ${ HAS_FOLIAGE_NORMAL_MAP };
// The wind variant: COLOR_0 is a bend weight rather than a tint, and the vertex
// is displaced by it before projection. Set for a layer with a wind block whose
// model carries COLOR_0.
const HAS_WIND: bool = ${ HAS_WIND };
// The layer folds at the water surface: see foldAtCeiling.
const HAS_WATER_CEILING: bool = ${ HAS_WATER_CEILING };

#include "./shader-lib/total-lighting.wgsl"
#include "./shader-lib/brdf.wgsl"
#include "./shader-lib/pbr-lighting.wgsl"
#include "./shader-lib/tbn.frag.wgsl"
#include "./shader-lib/parallax.frag.wgsl"
#include "./shader-lib/ibl.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"
#include "./shader-lib/water-light.wgsl"
#include "./shader-lib/rain-wet.wgsl"
#include "./shader-lib/caustics.wgsl"
#include "./shader-lib/material-debug.wgsl"
#include "./shader-lib/foliage-lighting.wgsl"
#include "./shader-lib/foliage-coverage.wgsl"
#include "./shader-lib/standard-material.wgsl"
#include "./shader-lib/cloud-shadow.wgsl"
#include "./shader-lib/pcf.wgsl"
#include "./shader-lib/directional-shadow.wgsl"
#include "./shader-lib/spot-light-shadow.wgsl"
#include "./shader-lib/lod-fade.wgsl"
#include "./shader-lib/scatter-wind.wgsl"

struct Uniforms {
  projMatrix : mat4x4f,
  // The chunk's model-view. The only member that changes per frame.
  modelViewMatrix : mat4x4f,
  // The primitive's transform within its model, so a multi-part model keeps its
  // parts in place without a transformed copy of the geometry.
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
  // x = metres under the water surface at rest the layer folds at.
  ceiling : vec4f,
  // The chunk's model-view, wind, windParams and windOrigin as the previous
  // frame drew with them, for motion vectors. The model-view takes the
  // previous chunk position into the current view space.
  previousModelViewMatrix : mat4x4f,
  previousWind : vec4f,
  previousWindParams : vec4f,
  previousWindOrigin : vec4f,
}

// One distinct colour per LOD tier for the debug tint, the far tiers warmest.
const TIER_TINTS = array<vec3f, 4>(
  vec3f(0.2, 1.0, 0.2),
  vec3f(1.0, 1.0, 0.2),
  vec3f(1.0, 0.5, 0.1),
  vec3f(1.0, 0.1, 0.1)
);

// Far enough outside the clip volume that every vertex of the triangle is
// discarded — z > w is behind the far plane.
const CULLED_POSITION = vec4f(0.0, 0.0, 2.0, 1.0);

// 48 bytes: two vec4s plus a params slot the wind variant reads its phase out
// of.
struct ScatterInstance {
  // xyz chunk-local position, w uniform scale.
  posScale : vec4f,
  // Quaternion, xyzw.
  rotation : vec4f,
  // x = wind phase; y/z/w unused.
  params : vec4f,
};

struct VertexInput {
    @location(0) position : vec4<f32>,
    @location(1) uv : vec2<f32>,
    @location(2) normal : vec3<f32>,
    @builtin(instance_index) instanceIndex: u32
};

struct VertexColorInput {
    @location(0) position : vec4<f32>,
    @location(1) uv : vec2<f32>,
    @location(2) normal : vec3<f32>,
    @location(3) color : vec4<f32>,
    @builtin(instance_index) instanceIndex: u32
};

struct VertexTangentInput {
    @location(0) position : vec4<f32>,
    @location(1) uv : vec2<f32>,
    @location(2) normal : vec3<f32>,
    @location(4) tangent : vec4<f32>,
    @builtin(instance_index) instanceIndex: u32
};

struct VertexColorTangentInput {
    @location(0) position : vec4<f32>,
    @location(1) uv : vec2<f32>,
    @location(2) normal : vec3<f32>,
    @location(3) color : vec4<f32>,
    @location(4) tangent : vec4<f32>,
    @builtin(instance_index) instanceIndex: u32
};

struct VertexOutput {
  @builtin(position) Position : vec4f,
  @location(0) fragUV : vec2f,
  @location(1) normal : vec3f,
  @location(2) viewPosition : vec3f,
  @location(3) color : vec4f,
  @location(4) tangent : vec4f,
  @location(5) fade : vec2f,
  @location(6) motionClip : vec4f,
  @location(7) motionPreviousClip : vec4f,
}

const NO_TANGENT = vec4f(1.0, 0.0, 0.0, 0.0);

// Same layout as standard-instanced.wgsl: the material takes group 0, since an
// instanced pass has no per-mesh group to displace it.
@group(0) @binding(0) var mySampler: sampler;
@group(0) @binding(1) var baseColorMap: texture_2d<f32>;
@group(0) @binding(2) var normalMap: texture_2d<f32>;
@group(0) @binding(3) var metallicRoughnessMap: texture_2d<f32>;
@group(0) @binding(4) var occlusionMap: texture_2d<f32>;
@group(0) @binding(5) var emissiveMap: texture_2d<f32>;
@group(0) @binding(6) var<uniform> standardParams: StandardParams;
@group(0) @binding(7) var heightMap: texture_2d<f32>;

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

// Metres over which a rising plant eases into the fold, so the stalk curves
// over rather than kinking.
const CEILING_KNEE = 0.3;
// Metres the folded canopy undulates by, so overlapping blades sit at
// different depths instead of fighting for one.
const CEILING_RIPPLE = 0.04;

// What rises past the water ceiling over an instance lies over along it, in
// one direction per instance, by as far as it rose. One direction keeps every
// blade's shape: its rise turns into run along the surface, so nothing
// stretches. The level is read at the root, so a whole plant folds at one
// height. Where the camera's water field does not reach, or no water covers
// the root, nothing folds. Applied after the sway, so a swaying canopy stays
// under too. `w` is how far the vertex has folded, 0 to 1, which turns its
// normal toward the sky.
fn foldAtCeiling(chunkPosition: vec3f, root: vec3f, margin: f32, spin: f32) -> vec4f {
  let unfolded = vec4f(chunkPosition, 0.0);
  if (iblParams.water.z <= 0.0) {
    return unfolded;
  }
  let world = root.xz + uniforms.windOrigin.xy;
  let water = waterLevelAt((world - iblParams.water.xy) / iblParams.water.z);
  if (water.y <= 0.0) {
    return unfolded;
  }
  let ceiling = water.x - margin;
  // A soft minimum of the height and the ceiling: what it trims is the excess,
  // a softplus of the height over the ceiling. Relative, so no exp sees a
  // world height and underflows.
  let k = CEILING_KNEE;
  let over = chunkPosition.y - ceiling;
  let excess = max(over, 0.0) + k * log(1.0 + exp(-abs(over) / k));
  let kept = chunkPosition.y - excess;
  if (excess <= 1e-4) {
    return unfolded;
  }
  let run = vec2f(cos(spin), sin(spin)) * excess;
  let fold = smoothstep(0.0, CEILING_KNEE, excess);
  let ripple = CEILING_RIPPLE * (1.0 + sin(excess * 5.0 + spin * 3.0)) * fold;
  return vec4f(chunkPosition.x + run.x, kept - ripple, chunkPosition.z + run.y, fold);
}

// The standard quaternion sandwich, which is cheaper than building a rotation
// matrix per vertex and is why the instance carries a quaternion at all.
fn rotateByQuat(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn transformVertex(
  instanceIndex: u32,
  position: vec3f,
  uv: vec2f,
  normal: vec3f,
  color: vec4f,
  tangent: vec4f
) -> VertexOutput {
  var output : VertexOutput;

  let instance = instances[instanceIndex];
  let node3 = mat3x3f(
    uniforms.nodeMatrix[0].xyz,
    uniforms.nodeMatrix[1].xyz,
    uniforms.nodeMatrix[2].xyz
  );

  let nodePosition = (uniforms.nodeMatrix * vec4f(position, 1.0)).xyz;
  let restPosition =
    instance.posScale.xyz +
    rotateByQuat(instance.rotation, nodePosition * instance.posScale.w);
  var chunkPosition = restPosition;
  // Where the vertex was last frame, in chunk space. The wind is evaluated a
  // second time with the previous frame's inputs, so a swaying plant reports
  // its sway as motion.
  var previousChunkPosition = restPosition;

  // After the instance transform, so the wind blows in world space whatever
  // way the plant faces. Chunk transforms only translate, so chunk space and
  // world space agree on direction.
  if (HAS_WIND) {
    chunkPosition += scatterWindOffset(
      uniforms.wind,
      uniforms.windParams,
      uniforms.windOrigin,
      color,
      instance.params.x,
      instance.posScale.w,
      restPosition
    );
    previousChunkPosition += scatterWindOffset(
      uniforms.previousWind,
      uniforms.previousWindParams,
      uniforms.previousWindOrigin,
      color,
      instance.params.x,
      instance.posScale.w,
      restPosition
    );
  }

  var folded = 0.0;
  if (HAS_WATER_CEILING) {
    let fold = foldAtCeiling(
      chunkPosition,
      instance.posScale.xyz,
      uniforms.ceiling.x,
      instance.params.x * 6.28318530718
    );
    chunkPosition = fold.xyz;
    folded = fold.w;
    // The previous position folds under the current water level. The water
    // level map holds the current frame only.
    if (HAS_WIND) {
      previousChunkPosition = foldAtCeiling(
        previousChunkPosition,
        instance.posScale.xyz,
        uniforms.ceiling.x,
        instance.params.x * 6.28318530718
      ).xyz;
    } else {
      previousChunkPosition = chunkPosition;
    }
  }

  let mvPosition = uniforms.modelViewMatrix * vec4f(chunkPosition, 1.0);

  // Per instance, not per chunk. The chunk-level cull can only drop a whole
  // chunk at once, and a chunk is 480m across — so standing in one draws every
  // instance in it, out to the horizon. Collapsing the ones outside this
  // tier's band costs two compares and is also the whole of LOD selection:
  // every tier draws the same instances, and exactly one keeps each.
  //
  // Measured to the instance origin, not the vertex, so a whole tree changes
  // tier at once. Per vertex, a crown straddling the handover is half one
  // mesh and half the other, and every triangle across the line is lost.
  let viewDistance = length(
    (uniforms.modelViewMatrix * vec4f(instance.posScale.xyz, 1.0)).xyz
  );
  if (viewDistance < uniforms.band.x || viewDistance >= uniforms.band.w) {
    output.Position = CULLED_POSITION;
    return output;
  }

  let clip = uniforms.projMatrix * mvPosition;
  output.Position = motionJitter(clip);
  output.motionClip = clip;
  output.motionPreviousClip = motionPreviousClip(
    (uniforms.previousModelViewMatrix * vec4f(previousChunkPosition, 1.0)).xyz
  );
  output.viewPosition = mvPosition.xyz;
  output.fragUV = uv;
  // COLOR_0 is a bend weight or a tint, never both: under wind it has been
  // spent on the displacement and the surface shades untinted.
  output.color = select(color, vec4f(1.0), HAS_WIND);
  output.fade = lodFadeWeights(viewDistance, uniforms.band);
  output.fade.y *= uniforms.debug.w;

  // The instance scale is uniform and the model-view is rigid, so both drop out
  // of the normal under a normalize — no inverse-transpose is needed, which is
  // the whole reason the instance can be a compact TRS rather than a matrix.
  let modelView3 = mat3x3f(
    uniforms.modelViewMatrix[0].xyz,
    uniforms.modelViewMatrix[1].xyz,
    uniforms.modelViewMatrix[2].xyz
  );
  var worldNormal = rotateByQuat(instance.rotation, node3 * normal);
  // A blade laid along the surface faces the sky, from whichever side it showed.
  if (folded > 0.0) {
    let sky = vec3f(0.0, select(-1.0, 1.0, worldNormal.y >= 0.0), 0.0);
    worldNormal = normalize(mix(worldNormal, sky, folded));
  }
  output.normal = normalize(modelView3 * worldNormal);

  let worldTangent = rotateByQuat(instance.rotation, node3 * tangent.xyz);
  output.tangent = vec4f(modelView3 * worldTangent, tangent.w);

  return output;
}

@vertex
fn vs(input: VertexInput) -> VertexOutput {
  return transformVertex(
    input.instanceIndex, input.position.xyz, input.uv, input.normal, vec4f(1.0),
    NO_TANGENT
  );
}

@vertex
fn vsVertexColors(input: VertexColorInput) -> VertexOutput {
  return transformVertex(
    input.instanceIndex, input.position.xyz, input.uv, input.normal, input.color,
    NO_TANGENT
  );
}

@vertex
fn vsTangents(input: VertexTangentInput) -> VertexOutput {
  return transformVertex(
    input.instanceIndex, input.position.xyz, input.uv, input.normal, vec4f(1.0),
    input.tangent
  );
}

@vertex
fn vsVertexColorsTangents(input: VertexColorTangentInput) -> VertexOutput {
  return transformVertex(
    input.instanceIndex, input.position.xyz, input.uv, input.normal, input.color,
    input.tangent
  );
}

@fragment
fn fs(
  @location(0) fragUV: vec2f,
  @location(1) normal: vec3f,
  @location(2) viewPosition: vec3f,
  @location(3) vertexColor: vec4f,
  @location(4) tangent: vec4f,
  @location(5) fade: vec2f,
  @location(6) motionClip: vec4f,
  @location(7) motionPreviousClip: vec4f,
  @builtin(front_facing) isFrontFacing: bool,
  @builtin(position) fragCoord: vec4f
) -> SceneFragment {
  sceneMotion = motionVector(motionClip, motionPreviousClip);
  if (!lodFadeKeeps(fragCoord.xy, fade)) {
    discard;
  }

  #include "./shader-lib/cloud-shadow.frag.wgsl"
  #include "./shader-lib/directional-shadow.frag.wgsl"
  #include "./shader-lib/spot-light-shadow.frag.wgsl"

  var outColor = shadeStandardSurface(
    fragUV,
    normal,
    tangent,
    viewPosition,
    vertexColor,
    isFrontFacing,
    cloudShadowFactor * directionalShadowFactor,
    spotShadowFactor
  );

  if (directionalShadowParams.debugMode != 0u) {
    outColor = vec4f(mix(outColor.rgb, cascadeDebugTint, 0.5), outColor.a);
  }

  // Flat tier colour, lit only enough to keep the silhouette readable. A blend
  // over the shaded surface disappears under tone mapping.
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
