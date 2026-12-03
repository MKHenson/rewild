// Temporal upscale (TAAU). Rebuilds the jittered HDR scene at the output size
// from this frame's samples and the reprojected history.
//
// For each output pixel:
//   1. Filter the 3x3 scene pixels around it. Each pixel's weight comes from
//      the distance between its unjittered sample point and the output pixel,
//      in output pixels. A sample counts only near the pixel it lands in, so
//      the jitter fills in detail finer than a scene pixel.
//   2. Take the motion of the nearest surface in that 3x3 (dilated motion), so
//      edges follow the foreground. Where all nine are sky, the motion comes
//      from the camera turn alone.
//   3. Fetch the history with a Catmull-Rom filter and clamp it to the colour
//      range of the 3x3 (mean +- CLAMP_SIGMA standard deviations, in YCoCg).
//   4. Blend by weight. The history keeps its accumulated weight in alpha, up
//      to a cap. A new sample near the pixel centre counts more than a far one.
//
// Two masks adjust steps 3 and 4, after AMD's FSR 2:
//   - Reactive (from the scene): water and see-through surfaces change in
//     ways their motion does not carry. They get a short history and a tight
//     clamp.
//   - Lock (kept here, per output pixel): a one-pixel ridge, such as a grass
//     blade or a twig, is missed by the jittered samples on most frames, and
//     the clamp would then cut it out of the history. A pixel that saw a ridge
//     is locked for a few frames, and a locked pixel gets a wider clamp.
//
// The blend and clamp run on colour over (1 + luma), so one very bright sample
// cannot dominate a pixel. Writes the output colour and the new history.

#include "../shader-lib/motion.wgsl"

struct Params {
  // Clip space to view space, unjittered. For sky motion.
  inverseProjection: mat4x4f,
  // Scene size and output size, in pixels.
  inputSize: vec2f,
  outputSize: vec2f,
  // The scene's jitter this frame, in scene pixels. A scene pixel's sample
  // point is its centre less this offset.
  jitter: vec2f,
  // 1 when the history holds the previous frame, 0 after a cut or resize.
  historyValid: f32,
  // The cap on accumulated history weight, for surfaces and for sky.
  maxHistory: f32,
  skyMaxHistory: f32,
}

@group(0) @binding(0) var sceneColor: texture_2d<f32>;
@group(0) @binding(1) var sceneMotion: texture_2d<f32>;
@group(0) @binding(2) var sceneDepth: texture_depth_2d;
@group(0) @binding(3) var history: texture_2d<f32>;
@group(0) @binding(4) var historySampler: sampler;
@group(0) @binding(5) var<uniform> params: Params;
@group(0) @binding(6) var<uniform> frameMotion: FrameMotion;
@group(0) @binding(7) var sceneReactive: texture_2d<f32>;
@group(0) @binding(8) var lockHistory: texture_2d<f32>;

// The colour range a history sample may keep, in standard deviations.
const CLAMP_SIGMA: f32 = 1.25;
// The range for a fully locked pixel.
const LOCKED_CLAMP_SIGMA: f32 = 3.0;
// A fully reactive pixel's clamp is this share of CLAMP_SIGMA.
const REACTIVE_CLAMP_SHARE: f32 = 0.5;
// The history weight cap of a fully reactive pixel.
const REACTIVE_MAX_HISTORY: f32 = 1.0;
// Reactive above this releases a lock: a lock keeps history, which is wrong
// for a surface whose history cannot be trusted.
const REACTIVE_LOCK_RELEASE: f32 = 0.2;
// A ridge is a pixel brighter or darker than both pixels across it, by at
// least this share of its own compressed luma, plus LOCK_FLOOR.
const LOCK_CONTRAST: f32 = 0.25;
const LOCK_FLOOR: f32 = 0.02;
// What a lock keeps each frame when no ridge renews it. About 7 frames to half.
const LOCK_DECAY: f32 = 0.9;
// Output pixels of motion at which the weight cap is halved. Every
// reprojection resamples the history and softens it a little.
const MOTION_SOFTEN_PIXELS: f32 = 16.0;
// Sharpness of the sample filter, a Gaussian fit to Blackman-Harris, over
// distances in output pixels.
const FILTER_SHARPNESS: f32 = 2.29;
// The least weight this frame's colour gets in the blend. The filtered colour
// is softer when no sample lands near the pixel, but without this floor the
// pixel would keep stale history for too long while things move.
const MIN_CURRENT_WEIGHT: f32 = 0.1;

