// Builds the atmosphere LUTs: transmittance and multiple scattering when the
// medium changes, sky-view every frame. Composed after atmosphere-common.wgsl.

// Mirrored in Atmosphere.ts (writeUniforms).
struct AtmosphereParams {
    rayleighScattering: vec3f,   // per km at the ground
    rayleighScaleHeight: f32,    // km
    mieScattering: vec3f,
    mieScaleHeight: f32,
    mieExtinction: vec3f,
    mieG: f32,
    ozoneAbsorption: vec3f,      // per km at the layer peak
    groundAlbedo: f32,
    sunDirection: vec3f,
    viewHeight: f32,             // km from the planet centre
    sunIlluminance: vec3f,
    _pad: f32,
};

@group(0) @binding(0) var<uniform> atmosphere: AtmosphereParams;
@group(0) @binding(1) var lutSampler: sampler;
@group(0) @binding(2) var transmittanceIn: texture_2d<f32>;
@group(0) @binding(3) var multiScatterIn: texture_2d<f32>;
@group(0) @binding(4) var lutOut: texture_storage_2d<rgba16float, write>;

// Ozone sits in a layer peaking at 25 km and gone by 10 and 40 km.
const OZONE_PEAK: f32 = 25.0;
const OZONE_HALF_WIDTH: f32 = 15.0;

const TRANSMITTANCE_STEPS: i32 = 40;
const MULTI_SCATTER_DIRECTIONS: i32 = 64;
const MULTI_SCATTER_STEPS: i32 = 20;
const SKY_VIEW_STEPS: i32 = 32;

struct Medium {
    rayleigh: vec3f,
    mie: vec3f,
    scattering: vec3f,
    extinction: vec3f,
};

fn sampleMedium(r: f32) -> Medium {
    let h = max(r - ATMOSPHERE_BOTTOM, 0.0);
    let rayleighDensity = exp(-h / atmosphere.rayleighScaleHeight);
    let mieDensity = exp(-h / atmosphere.mieScaleHeight);
    let ozoneDensity = max(0.0, 1.0 - abs(h - OZONE_PEAK) / OZONE_HALF_WIDTH);

    var m: Medium;
    m.rayleigh = atmosphere.rayleighScattering * rayleighDensity;
    m.mie = atmosphere.mieScattering * mieDensity;
    m.scattering = m.rayleigh + m.mie;
    m.extinction = m.rayleigh + atmosphere.mieExtinction * mieDensity + atmosphere.ozoneAbsorption * ozoneDensity;
    return m;
}

fn rayleighPhase(cosTheta: f32) -> f32 {
    return 3.0 / (16.0 * ATMOSPHERE_PI) * (1.0 + cosTheta * cosTheta);
}

// Cornette-Shanks.
fn miePhase(cosTheta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let denom = pow(max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4), 1.5);
    return 3.0 / (8.0 * ATMOSPHERE_PI) * ((1.0 - g2) * (1.0 + cosTheta * cosTheta)) / ((2.0 + g2) * denom);
}

fn multiScatter(r: f32, muS: f32) -> vec3f {
    return textureSampleLevel(multiScatterIn, lutSampler, multiScatterUv(r, muS), 0.0).rgb;
}

@compute @workgroup_size(8, 8)
fn transmittanceMain(@builtin(global_invocation_id) id: vec3u) {
    if (any(id.xy >= vec2u(TRANSMITTANCE_LUT_SIZE))) {
        return;
    }
    let rMu = transmittanceRMu((vec2f(id.xy) + 0.5) / TRANSMITTANCE_LUT_SIZE);
    let r = rMu.x;
    let mu = rMu.y;
    let tMax = max(atmoRaySphere(r, mu, ATMOSPHERE_TOP), 0.0);
    let dt = tMax / f32(TRANSMITTANCE_STEPS);

    var opticalDepth = vec3f(0.0);
    for (var i = 0; i < TRANSMITTANCE_STEPS; i++) {
        let t = (f32(i) + 0.5) * dt;
        let rt = sqrt(r * r + t * t + 2.0 * r * mu * t);
        opticalDepth += sampleMedium(rt).extinction * dt;
    }
    textureStore(lutOut, id.xy, vec4f(exp(-opticalDepth), 1.0));
}

// Uniformly spread directions on the sphere (spherical Fibonacci).
fn sphereDirection(i: i32, count: i32) -> vec3f {
    let golden = 2.39996323;
    let y = 1.0 - (f32(i) + 0.5) / f32(count) * 2.0;
    let radius = sqrt(max(1.0 - y * y, 0.0));
    let phi = golden * f32(i);
    return vec3f(cos(phi) * radius, y, sin(phi) * radius);
}

