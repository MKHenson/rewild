// Foam churned up where things break the water (SurfaceFoam): one value a
// texel over a window around the camera, stored wrapped so the window moves
// without a copy. Each update fades the foam, clears texels new to the
// window and adds the frame's splats.

const TEXELS: i32 = 256;
const TEXEL: f32 = 0.5;
const MAX_SPLATS: u32 = 64u;
// Foam a texel holds, at most.
const MOST: f32 = 2.0;

struct FoamParams {
  // The window's lowest cell, wrapped into the map.
  offset : vec2i,
  // Cells the window moved since the last update.
  shift : vec2i,
  // Share of its foam a texel keeps this update.
  keep : f32,
  count : u32,
}

@group(0) @binding(0) var<uniform> params : FoamParams;
// xy: metres from the window's lowest corner. z: radius in metres. w: foam
// at the centre.
@group(0) @binding(1) var<uniform> splats : array<vec4f, MAX_SPLATS>;
@group(0) @binding(2) var previous : texture_2d<f32>;
@group(0) @binding(3) var next : texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id : vec3u) {
  let texel = vec2i(id.xy);
  if (any(texel >= vec2i(TEXELS))) {
    return;
  }
  let local = (texel - params.offset + vec2i(TEXELS)) % vec2i(TEXELS);
  let before = local + params.shift;
  var foam = 0.0;
  if (all(before >= vec2i(0)) && all(before < vec2i(TEXELS))) {
    foam = textureLoad(previous, texel, 0).r * params.keep;
  }
  let at = (vec2f(local) + 0.5) * TEXEL;
  for (var i = 0u; i < params.count; i++) {
    let splat = splats[i];
    let d = length(at - splat.xy) / splat.z;
    let falloff = saturate(1.0 - d * d);
    foam += splat.w * falloff * falloff;
  }
  textureStore(next, texel, vec4f(min(foam, MOST), 0.0, 0.0, 0.0));
}
