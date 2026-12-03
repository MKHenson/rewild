// Fragment output of a shader drawn in the scene pass. Location 1 carries the
// occludable ambient (sky IBL after material occlusion) already summed into
// location 0, which the SSAO resolve scales back by the screen-space
// occlusion. Shading code sets `sceneIndirect`; anything that leaves it at zero
// is not occluded.
//
// Location 2 carries the screen motion since the previous frame, in UV units.
// The host sets `sceneMotion` from motionVector() (motion.wgsl). Anything that
// leaves it at zero reports no motion.
//
// Location 3 carries the reactive mask, 0 to 1: how far the temporal upscale
// may not trust the pixel's history. A see-through or fast-changing surface
// sets `sceneReactive`. Only pipelines built with `writesReactive` store it.
//
// Include once per host, and end the fragment entry point with
// `return sceneFragment(color);`.

var<private> sceneIndirect: vec3f;
var<private> sceneMotion: vec2f;
var<private> sceneReactive: f32;

struct SceneFragment {
  @location(0) color: vec4f,
  @location(1) indirect: vec4f,
  @location(2) motion: vec2f,
  @location(3) reactive: vec4f,
}

fn sceneFragment(color: vec4f) -> SceneFragment {
  return SceneFragment(color, vec4f(sceneIndirect, 0.0), sceneMotion, vec4f(sceneReactive, 0.0, 0.0, 0.0));
}
