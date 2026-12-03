// Shows the scene's motion target over the whole screen. Hue is the direction
// of motion and brightness its length. Mid grey is no motion. Full brightness
// is `scale` scene pixels of motion or more.

struct DebugParams {
  // The canvas size in pixels.
  canvasSize: vec2f,
  // Scene pixels of motion that show at full brightness.
  scale: f32,
  _pad: f32,
}

@group(0) @binding(0) var motionTexture: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: DebugParams;

@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn hueToRgb(hue: f32) -> vec3f {
  let k = vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0);
  return saturate(abs(fract(hue + k) * 6.0 - 3.0) - 1.0);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(motionTexture));
  let texel = vec2i(min(position.xy / params.canvasSize * size, size - 1.0));
  let motion = textureLoad(motionTexture, texel, 0).xy * size;
  let pixels = length(motion);
  if (pixels < 1e-3) {
    return vec4f(vec3f(0.5), 1.0);
  }
  let hue = atan2(motion.y, motion.x) / 6.283185307 + 0.5;
  let strength = saturate(pixels / params.scale);
  return vec4f(mix(vec3f(0.5), hueToRgb(hue), strength), 1.0);
}
