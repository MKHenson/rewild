#include "./atmosphere.wgsl"



/**
* The intersectSphere function calculates the intersection of a ray with a sphere. 
* It returns the distance from the ray's origin to the intersection point. 
* If there is no intersection, it returns -1.0.
*/
fn intersectSphere(origin: vec3f, dir: vec3f, spherePos: vec3f, sphereRad: f32)  -> f32 {
    // Calculate the vector from the ray origin to the sphere center
	let oc = origin - spherePos;

    // Calculate the coefficients of the quadratic equation
	let b = 2.0 * dot(dir, oc);
	let c = dot(oc, oc) - sphereRad*sphereRad;
	let disc = b * b - 4.0 * c;

	if (disc < 0.0) {
		return -1.0; 
    }

    // Calculate the square root of the discriminant
    var divider = 0.0;
    if ( b < 0.0 ) {
        divider = -sqrt(disc);
    }
    else { 
        divider = sqrt(disc);
    }

    // Calculate the two possible solutions of the quadratic equation
    var q = (-b + (divider)) / 2.0;
	var t0 = q;
	var t1 = c / q;

    // Ensure t0 is the smaller value
	if ( t0 > t1 ) {
		var temp = t0;
		t0 = t1;
		t1 = temp;
	}

    // If both solutions are negative, the sphere is behind the ray
	if ( t1 < 0.0 ) {
		return -1.0;
    }
    
    // If t0 is negative, the intersection point is in front of the ray origin
    if (t0 < 0.0) {
        return t1;
    }

    // Return the nearest intersection point
    return t0;
}

/**
 * Result of a sphere intersection that returns both hit distances.
 * tNear is the smaller root, tFar the larger. Both may be negative
 * (sphere behind the ray). hit is false when the ray misses entirely.
 */
struct SphereHit {
  tNear: f32,
  tFar: f32,
  hit: bool,
};

/**
 * Returns both intersection distances of a ray with a sphere.
 * Unlike intersectSphere(), this does not discard negative roots — the caller
 * can decide which root(s) to use based on camera altitude relative to the sphere.
 */
fn intersectSphereBoth(origin: vec3f, dir: vec3f, spherePos: vec3f, sphereRad: f32) -> SphereHit {
    let oc = origin - spherePos;
    // Half-b optimisation (a = 1 for normalised dir)
    let halfB = dot(dir, oc);
    let c = dot(oc, oc) - sphereRad * sphereRad;
    let quarterDisc = halfB * halfB - c;

    if (quarterDisc < 0.0) {
        return SphereHit(-1.0, -1.0, false);
    }

    let sqrtDisc = sqrt(quarterDisc);
    let tNear = -halfB - sqrtDisc;
    let tFar  = -halfB + sqrtDisc;

    return SphereHit(tNear, tFar, true);
}


// ─────────────────────────────────────────────────────────────────────────────
// Exponential height fog
//
// Fog is a dense layer up to a ceiling, falling off exponentially above it:
//   density(y) = baseDensity * exp(-max(y - ceiling, 0) / scaleHeight)
// so the fog layer is anchored to the world — pooling over low terrain — instead
// of following the camera. (A uniform-density layer's visual horizon always sits
// at eye level, which made the fog line climb mountains as the camera rose.)
// The transmittance integral along a ray has a closed form, evaluated below.
//
// A thin altitude-independent haze (HAZE_DENSITY) is kept on top of the layer
// for aerial perspective, so distant terrain and horizon clouds still fade
// even at foginess = 0.
// ─────────────────────────────────────────────────────────────────────────────

const FOG_BASE_HEIGHT: f32 = 50.0;   // lowest fog ceiling, and the scene haze's reference height
const HAZE_DENSITY: f32 = 0.00009;  // constant aerial-perspective haze

// Cloudiness bracket over which the fog darkens and greys. Below OVERCAST_START
// the sky still has clear patches and the fog only dims slightly; cover beyond
// OVERCAST_FULL adds no further occlusion — see getFogScatterColor().
const OVERCAST_START: f32 = 0.85;
const OVERCAST_FULL: f32 = 0.95;
const BROKEN_CLOUD_DIM: f32 = 0.8;   // fog brightness at OVERCAST_START

// The cloudiness the sky and fog are shaded by. Cloud cover shades the air under
// the deck, so it applies in full below it and is gone once the camera has
// climbed through: above, the sky is clear and the haze sunlit.
fn shadingCloudiness() -> f32 {
    let underDeck = 1.0 - smoothstep(CLOUD_START, CLOUD_START + CLOUD_HEIGHT, object.cameraPosition.y);
    return object.cloudiness * underDeck;
}

