// Physical atmosphere after Hillaire, "A Scalable and Production Ready Sky and
// Atmosphere Rendering Technique" (2020). Lengths in km; radii from the planet
// centre. Shared by the LUT compute passes and every shader that samples them.

const ATMOSPHERE_BOTTOM: f32 = 6360.0;
const ATMOSPHERE_TOP: f32 = 6460.0;
const ATMOSPHERE_PI: f32 = 3.14159265358979;

// Mirrored in AtmosphereLuts.ts.
const TRANSMITTANCE_LUT_SIZE: vec2f = vec2f(256.0, 64.0);
const MULTI_SCATTER_LUT_SIZE: f32 = 32.0;
const SKY_VIEW_LUT_SIZE: vec2f = vec2f(192.0, 108.0);

// Half-width, as a zenith cosine, of the fade as the sun crosses a point's
// horizon: roughly the sun's angular radius, so it sets as a disc, not a point.
const SUN_HORIZON_SOFTNESS: f32 = 0.005;

fn atmoLuminance(c: vec3f) -> f32 {
    return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// Nearest positive distance from radius r, zenith cosine mu, to a sphere of
// `radius` about the planet centre; -1 when there is none.
fn atmoRaySphere(r: f32, mu: f32, radius: f32) -> f32 {
    let b = r * mu;
    let disc = b * b - (r * r - radius * radius);
    if (disc < 0.0) {
        return -1.0;
    }
    let s = sqrt(disc);
    let t0 = -b - s;
    if (t0 > 0.0) {
        return t0;
    }
    let t1 = -b + s;
    return select(-1.0, t1, t1 > 0.0);
}

fn atmoToSubUv(u: f32, resolution: f32) -> f32 {
    return (u + 0.5 / resolution) * (resolution / (resolution + 1.0));
}

fn atmoFromSubUv(u: f32, resolution: f32) -> f32 {
    return (u - 0.5 / resolution) * (resolution / (resolution - 1.0));
}

// Transmittance LUT (Bruneton): x is the distance to the top of the atmosphere
// between its shortest and horizon-grazing lengths, y the height. Only rays that
// clear the ground are stored.
fn transmittanceUv(r: f32, mu: f32) -> vec2f {
    let H = sqrt(ATMOSPHERE_TOP * ATMOSPHERE_TOP - ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM);
    let rho = sqrt(max(r * r - ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM, 0.0));
    let disc = r * r * (mu * mu - 1.0) + ATMOSPHERE_TOP * ATMOSPHERE_TOP;
    let d = max(-r * mu + sqrt(max(disc, 0.0)), 0.0);
    let dMin = ATMOSPHERE_TOP - r;
    let dMax = rho + H;
    return vec2f((d - dMin) / (dMax - dMin), rho / H);
}

// Inverse of transmittanceUv: (r, mu).
fn transmittanceRMu(uv: vec2f) -> vec2f {
    let H = sqrt(ATMOSPHERE_TOP * ATMOSPHERE_TOP - ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM);
    let rho = H * uv.y;
    let r = sqrt(rho * rho + ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM);
    let dMin = ATMOSPHERE_TOP - r;
    let dMax = rho + H;
    let d = dMin + uv.x * (dMax - dMin);
    var mu = 1.0;
    if (d > 0.0) {
        mu = (H * H - rho * rho - d * d) / (2.0 * r * d);
    }
    return vec2f(r, clamp(mu, -1.0, 1.0));
}

// Sunlight reaching radius r with the sun at zenith cosine muS, faded out as the
// sun drops behind the planet as seen from there.
fn atmoSunTransmittance(lut: texture_2d<f32>, lutSampler: sampler, r: f32, muS: f32) -> vec3f {
    let sinHorizon = ATMOSPHERE_BOTTOM / r;
    let cosHorizon = -sqrt(max(1.0 - sinHorizon * sinHorizon, 0.0));
    let visible = smoothstep(cosHorizon - SUN_HORIZON_SOFTNESS, cosHorizon + SUN_HORIZON_SOFTNESS, muS);
    let uv = transmittanceUv(r, max(muS, cosHorizon));
    return visible * textureSampleLevel(lut, lutSampler, uv, 0.0).rgb;
}

fn multiScatterUv(r: f32, muS: f32) -> vec2f {
    let uv = vec2f(muS * 0.5 + 0.5, (r - ATMOSPHERE_BOTTOM) / (ATMOSPHERE_TOP - ATMOSPHERE_BOTTOM));
    return vec2f(atmoToSubUv(saturate(uv.x), MULTI_SCATTER_LUT_SIZE), atmoToSubUv(saturate(uv.y), MULTI_SCATTER_LUT_SIZE));
}

// Sky-view LUT: x is azimuth from the sun (sun side at 0, square-root spaced),
// y the view zenith angle, split at the horizon with resolution packed toward it.
fn skyViewUv(viewHeight: f32, viewZenithCos: f32, lightViewCos: f32) -> vec2f {
    let vHorizon = sqrt(max(viewHeight * viewHeight - ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM, 0.0));
    let beta = acos(clamp(vHorizon / viewHeight, -1.0, 1.0));
    let zenithHorizonAngle = ATMOSPHERE_PI - beta;
    let viewZenithAngle = acos(clamp(viewZenithCos, -1.0, 1.0));

    var v: f32;
    if (viewZenithAngle < zenithHorizonAngle) {
        v = (1.0 - sqrt(max(1.0 - viewZenithAngle / zenithHorizonAngle, 0.0))) * 0.5;
    } else {
        v = sqrt(max((viewZenithAngle - zenithHorizonAngle) / beta, 0.0)) * 0.5 + 0.5;
    }
    let u = sqrt(saturate(-lightViewCos * 0.5 + 0.5));
    return vec2f(atmoToSubUv(u, SKY_VIEW_LUT_SIZE.x), atmoToSubUv(v, SKY_VIEW_LUT_SIZE.y));
}

// Inverse of skyViewUv: (viewZenithCos, lightViewCos).
fn skyViewAngles(viewHeight: f32, texUv: vec2f) -> vec2f {
    let uv = vec2f(atmoFromSubUv(texUv.x, SKY_VIEW_LUT_SIZE.x), atmoFromSubUv(texUv.y, SKY_VIEW_LUT_SIZE.y));
    let vHorizon = sqrt(max(viewHeight * viewHeight - ATMOSPHERE_BOTTOM * ATMOSPHERE_BOTTOM, 0.0));
    let beta = acos(clamp(vHorizon / viewHeight, -1.0, 1.0));
    let zenithHorizonAngle = ATMOSPHERE_PI - beta;

    var viewZenithCos: f32;
    if (uv.y < 0.5) {
        let c = 1.0 - 2.0 * uv.y;
        viewZenithCos = cos(zenithHorizonAngle * (1.0 - c * c));
    } else {
        let c = uv.y * 2.0 - 1.0;
        viewZenithCos = cos(zenithHorizonAngle + beta * c * c);
    }
    let c = uv.x * uv.x;
    return vec2f(viewZenithCos, -(c * 2.0 - 1.0));
}
