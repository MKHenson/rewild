#include "./shader-lib/selection-tint.wgsl"
#include "./shader-lib/scene-output.wgsl"
#include "./shader-lib/motion.wgsl"

struct Uniforms {
  normalMatrix: mat3x3f,
  projMatrix : mat4x4f,
  modelViewMatrix : mat4x4<f32>,
  selected: f32,
  previousModelViewMatrix: mat4x4f,
}
@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<uniform> frameMotion : FrameMotion;

struct WireframeUniforms {
  color: vec4f
}
@group(1) @binding(0) var<uniform> wireframeUniforms : WireframeUniforms;


struct VertexInput {
    @location(0) position : vec4<f32>,
};

struct VertexOutput {
  @builtin(position) Position : vec4f,
}

@vertex
fn vs(
  input: VertexInput
) -> VertexOutput {
  var output : VertexOutput;

  var mvPosition = vec4<f32>( input.position.xyz, 1.0 );
  mvPosition = uniforms.modelViewMatrix * mvPosition;
  // Jittered like the surfaces it outlines. Blended, so it writes no motion.
  output.Position = motionJitter(uniforms.projMatrix * mvPosition);
  return output;
}

@fragment
fn fs() -> SceneFragment {
  var color = wireframeUniforms.color;

  return sceneFragment(applySelectionTint(color, 1.0f));
}