// Second-order scattering with an isotropic phase, and the fraction of light a
// unit of in-scatter re-scatters: the two terms of Hillaire's infinite series.
@compute @workgroup_size(8, 8)
fn multiScatterMain(@builtin(global_invocation_id) id: vec3u) {
    let size = u32(MULTI_SCATTER_LUT_SIZE);
    if (id.x >= size || id.y >= size) {
        return;
    }
    let uv = (vec2f(id.xy) + 0.5) / MULTI_SCATTER_LUT_SIZE;
    let muS = atmoFromSubUv(uv.x, MULTI_SCATTER_LUT_SIZE) * 2.0 - 1.0;
    let r = ATMOSPHERE_BOTTOM + saturate(atmoFromSubUv(uv.y, MULTI_SCATTER_LUT_SIZE)) * (ATMOSPHERE_TOP - ATMOSPHERE_BOTTOM);
    let sunDir = vec3f(sqrt(max(1.0 - muS * muS, 0.0)), muS, 0.0);
    let origin = vec3f(0.0, r, 0.0);
    let isotropicPhase = 1.0 / (4.0 * ATMOSPHERE_PI);

    var luminance = vec3f(0.0);
    var transfer = vec3f(0.0);
    for (var d = 0; d < MULTI_SCATTER_DIRECTIONS; d++) {
        let dir = sphereDirection(d, MULTI_SCATTER_DIRECTIONS);
        let tGround = atmoRaySphere(r, dir.y, ATMOSPHERE_BOTTOM);
        let tTop = atmoRaySphere(r, dir.y, ATMOSPHERE_TOP);
        let hitsGround = tGround > 0.0;
        let tMax = select(max(tTop, 0.0), tGround, hitsGround);
        let dt = tMax / f32(MULTI_SCATTER_STEPS);

        var throughput = vec3f(1.0);
        var pathLuminance = vec3f(0.0);
        var pathTransfer = vec3f(0.0);
        for (var i = 0; i < MULTI_SCATTER_STEPS; i++) {
            let p = origin + dir * ((f32(i) + 0.5) * dt);
            let rt = length(p);
            let medium = sampleMedium(rt);
            let stepTransmittance = exp(-medium.extinction * dt);
            let extinction = max(medium.extinction, vec3f(1e-6));
            let sun = atmoSunTransmittance(transmittanceIn, lutSampler, rt, dot(p / rt, sunDir));

            let inScatter = sun * medium.scattering * isotropicPhase;
            pathLuminance += throughput * (inScatter - inScatter * stepTransmittance) / extinction;
            pathTransfer += throughput * (medium.scattering - medium.scattering * stepTransmittance) / extinction;
            throughput *= stepTransmittance;
        }

        if (hitsGround) {
            let ground = origin + dir * tGround;
            let up = normalize(ground);
            let sun = atmoSunTransmittance(transmittanceIn, lutSampler, ATMOSPHERE_BOTTOM, dot(up, sunDir));
            pathLuminance += throughput * sun * saturate(dot(up, sunDir)) * atmosphere.groundAlbedo / ATMOSPHERE_PI;
        }

        luminance += pathLuminance;
        transfer += pathTransfer;
    }

    let count = f32(MULTI_SCATTER_DIRECTIONS);
    let secondOrder = luminance / count;
    let fraction = transfer / count * isotropicPhase * 4.0 * ATMOSPHERE_PI;
    textureStore(lutOut, id.xy, vec4f(secondOrder / max(vec3f(1.0) - fraction, vec3f(1e-3)), 1.0));
}

@compute @workgroup_size(8, 8)
fn skyViewMain(@builtin(global_invocation_id) id: vec3u) {
    if (any(id.xy >= vec2u(SKY_VIEW_LUT_SIZE))) {
        return;
    }
    let viewHeight = atmosphere.viewHeight;
    let angles = skyViewAngles(viewHeight, (vec2f(id.xy) + 0.5) / SKY_VIEW_LUT_SIZE);
    let viewZenithCos = angles.x;
    let lightViewCos = angles.y;

    let sunZenithCos = clamp(atmosphere.sunDirection.y, -1.0, 1.0);
    let sunDir = vec3f(sqrt(max(1.0 - sunZenithCos * sunZenithCos, 0.0)), sunZenithCos, 0.0);
    let viewSin = sqrt(max(1.0 - viewZenithCos * viewZenithCos, 0.0));
    let dir = vec3f(viewSin * lightViewCos, viewZenithCos, viewSin * sqrt(max(1.0 - lightViewCos * lightViewCos, 0.0)));
    let origin = vec3f(0.0, viewHeight, 0.0);

    let tGround = atmoRaySphere(viewHeight, viewZenithCos, ATMOSPHERE_BOTTOM);
    let tTop = atmoRaySphere(viewHeight, viewZenithCos, ATMOSPHERE_TOP);
    let tMax = select(max(tTop, 0.0), tGround, tGround > 0.0);

    let cosTheta = dot(dir, sunDir);
    let phaseR = rayleighPhase(cosTheta);
    let phaseM = miePhase(cosTheta, atmosphere.mieG);

    // Steps grow quadratically: the dense air near the eye matters most.
    let n = f32(SKY_VIEW_STEPS);
    var throughput = vec3f(1.0);
    var luminance = vec3f(0.0);
    var tPrev = 0.0;
    for (var i = 0; i < SKY_VIEW_STEPS; i++) {
        let s = (f32(i) + 1.0) / n;
        let tNext = tMax * s * s;
        let dt = tNext - tPrev;
        let t = tPrev + 0.3 * dt;
        tPrev = tNext;

        let p = origin + dir * t;
        let rt = length(p);
        let muS = dot(p / rt, sunDir);
        let medium = sampleMedium(rt);
        let stepTransmittance = exp(-medium.extinction * dt);
        let extinction = max(medium.extinction, vec3f(1e-6));

        let sun = atmoSunTransmittance(transmittanceIn, lutSampler, rt, muS);
        let single = sun * (medium.rayleigh * phaseR + medium.mie * phaseM);
        let multiple = multiScatter(rt, muS) * medium.scattering;
        let inScatter = single + multiple;

        luminance += throughput * (inScatter - inScatter * stepTransmittance) / extinction;
        throughput *= stepTransmittance;
    }

    textureStore(lutOut, id.xy, vec4f(luminance * atmosphere.sunIlluminance, 1.0));
}