// A broad haze over the ground fog, for scene pixels only: it thickens with
// foginess and reaches far above the ground layer, so distant terrain fades
// from any camera height. Thinner with altitude, never gone.
const SCENE_HAZE_DENSITY: f32 = 0.0005;       // per metre at FOG_BASE_HEIGHT, foginess 1
const SCENE_HAZE_SCALE_HEIGHT: f32 = 1200.0;

// The ground fog is a dense layer with a ceiling, thinning quickly above it, so
// from a peak its top reads as a surface over the valleys. Both the ceiling
// and the falloff rise with foginess: low settings pool in the valleys, full
// fog climbs over the mountains.
// Mirrored on the CPU in SkyRenderer.postRender — change both together.
const FOG_LAYER_DEPTH_MAX: f32 = 700.0;   // ceiling above FOG_BASE_HEIGHT at foginess 1
const FOG_FALLOFF_MIN: f32 = 15.0;        // scale height above the ceiling
const FOG_FALLOFF_MAX: f32 = 60.0;

fn heightFogCeiling(foginess: f32) -> f32 {
    return FOG_BASE_HEIGHT + FOG_LAYER_DEPTH_MAX * foginess * foginess;
}

fn heightFogOpticalDepth(org: vec3f, dir: vec3f, dist: f32) -> f32 {
    return exponentialOpticalDepth(
        org, dir, dist,
        0.01 * object.foginess * object.foginess,
        mix(FOG_FALLOFF_MIN, FOG_FALLOFF_MAX, object.foginess),
        heightFogCeiling(object.foginess)
    );
}

// Optical depth along the ray through a layer whose density is `baseDensity`
// at and below `ceiling` and falls off as exp(-(y - ceiling) / scaleHeight)
// above it.
//
// The ray is split where it crosses the base height: constant density below,
// the exact exponential integral above. Letting the exponential carry on below
// the base instead makes the fog below it e^(depth / scaleHeight) times too
// dense, which for a thin layer is hundreds of times.
fn exponentialOpticalDepth(
    org: vec3f, dir: vec3f, dist: f32,
    baseDensity: f32, scaleHeight: f32, ceiling: f32
) -> f32 {
    if (baseDensity <= 0.0) {
        return 0.0;
    }
    let d = max(dist, 0.0);

    // Near-horizontal ray: the density is ~constant along the path.
    if (abs(dir.y) < 1e-5) {
        return baseDensity * exp(-max(org.y - ceiling, 0.0) / scaleHeight) * d;
    }

    let tCross = (ceiling - org.y) / dir.y;
    var below = 0.0;
    var tAboveStart = 0.0;
    var tAboveEnd = 0.0;
    if (org.y < ceiling) {
        if (dir.y > 0.0) {
            below = min(tCross, d);
            tAboveStart = below;
            tAboveEnd = d;
        } else {
            below = d;
        }
    } else {
        tAboveEnd = select(d, min(tCross, d), dir.y < 0.0);
        below = d - tAboveEnd;
    }

    // ∫ exp(-(y(t) - base) / H) dt = (H / dir.y) · [e(start) - e(end)], with
    // every exponent ≤ 0 above the base, so nothing can overflow.
    var above = 0.0;
    if (tAboveEnd > tAboveStart) {
        let yStart = org.y + dir.y * tAboveStart;
        let yEnd = org.y + dir.y * tAboveEnd;
        above = (scaleHeight / dir.y) * (
            exp(-max(yStart - ceiling, 0.0) / scaleHeight) -
            exp(-max(yEnd - ceiling, 0.0) / scaleHeight)
        );
    }
    return baseDensity * (below + above);
}

/** Fraction of background light surviving along the ray (0 = full fog, 1 = clear). */
fn fogTransmittance(org: vec3f, dir: vec3f, dist: f32) -> f32 {
    let d = max(dist, 0.0);
    let opticalDepth = HAZE_DENSITY * d + heightFogOpticalDepth(org, dir, d);
    return exp(-min(opticalDepth, 50.0));
}

