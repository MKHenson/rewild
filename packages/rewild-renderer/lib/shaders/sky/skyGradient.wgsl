@group( 0 ) @binding( 0 )
var<uniform> object: ObjectStruct;

@group( 0 ) @binding( 1 )
var noiseSampler: sampler;

@group( 0 ) @binding( 2 )
var noiseTexture: texture_2d<f32>;

@group( 0 ) @binding( 5 )
var nightSkyCubemap: texture_cube<f32>;

@group( 0 ) @binding( 6 )
var moonTexture: texture_2d<f32>;

@group( 0 ) @binding( 7 )
var transmittanceLut: texture_2d<f32>;

@group( 0 ) @binding( 8 )
var skyViewLut: texture_2d<f32>;

@group( 0 ) @binding( 9 )
var atmosphereSampler: sampler;

var<private> varyings: VaryingsStruct;
var<private> output: OutputStruct;
var<private> sunDotUp: f32;

const STAR_ROTATION_OFFSET: f32 = -1.8; // radians

// Mean albedo of the ground the IBL capture bounces light off: dry grass and soil.
const GROUND_BOUNCE_ALBEDO: vec3f = vec3f(0.30, 0.25, 0.16);

fn sampleNightSkyLevel(direction: vec3f, lod: f32) -> vec3f {
    let rotationAngle = STAR_ROTATION_OFFSET + object.iTime * 0.00001;
    let cosAngle = cos(rotationAngle);
    let sinAngle = sin(rotationAngle);
    let rotationMatrix = mat3x3<f32>(
        vec3f(cosAngle, -sinAngle, 0.0),
        vec3f(sinAngle, cosAngle, 0.0),
        vec3f(0.0, 0.0, 1.0)
    );

    let rotatedDir = rotationMatrix * direction;
    // Explicit level rather than the hardware's derivative-based choice, which
    // is meaningless for a direction vector. object.starLod is what band-limits
    // the star field to the resolution of whoever is sampling it: 0 for the
    // screen, higher for the IBL capture
    return textureSampleLevel(nightSkyCubemap, noiseSampler, rotatedDir, lod).rgb;
}

fn sampleNightSky(direction: vec3f) -> vec3f {
    return sampleNightSkyLevel(direction, object.starLod);
}

// Mips above starLod the sky behind the moon is read at: blurred enough that
// the stars average away and only the sky's own glow is left.
const MOON_BACKDROP_LOD: f32 = 6.0;

// The night sky with the moon in front: the disc hides the stars, but the air
// between still glows, so the unlit side reads as dark sky rather than black.
fn nightSkyBehindMoon(direction: vec3f, coverage: f32) -> vec3f {
    let stars = sampleNightSky(direction);
    if (coverage <= 0.0) {
        return stars;
    }
    let backdrop = sampleNightSkyLevel(direction, object.starLod + MOON_BACKDROP_LOD);
    return mix(stars, backdrop, coverage);
}

// Where the disc sits in the moon image, in uv.
const MOON_IMAGE_CENTRE: vec2f = vec2f(0.495, 0.502);
const MOON_IMAGE_RADIUS: vec2f = vec2f(0.482, 0.489);
// Light the unlit side still catches from the earth.
const EARTHSHINE: f32 = 0.012;

// The moon along `dir`: rgb radiance, and coverage in a. Shaded as a sphere
// lit from the sun, so the phase follows from where the two stand.
fn moonDisc(dir: vec3f, sunDirection: vec3f) -> vec4f {
    let toMoon = object.moonDirection;
    if (object.moonNightRadiance <= 0.0 || dot(dir, toMoon) < cos(object.moonRadius)) {
        return vec4f(0.0);
    }

    var right = cross(toMoon, vec3f(0.0, 1.0, 0.0));
    let rightLength = length(right);
    right = select(vec3f(1.0, 0.0, 0.0), right / rightLength, rightLength > 1e-4);
    let up = cross(right, toMoon);

    let disc = vec2f(dot(dir, right), dot(dir, up)) / sin(object.moonRadius);
    let r = length(disc);
    if (r >= 1.0) {
        return vec4f(0.0);
    }

    let normal = right * disc.x + up * disc.y - toMoon * sqrt(1.0 - r * r);
    let lit = smoothstep(-0.03, 0.08, dot(normal, sunDirection));

    let uv = MOON_IMAGE_CENTRE + vec2f(disc.x, -disc.y) * MOON_IMAGE_RADIUS;
    let albedo = textureSampleLevel(moonTexture, noiseSampler, uv, object.moonLod).rgb;

    let night = 1.0 - smoothstep(NIGHT_FADE_END, NIGHT_FADE_START, sunDotUp);
    let radiance = mix(object.moonDayRadiance, object.moonNightRadiance, night);
    let coverage = 1.0 - smoothstep(0.97, 1.0, r);
    return vec4f(albedo * (lit + EARTHSHINE * night) * radiance * coverage, coverage);
}

