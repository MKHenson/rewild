const PI: f32 = 3.141592653589793238462643383279502884197169;

// Sky-glow floor for fog with the sun below the horizon. Airglow, starlight and
// scattered moonlight keep real night fog dark but never black — and the horizon has
// to stay continuous with the night sky, which sits around 1 HDR here. Without this
// the fog band quantised to pure black and read as a wall across the horizon.
const FOG_NIGHT_AMBIENT = vec3f( 0.30, 0.38, 0.70 );

// Twilight window for the night sky, as sin(sun elevation). The first stars appear
// around -2 degrees and the sky is fully dark by -15, which brackets real civil to
// astronomical twilight.
const NIGHT_FADE_START: f32 = -0.035;
const NIGHT_FADE_END: f32 = -0.26;

const EARTH_RADIUS: f32 = 6300e3;
const CLOUD_START: f32 = 500.0;
const CLOUD_HEIGHT: f32 = 600.0;

// Sun disc: fixed angular radius, radiance above the atmosphere, and per-channel
// limb darkening coefficients (stronger toward blue).
const SUN_DISC_RADIUS: f32 = 0.02;
const SUN_DISC_RADIANCE: f32 = 2000.0;
const SUN_LIMB_DARKENING: vec3f = vec3f(0.45, 0.55, 0.65);
