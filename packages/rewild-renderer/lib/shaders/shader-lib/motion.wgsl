// Motion vectors and temporal jitter for shaders drawn in the scene and water
// passes. FrameMotion (renderers/motion/FrameMotion.ts) fills the uniform.
//
// The host declares the uniform at a binding of its own choice, with this name:
//   @group(G) @binding(B) var<uniform> frameMotion: FrameMotion;
//
// Vertex stage, for each vertex:
//   1. Compute the unjittered clip position `clip` as before.
//   2. Compute `previousView`: the vertex's position last frame, in the CURRENT
//      view space. A static vertex uses its current view position. A moving
//      one uses its previous model-view matrix, previous bones or previous
//      wind time.
//   3. Write `Position = motionJitter(clip)`, and pass `clip` and
//      `motionPreviousClip(previousView)` to the fragment stage.
// Fragment stage: set `sceneMotion = motionVector(clip, previousClip)` before
// `return sceneFragment(color);`.

struct FrameMotion {
  // Current view space to the previous frame's clip space, unjittered.
  reprojection: mat4x4f,
  // This frame's jitter in NDC units. Zero when jitter is off.
  jitter: vec2f,
  _pad: vec2f,
}

// The position to rasterise: the unjittered clip position, offset by this
// frame's jitter.
fn motionJitter(clip: vec4f) -> vec4f {
  return vec4f(clip.xy + frameMotion.jitter * clip.w, clip.zw);
}

// The previous clip position of a point. `previousView` is where the point was
// last frame, given in the current view space.
fn motionPreviousClip(previousView: vec3f) -> vec4f {
  return frameMotion.reprojection * vec4f(previousView, 1.0);
}

// Screen motion since the previous frame, in UV units (current minus previous,
// y down). Both inputs are unjittered clip positions, so a still scene reports
// zero motion while jitter is on. A point that was behind the previous camera
// has no valid previous position and reports zero motion.
fn motionVector(clip: vec4f, previousClip: vec4f) -> vec2f {
  if (previousClip.w <= 0.0) {
    return vec2f(0.0);
  }
  let current = clip.xy / clip.w;
  let previous = previousClip.xy / previousClip.w;
  return (current - previous) * vec2f(0.5, -0.5);
}