// Glow falloff beyond the rim, in moon radii: a tight aureole and a wide halo.
const MOON_GLOW_CORE: f32 = 1.0;
const MOON_GLOW_HALO: f32 = 6.0;
const MOON_GLOW_HALO_SHARE: f32 = 0.35;
const MOON_GLOW_COLOR: vec3f = vec3f(0.78, 0.86, 1.0);

// Moonlight scattered by the air around the disc, faded out by day.
fn moonGlow(dir: vec3f) -> vec3f {
    if (object.moonGlow <= 0.0) {
        return vec3f(0.0);
    }
    let angle = acos(clamp(dot(dir, object.moonDirection), -1.0, 1.0));
    let t = max(angle - object.moonRadius, 0.0) / object.moonRadius;
    let falloff = mix(exp(-t / MOON_GLOW_CORE), exp(-t / MOON_GLOW_HALO), MOON_GLOW_HALO_SHARE);
    let night = 1.0 - smoothstep(NIGHT_FADE_END, NIGHT_FADE_START, sunDotUp);
    return MOON_GLOW_COLOR * object.moonGlow * falloff * night;
}

@fragment
fn fs( 
    @builtin(position) fragCoord: vec4<f32>,
	@location( 0 ) vRelPosition : vec3<f32>,
	@location( 1 ) vSunDirection : vec3<f32> ) -> OutputStruct {

    sunDotUp = dot(vSunDirection, vec3f(0.0, 1.0, 0.0));

	// vRelPosition is camera-relative, so the camera is at its origin.
	let direction: vec3f = normalize( vRelPosition );

	// Vertical component of view direction: 1.0 = looking straight up, -1.0 = straight down
    var viewVertical = dot( direction, vec3f(0.0, 1.0, 0.0) );

    // Camera altitude relative to cloud layer.
    // Camera-relative origin (camera at XZ = 0): keeps the spherical-earth
    // model translation-invariant so the sky doesn't break far from world
    // origin (see cloudsTemporal.wgsl for the full explanation).
    let org = vec3f(0.0, object.cameraPosition.y, 0.0);
    let earthCenter = vec3f(0.0, -EARTH_RADIUS, 0.0);
    let camHeight = length(org - earthCenter);
    const ATM_START_FS = EARTH_RADIUS + CLOUD_START;

    // NOTE: this pass is deliberately NOT depth-gated. Writing vec4f(0) on
    // terrain-occluded pixels used to punch black holes into the HDR blend
    // buffer, and the bloom pass (±15 texel Gaussian) averaged those zeros in,
    // producing a dark halo tracing every terrain silhouette. The gate saved
    // little — this is an analytic evaluation, not a raymarch — so the sky is
    // now evaluated full-screen and the composite pass discards it via its own
    // depth test. Only the expensive cloud raymarch stays depth-gated; the
    // bloom pass masks that one out by coverage weight instead.

    if (camHeight >= ATM_START_FS) {
        // Above the cloud layer. Fade out stars when looking down, and with the
        // cloud cover until the camera has climbed through the deck.
        let moon = moonDisc(direction, vSunDirection);
        let nightSky: vec3f = nightSkyBehindMoon(direction, moon.a);
        let downFade = smoothstep(-0.1, 0.1, viewVertical);
        let cloudinessFade = 1.0 - shadingCloudiness();
        let adjustedNightSky = nightSky * downFade * cloudinessFade;
        let atmosphereColor = drawSkyAndHorizonFog( direction, org, vSunDirection, adjustedNightSky, moon.rgb + moonGlow(direction) );
        output.color = vec4f( atmosphereColor, 1.0 );
        return output;
    }

    // Star visibility below horizon: only during twilight/night and near ground.
    // nightFactor: 1 = night/twilight, 0 = daytime
    // groundFactor: 1 = near ground, 0 = high altitude
    let nightFactor = 1.0 - smoothstep(NIGHT_FADE_END, NIGHT_FADE_START, sunDotUp);
    let groundFactor = 1.0 - smoothstep(0.0, 300.0, object.cameraPosition.y);
    let starVisibility = nightFactor * groundFactor;

    // Below-horizon color: evaluate the atmosphere at a horizon-clamped direction
    // so the color exactly matches what's at the horizon edge (no palette mismatch).
    // Stars fade with cloud coverage.
    let horizonDir = normalize(vec3f(direction.x, max(0.001, direction.y), direction.z));
    let horizonNightSky = sampleNightSky(horizonDir) * starVisibility * (1.0 - shadingCloudiness());
    var horizonFog = drawSkyAndHorizonFog(horizonDir, org, vSunDirection, horizonNightSky, vec3f(0.0));

    // Azimuth is undefined looking straight down — every azimuth converges on
    // that single direction — so painting the lower hemisphere with a
    // per-azimuth horizon colour compresses the whole 360-degree ring into a
    // singularity at the nadir. On screen this never mattered: you rarely look
    // straight down at fog, and terrain covers it when you do. The IBL capture
    // is what made it visible, because there the down face is a sixth of the
    // ambient and the pinch put a bright fan through the middle of it.
    //
    // Fade the azimuthal signal out over the last ~45 degrees, toward one
    // azimuth-independent colour. The stand-in direction is horizontal and
    // perpendicular to the sun, so its mu is exactly zero — a fair proxy for
    // the ring mean given how forward-peaked the fog phase function is, and
    // free of the degeneracy that interpolating the *direction* would hit on
    // the opposite azimuth. Colours are mixed rather than directions for the
    // same reason.
    let nadirFade = smoothstep(-0.7, -1.0, viewVertical);
    if (nadirFade > 0.0) {
        // cross() collapses with the sun overhead. Any horizontal direction is
        // correct there, since mu is zero for all of them.
        var sunPerp = vec3f(1.0, 0.0, 0.0);
        let perpAxis = cross(vSunDirection, vec3f(0.0, 1.0, 0.0));
        let perpLen = length(perpAxis);
        if (perpLen > 1e-3) {
            sunPerp = perpAxis / perpLen;
        }

        let nadirNightSky = sampleNightSky(sunPerp) * starVisibility * (1.0 - shadingCloudiness());
        let nadirFog = drawSkyAndHorizonFog(sunPerp, org, vSunDirection, nadirNightSky, vec3f(0.0));
        horizonFog = mix(horizonFog, nadirFog, nadirFade);
    }

    // The IBL capture sees ground below the horizon, lit by the key light and the
    // sky, so what it lights from below takes the warm bounce off sunlit terrain.
    // The far ground is lost in haze, so it fades back to the horizon near it.
    if (object.groundLight.w > 0.0) {
        let groundIrradiance = object.groundLight.rgb + PI * atmosphereSkyAmbient(vSunDirection);
        let ground = GROUND_BOUNCE_ALBEDO / PI * groundIrradiance;
        horizonFog = mix(ground, horizonFog, smoothstep(-0.3, -0.02, viewVertical));
    }

    // Below clouds — original hemisphere masking
	// Smooth transition: 0 = below horizon, 1 = above horizon
	let hemisphereMask: f32 = smoothstep( -0.3, -0.1, viewVertical );

    // Horizon transition band: blend between below-horizon color and atmosphere above
    if ( hemisphereMask < 1 && hemisphereMask > 0.0 ) {
        let moon = moonDisc(direction, vSunDirection);
        let nightSky: vec3f = nightSkyBehindMoon(direction, moon.a) * (1.0 - shadingCloudiness());
        let atmosphereColor = drawSkyAndHorizonFog( direction, org, vSunDirection, nightSky, moon.rgb + moonGlow(direction) );
        output.color = vec4f( mix( horizonFog, atmosphereColor, hemisphereMask), 1.0 );
        return output;
    }
    // Below horizon: fog with optional stars during twilight near ground
    else if ( hemisphereMask <= 0.0 ) {
        output.color = vec4f( horizonFog, 1.0 );
        return output;
    }
    // Above horizon: full atmosphere
    else {
        let moon = moonDisc(direction, vSunDirection);
        let nightSky: vec3f = nightSkyBehindMoon(direction, moon.a) * (1.0 - shadingCloudiness());
        let atmosphereColor = drawSkyAndHorizonFog( direction, org, vSunDirection, nightSky, moon.rgb + moonGlow(direction) );
        output.color = vec4f( atmosphereColor, 1.0 );
        return output;
    } 
}

// `moon` is added over the sky before the fog, so haze dims it near the horizon.
fn drawSkyAndHorizonFog(dir: vec3f, org: vec3f, vSunDirection: vec3f, nightSky: vec3f, moon: vec3f ) -> vec3f {
    var color = getAtmosphereColor(vSunDirection, dir, nightSky) + moon;
    color = getFogColor( dir, org, vSunDirection, color.rgb );
    return color;
}