/** fogTransmittance plus the scene haze: what reaches the eye from a scene pixel. */
fn sceneFogTransmittance(org: vec3f, dir: vec3f, dist: f32) -> f32 {
    let d = max(dist, 0.0);
    let opticalDepth = HAZE_DENSITY * d
        + heightFogOpticalDepth(org, dir, d)
        + exponentialOpticalDepth(org, dir, d, SCENE_HAZE_DENSITY * object.foginess, SCENE_HAZE_SCALE_HEIGHT, FOG_BASE_HEIGHT);
    return exp(-min(opticalDepth, 50.0));
}

/** How much brighter the fully-cold, fully-desaturated colour reads. 1.0 = plain
 *  grey; above that it lifts toward a pale white-out. */
const COLD_LIFT: f32 = 1.12;

/**
 * Applies the climate colour cast. temperature 0.5 is neutral.
 *
 *   hot  (→1) — multiplicative warm cast: red up, blue down.
 *   cold (→0) — desaturates toward white rather than tinting blue.
 *
 * The two ends work differently on purpose. A per-channel multiply can only ever
 * remove colour, so expressing "cold" as (1 - k·cool) on R/G and (1 + k·cool) on
 * B just drives the result toward saturated blue as k grows — at k=1 red and
 * green hit zero. Desaturating toward the colour's own luminance (and lifting it
 * slightly) is what actually reads as a cold white-out.
 *
 * `neutralize` (0–1) fades the whole effect out — used under heavy overcast,
 * where the sky should be colourless regardless of season.
 *
 * Mirrored on the CPU in SkyRenderer.update() for the directional light —
 * change both together.
 */
fn applyClimateTint(color: vec3f, temperature: f32, neutralize: f32) -> vec3f {
    let warm = max(temperature - 0.5, 0.0) * 2.0;
    let cool = max(0.5 - temperature, 0.0) * 2.0;

    let warmTint = vec3f(1.0 + 0.35 * warm, 1.0 + 0.085 * warm, 1.0 - 0.07 * warm);
    var result = color * mix(warmTint, vec3f(1.0), neutralize);

    let luma = dot(result, vec3f(0.2126, 0.7152, 0.0722));
    return mix(result, vec3f(luma * COLD_LIFT), cool * (1.0 - neutralize));
}

// Weather fog is Mie-dominated droplets lit by the sky around them and,
// strongly forward, by the sun: FOG_SUN_SCATTER is that sunlight, in HDR units,
// before the atmosphere's transmittance.
const FOG_SKY_ALBEDO: f32 = 0.9;
const FOG_SUN_SCATTER: f32 = 52.0;
// Storm cast on overcast fog, at unit luminance.
const FOG_STORM_TINT: vec3f = vec3f(0.99, 1.03, 0.81);

/**
 * Fully fog-saturated colour for a view/sun direction: what an infinitely deep
 * fog looks like. Callers blend toward the background with fogTransmittance().
 *
 * Clear air settles to the horizon sky at this azimuth, which the sky-view LUT
 * already carries the haze for; weather fog, mixed in by foginess, to droplets
 * lit by the sky and the sun.
 */
fn getFogScatterColor(dir: vec3f, vSunDirection: vec3f) -> vec3f {
    let foginess = object.foginess;
    let cloudiness = shadingCloudiness();

    // Broken cloud (below OVERCAST_START) only dims gently to BROKEN_CLOUD_DIM;
    // the heavy drop to 0.05 happens across OVERCAST_START → OVERCAST_FULL.
    let brokenCloudDim = mix(1.0, BROKEN_CLOUD_DIM, saturate(cloudiness / OVERCAST_START));
    let overcastDim = mix(1.0, 0.05 / BROKEN_CLOUD_DIM, smoothstep(OVERCAST_START, OVERCAST_FULL, cloudiness));
    let cloudOcclusion = brokenCloudDim * overcastDim;

    // Looking down, the haze in front of the ground is the horizon's.
    let level = vec3f(dir.x, max(dir.y, 0.0), dir.z);
    let horizonDir = select(vec3f(1.0, 0.0, 0.0), normalize(level), length(level) > 1e-4);
    let clearAir = atmosphereSkyRadiance(horizonDir, vSunDirection);

    let g = mix(0.76, 0.68, foginess * cloudiness);
    let sunLight = atmosphereSunTransmittance(object.cameraPosition.y, sunDotUp);
    let droplets = FOG_SKY_ALBEDO * atmosphereSkyAmbient(vSunDirection)
        + FOG_SUN_SCATTER * HenyeyGreenstein(dot(vSunDirection, dir), g) * sunLight;
    var fogColor = mix(clearAir, droplets, foginess);

    // Overcast greys the fog at its own brightness; mid-storm it takes a khaki
    // cast, which a maxed-out sky loses again.
    let overcastFactor = smoothstep(OVERCAST_START, OVERCAST_FULL, cloudiness);
    let stormFactor = saturate((cloudiness - OVERCAST_START) / (1.0 - OVERCAST_START));
    let neutralSwing = smoothstep(0.9, 1.0, cloudiness);
    let overcastColor = atmoLuminance(fogColor) * mix(vec3f(1.0), FOG_STORM_TINT, stormFactor * (1.0 - neutralSwing));
    fogColor = mix(fogColor, overcastColor, overcastFactor) * cloudOcclusion;

    // Airglow and starlight: night fog stays continuous with the night sky.
    let nightFactor = 1.0 - smoothstep(-0.1, 0.1, sunDotUp);
    return applyClimateTint(fogColor + FOG_NIGHT_AMBIENT * nightFactor, object.temperature, neutralSwing);
}