struct TaauOutput {
  @location(0) color: vec4f,
  @location(1) history: vec4f,
  @location(2) lock: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// Whether the middle of a 3x3, row-major, is a ridge across any of the four
// lines through it: brighter, or darker, than both pixels on the line.
fn isRidge(lumas: array<f32, 9>) -> bool {
  // A var, so it may be indexed by the loop counter.
  var l = lumas;
  let c = l[4];
  let threshold = LOCK_CONTRAST * c + LOCK_FLOOR;
  var ridge = false;
  for (var i = 0; i < 4; i++) {
    let a = c - l[i];
    let b = c - l[8 - i];
    ridge = ridge || (min(a, b) > threshold) || (max(a, b) < -threshold);
  }
  return ridge;
}

// Colour over (1 + luma), and back.
fn compress(c: vec3f) -> vec3f {
  return c / (1.0 + luma(c));
}

fn expand(c: vec3f) -> vec3f {
  return c / max(1.0 - luma(c), 1e-4);
}

fn toYCoCg(c: vec3f) -> vec3f {
  return vec3f(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b
  );
}

fn fromYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

// Tests the exponent bits, not `x != x`: fast-math compilers can fold a NaN
// comparison away.
fn isFinite(v: vec4f) -> bool {
  let exponent = bitcast<vec4u>(v) & vec4u(0x7f800000u);
  return all(exponent != vec4u(0x7f800000u));
}

// The history at `uv` through a Catmull-Rom filter, in five bilinear taps.
fn sampleHistory(uv: vec2f) -> vec4f {
  let size = params.outputSize;
  let samplePos = uv * size;
  let texPos1 = floor(samplePos - 0.5) + 0.5;
  let f = samplePos - texPos1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let texPos0 = (texPos1 - 1.0) / size;
  let texPos3 = (texPos1 + 2.0) / size;
  let texPos12 = (texPos1 + w2 / w12) / size;

  let a = w12.x * w0.y;
  let b = w0.x * w12.y;
  let c = w12.x * w12.y;
  let d = w3.x * w12.y;
  let e = w12.x * w3.y;
  var result = textureSampleLevel(history, historySampler, vec2f(texPos12.x, texPos0.y), 0.0) * a;
  result += textureSampleLevel(history, historySampler, vec2f(texPos0.x, texPos12.y), 0.0) * b;
  result += textureSampleLevel(history, historySampler, texPos12, 0.0) * c;
  result += textureSampleLevel(history, historySampler, vec2f(texPos3.x, texPos12.y), 0.0) * d;
  result += textureSampleLevel(history, historySampler, vec2f(texPos12.x, texPos3.y), 0.0) * e;
  // The corner taps are left out, so the weights do not sum to one.
  return max(result / (a + b + c + d + e), vec4f(0.0));
}

// Screen motion of a sky pixel, from the camera turn alone. A direction has
// w = 0, so the camera's travel drops out, as it should at infinity.
fn skyMotion(uv: vec2f) -> vec2f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let view = params.inverseProjection * vec4f(ndc, 1.0, 1.0);
  let previous = frameMotion.reprojection * vec4f(view.xyz / view.w, 0.0);
  if (previous.w <= 0.0) {
    return vec2f(0.0);
  }
  let previousNdc = previous.xy / previous.w;
  let previousUv = vec2f(previousNdc.x * 0.5 + 0.5, 0.5 - previousNdc.y * 0.5);
  return uv - previousUv;
}

