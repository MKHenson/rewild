// Whole-frame tonemap: the single point where HDR scene radiance becomes
// displayable colour.
//
// Everything upstream now works in HDR — the scene pass, the sky/cloud blend,
// and the atmosphere composite that blends fog and god rays over the scene.
// This pass applies exposure, folds in bloom, runs one ACES curve over the
// whole image, and writes the 8-bit swapchain.
//
// Note: the scene and sky are still on radiance scales that differ by ~100x, so
// geometry reads far too dark through this curve. Falloff is now inverse-square
// on the sky's scale, but the light intensities feeding it are still the values
// authored against the old linear ramp; converting them is what closes the gap.

struct OutputUniforms {
  lightningFlash: f32,
  // Maps HDR radiance into the ACES curve's useful range; `Camera.exposure`,
  // which is where the documentation for it lives. The ray-coverage heuristic
  // in skyComposite.wgsl reasons about post-exposure brightness and reads the
  // same camera value.
  exposure: f32,
  // 1 normally, 0 while a material debug channel is up — see ToneMapPass.
  bloomScale: f32,
  // TONE_MAP_CURVES index: 0 ACES raw, 1 ACES sRGB, 2 AgX, 3 PBR Neutral, 4 AgX Punchy.
  curve: f32,
  // Contrast-adaptive sharpening, 0 (off) to 1. Set while the temporal
  // upscale is on.
  sharpness: f32,
};

struct VSOut {
  @builtin(position) position: vec4f,
};

@vertex fn vs(@builtin(vertex_index) vertexIndex: u32) -> VSOut {
  // One oversized triangle covering the viewport — no vertex buffer.
  let pos = array(
    vec2f(-1.0, -1.0),
    vec2f( 3.0, -1.0),
    vec2f(-1.0,  3.0),
  );

  var out: VSOut;
  out.position = vec4f(pos[vertexIndex], 0.0, 1.0);
  return out;
}

@group(0) @binding(0) var sceneTexture: texture_2d<f32>;
@group(0) @binding(1) var bloomTexture: texture_2d<f32>;
@group(0) @binding(2) var bloomSampler: sampler;
@group(0) @binding(3) var<uniform> uniforms: OutputUniforms;

@fragment fn fs(in: VSOut) -> @location(0) vec4f {
  let texel = vec2i(in.position.xy);

  // The HDR scene target is the same size as this pass's target, so this is
  // an exact 1:1 fetch.
  var sceneHDR = textureLoad(sceneTexture, texel, 0).rgb;
  if (uniforms.sharpness > 0.0) {
    sceneHDR = sharpen(texel, sceneHDR, uniforms.sharpness);
  }

  // Bloom is generated at a reduced resolution, so it is sampled rather than
  // fetched. Added before the tone curve so the ACES shoulder compresses
  // bright+bloom into a smooth glow instead of clipping it into a hard ring.
  let dims = vec2f(textureDimensions(sceneTexture));
  let uv = (vec2f(in.position.xy)) / dims;
  let bloom = textureSampleLevel(bloomTexture, bloomSampler, uv, 0.0).rgb;

  var color = toneMap(uniforms.exposure * (sceneHDR + bloom * uniforms.bloomScale), u32(uniforms.curve));

  // Lightning glare (LightningFlash): brightest at centre, dimmed at edges.
  // The flash lights the scene itself; this is only the eye dazzled by a bolt
  // in view, so it is applied after the curve.
  let flashVignette = 1.0 - smoothstep(0.3, 1.0, length(uv - vec2f(0.5, 0.5)));
  color += uniforms.lightningFlash * (0.6 + flashVignette * 0.4);

  // Half an LSB of triangular noise. ACES compresses a night sky into a handful
  // of 8-bit levels, and a smooth gradient across so few steps reads as contour
  // banding; sub-LSB noise pushes pixels across the rounding threshold in
  // proportion to where they sit between levels, so the eye integrates the steps
  // back into a gradient.
  return vec4f(color + triangularDither(in.position.xy), 1.0);
}