fn getFogColor(dir: vec3f, org: vec3f, vSunDirection: vec3f, originalColor: vec3f ) -> vec3f {
    let fogDistance = intersectSphere(org, dir, vec3f(0.0, -EARTH_RADIUS, 0.0), EARTH_RADIUS + CLOUD_START);
    let fogDistanceToEarth = intersectSphere(org, dir, vec3f(0.0, -EARTH_RADIUS, 0.0), EARTH_RADIUS);

    let scatterColor = getFogScatterColor(dir, vSunDirection);

    // Camera above clouds looking down at earth: render as solid fog layer.
    // Fires when fogDistance = -1 (no cloud-sphere exit ahead) and fogDistanceToEarth > 0.
    if ( fogDistanceToEarth - fogDistance > 0 ) {
        return scatterColor;
    }
    return mix( scatterColor, originalColor.xyz, fogTransmittance(org, dir, fogDistance) );
}

// Overcast sky brightness relative to the clear zenith.
const OVERCAST_SKY_GAIN: f32 = 1.6;

/**
 * The sky along `dir`: the physical clear sky, greyed and dimmed by overcast,
 * with `nightColor` (stars, night glow) showing through once it has darkened.
 */
fn getAtmosphereColor(sunDir: vec3f, dir: vec3f, nightColor: vec3f) -> vec3f {
    var sky = atmosphereSkyRadiance(dir, sunDir);

    // greyFactor flattens the sky once few gaps are left in the cumulus;
    // darkFactor dims only a near-total overcast. Both daytime only, and both
    // follow shadingCloudiness so the sky above the deck stays clear.
    let cloudiness = shadingCloudiness();
    let overcastDay = smoothstep(-0.05, 0.15, sunDotUp);
    let greyFactor = smoothstep(OVERCAST_START - 0.05, OVERCAST_FULL, cloudiness) * overcastDay;
    let darkFactor = smoothstep(0.9, 1.0, cloudiness) * overcastDay;
    if (greyFactor > 0.0) {
        let zenith = atmosphereSkyRadiance(vec3f(0.0, 1.0, 0.0), sunDir);
        sky = mix(sky, vec3f(atmoLuminance(zenith) * OVERCAST_SKY_GAIN), greyFactor);
    }
    sky *= mix(1.0, 0.3, darkFactor);

    // Stars come out through twilight, and from near space in daylight.
    let night = 1.0 - smoothstep(NIGHT_FADE_END, NIGHT_FADE_START, sunDotUp);
    let space = smoothstep(1100.0, 12000.0, object.cameraPosition.y);
    return sky + nightColor * max(night, space);
}

/**
 * The HenyeyGreenstein function calculates the Henyey-Greenstein phase function.
 * This function is used to model the scattering of light in a medium, such as the atmosphere.
 * It describes the angular distribution of scattered light.
 *
 * @param mu - The cosine of the scattering angle.
 * @param inG - The asymmetry parameter, which determines the directionality of the scattering.
 *              A value of 0 represents isotropic scattering, positive values represent forward scattering,
 *              and negative values represent backward scattering.
 * @return The phase function value, which describes the probability of light being scattered in a particular direction.
 */
fn HenyeyGreenstein( mu: f32, inG: f32)  -> f32 {
	return ( 1. - inG * inG ) / ( pow( 1. + inG * inG - 2.0 * inG * mu, 1.5 ) * 4.0 * PI );
}