// Light on a camera-facing puff of spray or mist (particles.wgsl,
// sea-spray.wgsl). A card has no shape of its own, so each pixel takes the
// normal of a sphere seen through it, softened toward the camera. The sun
// lights that sphere with wrapped diffuse light, and the thin parts of a puff
// also pass sunlight forward toward the viewer. The sky lights it along the
// normal, so the sky lights its top and the darker ground or sea lights its
// underside.

const PUFF_PI : f32 = 3.14159265;
// 0..1: how far a puff's normal bends from the camera toward the sphere. At 1
// its edge faces fully sideways.
const PUFF_ROUND : f32 = 0.75;
// How far round its dark side sunlight wraps. Mist lets light through, so its
// terminator is soft.
const PUFF_WRAP : f32 = 0.5;
// The Henyey-Greenstein asymmetry of the forward scatter. Water droplets
// scatter strongly forward.
const PUFF_FORWARD : f32 = 0.6;

// The normal at a pixel `offset` from a puff's centre, in units of its half
// size along the camera's `right` and `up`. `toCamera` is from the pixel to
// the camera.
fn puffNormal(offset : vec2f, right : vec3f, up : vec3f, toCamera : vec3f) -> vec3f {
  let bulge = sqrt(max(1.0 - dot(offset, offset), 0.0));
  let sphere = normalize(right * offset.x + up * offset.y + toCamera * bulge);
  return normalize(mix(toCamera, sphere, PUFF_ROUND));
}

// The sun light a puff sends toward the camera, per unit of sun radiance and
// of albedo. `view` is from the camera to the pixel. `thin` 0..1 is the share
// of the sun's light that passes through the puff instead of off its surface.
fn puffSun(normal : vec3f, view : vec3f, toSun : vec3f, thin : f32) -> f32 {
  let diffuse = max(dot(normal, toSun) + PUFF_WRAP, 0.0) / ((1.0 + PUFF_WRAP) * PUFF_PI);
  let g = PUFF_FORWARD;
  let mu = dot(view, toSun);
  let phase = (1.0 - g * g) / (4.0 * PUFF_PI * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  return mix(diffuse, phase, thin);
}

// How much of the sun passes through a puff of texture opacity `alpha`: its
// thin edges pass most, its thick core least.
fn puffThin(alpha : f32) -> f32 {
  return mix(0.6, 0.15, saturate(alpha));
}