@fragment
fn fs(@builtin(position) position: vec4f) -> TaauOutput {
  let uv = position.xy / params.outputSize;
  let inPos = uv * params.inputSize;
  let centre = vec2i(floor(inPos));
  let last = vec2i(params.inputSize) - 1;
  let upscale = params.outputSize / params.inputSize;

  var sum = vec3f(0.0);
  var weightSum = 0.0;
  var nearestWeight = 0.0;
  var mean = vec3f(0.0);
  var meanSquare = vec3f(0.0);
  var closestDepth = 2.0;
  var closest = centre;
  var lumas: array<f32, 9>;
  var reactive = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let p = clamp(centre + vec2i(x, y), vec2i(0), last);
      let colour = compress(max(textureLoad(sceneColor, p, 0).rgb, vec3f(0.0)));
      lumas[(y + 1) * 3 + (x + 1)] = luma(colour);
      reactive = max(reactive, textureLoad(sceneReactive, p, 0).r);
      let offset = (vec2f(p) + 0.5 - params.jitter - inPos) * upscale;
      let w = exp(-FILTER_SHARPNESS * dot(offset, offset));
      sum += colour * w;
      weightSum += w;
      nearestWeight = max(nearestWeight, w);
      let ycocg = toYCoCg(colour);
      mean += ycocg;
      meanSquare += ycocg * ycocg;
      let depth = textureLoad(sceneDepth, p, 0);
      if (depth < closestDepth) {
        closestDepth = depth;
        closest = p;
      }
    }
  }
  let current = sum / max(weightSum, 1e-4);
  mean /= 9.0;
  let sigma = sqrt(max(meanSquare / 9.0 - mean * mean, vec3f(0.0)));

  let isSky = closestDepth >= 1.0;
  var motion = textureLoad(sceneMotion, closest, 0).xy;
  if (isSky) {
    motion = skyMotion(uv);
  }
  let previousUv = uv - motion;

  // A sample on the pixel centre counts as one. History counts as the weight
  // it built up, up to the cap.
  let currentWeight = max(nearestWeight, MIN_CURRENT_WEIGHT);
  var historyWeight = 0.0;
  var historyColour = vec3f(0.0);
  let onScreen = all(previousUv >= vec2f(0.0)) && all(previousUv <= vec2f(1.0));
  let hasHistory = params.historyValid > 0.5 && onScreen;

  // The lock follows the motion like the colour does, and a ridge renews it.
  var lock = 0.0;
  if (hasHistory) {
    lock = textureSampleLevel(lockHistory, historySampler, previousUv, 0.0).r * LOCK_DECAY;
  }
  if (isRidge(lumas)) {
    lock = 1.0;
  }
  if (reactive > REACTIVE_LOCK_RELEASE || isSky) {
    lock = 0.0;
  }

  if (hasHistory) {
    let clampSigma = mix(CLAMP_SIGMA, LOCKED_CLAMP_SIGMA, lock) *
      mix(1.0, REACTIVE_CLAMP_SHARE, reactive);
    let h = sampleHistory(previousUv);
    let clamped = clamp(toYCoCg(compress(h.rgb)), mean - clampSigma * sigma, mean + clampSigma * sigma);
    historyColour = fromYCoCg(clamped);
    let motionPixels = length(motion * params.outputSize);
    let cap = mix(select(params.maxHistory, params.skyMaxHistory, isSky), REACTIVE_MAX_HISTORY, reactive) /
      (1.0 + motionPixels / MOTION_SOFTEN_PIXELS);
    historyWeight = min(h.a, cap);
  }

  let total = historyWeight + currentWeight;
  let blended = (historyColour * historyWeight + current * currentWeight) / total;
  var result = vec4f(expand(blended), total);
  if (!isFinite(result)) {
    result = vec4f(expand(current), currentWeight);
  }

  var out: TaauOutput;
  out.color = vec4f(result.rgb, 1.0);
  out.history = result;
  out.lock = vec4f(lock, 0.0, 0.0, 0.0);
  return out;
}

// Copies the scene depth to the output size, nearest texel, for the passes
// that depth-test after the upscale.
@fragment
fn fsDepth(@builtin(position) position: vec4f) -> @builtin(frag_depth) f32 {
  let p = vec2i(position.xy / params.outputSize * params.inputSize);
  return textureLoad(sceneDepth, min(p, vec2i(params.inputSize) - 1), 0);
}
