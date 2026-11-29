// Samples the atmosphere LUTs that AtmosphereLuts builds. The host declares
// `transmittanceLut`, `skyViewLut` and `atmosphereSampler` (linear, clamped)
// and an `object` with a world-space `cameraPosition`.

#include "./atmosphere-common.wgsl"

// The sky-view LUT is built for the camera's height; mirrored in Atmosphere.ts.
fn atmosphereViewHeight() -> f32 {
    return clamp(
        ATMOSPHERE_BOTTOM + max(object.cameraPosition.y, 0.0) * 0.001,
        ATMOSPHERE_BOTTOM + 0.001,
        ATMOSPHERE_TOP - 0.01
    );
}

// Clear-sky radiance along `dir`, lit by the sun along `sunDir`.
fn atmosphereSkyRadiance(dir: vec3f, sunDir: vec3f) -> vec3f {
    let dirH = vec2f(dir.x, dir.z);
    let sunH = vec2f(sunDir.x, sunDir.z);
    let lengths = length(dirH) * length(sunH);
    let lightViewCos = select(1.0, dot(dirH, sunH) / lengths, lengths > 1e-8);
    let uv = skyViewUv(atmosphereViewHeight(), dir.y, lightViewCos);
    return textureSampleLevel(skyViewLut, atmosphereSampler, uv, 0.0).rgb;
}

// Fraction of sunlight reaching `altitude` metres with the sun at elevation
// sine `sunDotUp`, zero once the planet hides it.
fn atmosphereSunTransmittance(altitude: f32, sunDotUp: f32) -> vec3f {
    let r = ATMOSPHERE_BOTTOM + max(altitude, 0.0) * 0.001;
    return atmoSunTransmittance(transmittanceLut, atmosphereSampler, r, sunDotUp);
}

// Mean of the sky above and around the horizon: a cheap stand-in for the sky
// irradiance on something suspended in the air.
fn atmosphereSkyAmbient(sunDir: vec3f) -> vec3f {
    var toSun = vec2f(sunDir.x, sunDir.z);
    let lengthToSun = length(toSun);
    toSun = select(vec2f(1.0, 0.0), toSun / lengthToSun, lengthToSun > 1e-4);
    let zenith = atmosphereSkyRadiance(vec3f(0.0, 1.0, 0.0), sunDir);
    let sunSide = atmosphereSkyRadiance(normalize(vec3f(toSun.x, 0.1, toSun.y)), sunDir);
    let awaySide = atmosphereSkyRadiance(normalize(vec3f(-toSun.x, 0.1, -toSun.y)), sunDir);
    return 0.5 * zenith + 0.25 * (sunSide + awaySide);
}