// Contrast-adaptive sharpening (after AMD's CAS) on the cross of 4 neighbours.
// It works on exposed colour over (1 + luma), which is in 0..1 as CAS needs,
// and sharpens less where the neighbourhood already has high contrast, so
// edges do not ring. Exposure takes the colour to the tone curve's scale
// first. `amount` runs from 0 to 1.
fn sharpen(texel: vec2i, centre: vec3f, amount: f32) -> vec3f {
  let last = vec2i(textureDimensions(sceneTexture)) - 1;
  let exposure = uniforms.exposure;
  let c = compressColour(centre * exposure);
  let n = compressColour(textureLoad(sceneTexture, clamp(texel + vec2i(0, -1), vec2i(0), last), 0).rgb * exposure);
  let s = compressColour(textureLoad(sceneTexture, clamp(texel + vec2i(0, 1), vec2i(0), last), 0).rgb * exposure);
  let e = compressColour(textureLoad(sceneTexture, clamp(texel + vec2i(1, 0), vec2i(0), last), 0).rgb * exposure);
  let w = compressColour(textureLoad(sceneTexture, clamp(texel + vec2i(-1, 0), vec2i(0), last), 0).rgb * exposure);
  let lo = min(c, min(min(n, s), min(e, w)));
  let hi = max(c, max(max(n, s), max(e, w)));
  let headroom = sqrt(saturate(min(lo, 1.0 - hi) / max(hi, vec3f(1e-4))));
  let weight = -headroom / mix(8.0, 5.0, saturate(amount));
  let sharpened = saturate((c + weight * (n + s + e + w)) / (1.0 + 4.0 * weight));
  return expandColour(sharpened) / exposure;
}

fn compressColour(c: vec3f) -> vec3f {
  return c / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722)));
}

fn expandColour(c: vec3f) -> vec3f {
  return c / max(1.0 - dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-4);
}

// Triangular-PDF dither in units of one 8-bit level. Two independent uniform
// hashes summed give a triangular distribution, which is the right shape for
// quantisation noise: it decorrelates the error from the signal, so banding does
// not simply become a lower-contrast band. Static per pixel — a time-varying
// pattern would shimmer on a still camera.
fn triangularDither(pixel: vec2f) -> f32 {
    let n1 = fract(sin(dot(pixel, vec2f(12.9898, 78.233))) * 43758.5453);
    let n2 = fract(sin(dot(pixel, vec2f(93.9898, 67.345))) * 24634.6345);
    return (n1 + n2 - 1.0) / 255.0;
}

// Display-encoded output for the 8-bit, non-sRGB frame target.
fn toneMap(x: vec3f, curve: u32) -> vec3f {
    switch curve {
        case 1u: { return linearToSrgb(tonemapACES(x)); }
        case 2u: { return tonemapAgX(x, false); }
        case 3u: { return linearToSrgb(tonemapPbrNeutral(x)); }
        case 4u: { return tonemapAgX(x, true); }
        default: { return tonemapACES(x); }
    }
}

fn linearToSrgb(c: vec3f) -> vec3f {
    let x = saturate(c);
    return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));
}

// AgX (Sobotka), minimal fit by Wrensch. `punchy` applies Blender's Punchy look
// (power 1.35, saturation 1.4) over the low-contrast base. Returns display-encoded values.
fn tonemapAgX(x: vec3f, punchy: bool) -> vec3f {
    let inset = mat3x3f(
        vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
        vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
        vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104)
    );
    let outset = mat3x3f(
        vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
        vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
        vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116)
    );
    const MIN_EV: f32 = -12.47393;
    const MAX_EV: f32 = 4.026069;
    var v = clamp(log2(max(inset * x, vec3f(1e-10))), vec3f(MIN_EV), vec3f(MAX_EV));
    v = (v - MIN_EV) / (MAX_EV - MIN_EV);
    let v2 = v * v;
    let v4 = v2 * v2;
    v = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
    if (punchy) {
        let luma = dot(v, vec3f(0.2126, 0.7152, 0.0722));
        v = pow(max(v, vec3f(0.0)), vec3f(1.35));
        v = luma + 1.4 * (v - luma);
    }
    return saturate(outset * v);
}

// Khronos PBR Neutral: hue-preserving highlight compression. Returns linear values.
fn tonemapPbrNeutral(hdr: vec3f) -> vec3f {
    const START_COMPRESSION: f32 = 0.8 - 0.04;
    const DESATURATION: f32 = 0.15;
    let lowest = min(hdr.r, min(hdr.g, hdr.b));
    let offset = select(0.04, lowest - 6.25 * lowest * lowest, lowest < 0.08);
    var color = hdr - offset;
    let peak = max(color.r, max(color.g, color.b));
    if (peak < START_COMPRESSION) {
        return color;
    }
    let d = 1.0 - START_COMPRESSION;
    let newPeak = 1.0 - d * d / (peak + d - START_COMPRESSION);
    color *= newPeak / peak;
    let g = 1.0 - 1.0 / (DESATURATION * (peak - newPeak) + 1.0);
    return mix(color, vec3f(newPeak), g);
}

// https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/
fn tonemapACES(x: vec3f) -> vec3f {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x*(a*x+b))/(x*(c*x+d)+e), vec3f(0.0), vec3f(1.0));
}
