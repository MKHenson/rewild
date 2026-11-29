# Sky Rendering System

## Overview

Atmospheric rendering system for the Rewild engine supporting realistic sky/clouds at 120 FPS on RTX 3080+. The system combines volumetric cloud raymarching with cached night sky, cloud shadows, and god rays effects.

## Core Architecture

**Main Components:**

- **SkyRenderer** — Orchestrator managing all passes
- **AtmosphereLuts** — Physical atmosphere lookup tables the sky, fog and clouds sample
- **CloudsRenderer** — Volumetric raymarched clouds
- **AtmosphereRenderer** — Sky gradient + night sky sampling
- **SkyCubeCapture** — Atmosphere rendered to a cubemap for image-based lighting
- **SkyIblPrefilter** — Irradiance cube, roughness-mipped specular cube and BRDF map
- **Post-processing** — Bloom → final composition
- **Performance monitor** — GPU timestamp profiling (dev tool)

## Atmosphere

The clear sky is physically based, after Hillaire's _A Scalable and Production Ready
Sky and Atmosphere Rendering Technique_ (2020). `Atmosphere` holds the medium:
Rayleigh scattering, aerosol (Mie) set by optical depth and Ångström exponent,
an ozone layer and ground albedo. `AtmosphereLuts` turns it into three tables:

- **Transmittance** (256×64): sunlight surviving from any height and angle to the
  top of the atmosphere. Rebuilt when the medium changes.
- **Multiple scattering** (32×32): light scattered more than once, per height and
  sun angle (Hillaire's infinite-series approximation). Rebuilt with the above.
- **Sky-view** (192×108): single plus multiple scattering along every view
  direction from the camera's height, by azimuth from the sun and zenith angle
  packed toward the horizon. Rebuilt every frame.

Everything lit by the sun reads the same transmittance, so their colours agree:
the sun disc, the cumulus and cirrus sunlight (at their own altitudes, so a deck
stays lit after the ground is in shadow), the fog's forward glow, and the key light,
which `Atmosphere.sunLight` integrates on the CPU along the same path. Sky ambient
on clouds and fog comes from sky-view samples. Twilight colour — blue zenith,
orange-to-pink horizon, the pink band and the Earth's shadow opposite the sun, the
violet from ozone — falls out of the model rather than a palette.

Clear air settles distant terrain to the horizon sky at its azimuth; weather fog,
mixed in by foginess, is lit by the sky and the sun. Overcast and night are layered
on top: overcast greys and dims the sky and fog, and the star cubemap fades in over
the twilight window because the physical sky goes black.

Fog consumers sample the LUTs through `atmosphere.wgsl`, which `fog.wgsl` includes.
Each host declares `transmittanceLut`, `skyViewLut` and `atmosphereSampler`; material
passes get them from `EnvironmentUniforms` bindings 17–19. The medium is tuned at
runtime with `setAtmosphere` ([Debugger & Console Commands](./debug-commands.md#air)).

Haze follows the time of day around `aerosolDepth`: thinnest at sunrise, after the cool,
still night has let it settle, and thickest at sunset, after a day of warm air has carried
dust aloft (`aerosolDiurnal`, ±50% by default). Sunrises read paler and crisper, sunsets
redder with a wider glow. It moves in 2% steps, so the transmittance and multiple-scattering
LUTs rebuild every few seconds of a running cycle rather than every frame.

## Key Technical Decisions

**Night Sky**: Baked to 1024×1024×6 rgba16float cubemap at init

**Cloud Shadows**: Cascaded shadow map approach — density map over a fixed 5000 m ground extent, orthographic projection from sun. Edge and update period both come from the quality tier: 1024² every 2 frames on `ultra` down to 256² every 6 on `low`. Measurement puts this pass at roughly four fifths of the sky's GPU time on `ultra`, so it is the first thing to turn down.

**Altitude Handling**: Three cases (below/inside/above clouds) share one draw distance. Each ray runs to where it leaves the deck or meets the earth. From inside or above, the first 2 km are marched in uniform steps (30% of the usual count when inside) and the rest in `cloudSamples / 2` geometrically growing ones. Distant cloud is faded by aerial perspective at its absorption-weighted depth, the same from every height.

**Cloud March Sampling**: Light rays take quadratically spaced steps over 600 m; all but the first two samples use the shape-only density (`cloudDensityShape`, no detail volume), as does the cloud shadow map. The ray start is dithered with white noise reseeded on every march, so the temporal accumulation averages out the banding.

**Cloud Noise**: Cumulus erosion samples two tiling RGBA8 volumes generated on the GPU with full mip chains (`CloudNoiseVolumes`): a Perlin-Worley shape volume over 800 m (128³ on ultra/high, 64³ on medium/low, to fit integrated-GPU caches) and a 64³ Worley detail volume over 80 m. Each lookup reads the mip matching its footprint (distance × the angle one cloud texel subtends; texel size in the shadow map). Detail erodes cell centres near the base (wisps) and between cells higher up (billows). Both are remapped to the mean and deviation of three-octave value noise, which the erosion thresholds are tuned against.

**God Rays**: Quarter-res radial blur toward sun with cloud transmittance masking — disabled at night

**Sky IBL capture**: 128×128×6 rgba16float cubemap, rendered with the atmosphere pass's own
pipeline pointed at each face by a substituted ray matrix — no shader variant, so the captured
sky cannot drift from the drawn one. Clouds are excluded (raymarching six more views is the one
sky cost that could not be absorbed); cloudiness still greys and dims the capture because the
gradient and fog shaders take it as an input directly. Updates are amortised one face per frame,
restarting whenever the sun, weather or camera altitude moves and idling at zero when they do
not; a discontinuity (slider drag, console setter) redraws all six at once so the faces never
straddle two different skies. Carries a full mip chain, which the prefilter builds and reads.
Below the horizon the capture draws ground rather than haze: `GROUND_BOUNCE_ALBEDO` lit by
the key light and the sky, fading into the horizon haze. That is the warm bounce that keeps
shade under a canopy from reading as pure skylight blue. The screen pass leaves it out,
since terrain covers it there.
See [Materials & Shading (Lichen)](./milestones/lichen.md#ambient-from-the-sky).

**Sky IBL prefilter**: turns that capture into the three things a PBR shader can use — a 16×16×6
irradiance cube (cosine-convolved, stored as irradiance/π so it multiplies albedo directly), a
128×128×6 prefiltered specular cube whose mip _m_ holds roughness _m_/7, and a 128×128 `rg16float`
split-sum BRDF map. Specular mip 0 is a straight copy of the capture: roughness 0 is a mirror, and
the GGX estimator degenerates there. Each sample picks a source mip from its pdf, which is what
stops a 64-sample estimate over a sky containing point-like stars from producing fireflies.

Consumed by `shader-lib/ibl.wgsl`, which the standard material calls in place of the flat
`ambientColor` constant it used to add (#201), and which terrain calls too since it adopted the
same PBR include (#202). Diffuse is `irradiance × diffuseColor`; specular is
`prefiltered × (F0 × lut.r + lut.g)`; both are scaled by the occlusion map, since glTF scopes that
to indirect light and this is now the only indirect term. The cubes are world-space and the
material passes shade in view space, so directions are rotated out through the camera's world
matrix, supplied per frame in the IBL params block.

Amortised a **level per frame** — nine steps, so a full pass trails the sky by ~150ms at 60fps.
A pass always runs to completion before the next starts: restarting whenever the capture touched a
face would mean a drifting sun restarts it every frame and it never reaches the end. A
discontinuity is the exception and runs every step in one frame. The BRDF map depends on nothing
but the BRDF, so it is generated once at init and never re-run.

**Moon**: follows the sun's path, trailing it by the phase (0 new, 0.5 full), on a path tilted
5° so a new moon passes beside the sun. The disc is drawn in the atmosphere pass from
`assets/shared/nature/atmosphere/moon.webp`, shaded as a sphere lit from the real sun direction,
so the phase falls out of where the two stand. It hides the stars behind it, is dimmed by fog and
covered by clouds, and is left out of the IBL capture. The sky's `keyLight` is the sun by day and
the moon by night: it changes body once sunlight has faded to nothing, so cascade and cloud shadows,
water glints and every material follow the moon with no shader of their own. Moonlight scales with
the square of the lit fraction. The phase is set per world (`moonPhase`, or `randomMoonPhase` to
roll one per load) and, while the day/night cycle runs, moves on through a full month every
`daysPerCycle` days (8); see [Debugger & Console Commands](./debug-commands.md#moon) to tune it.

**Performance Monitoring**: GPU timestamp queries exposed via console API — zero overhead when off

## Performance Budget

**Target**: < 8.3ms/frame @ 1920×1080 for 120 FPS
**Future target** 1-2ms clouds, 3-4ms total sky

## Tuning & Debugging

The sky's console tools — GPU timing capture, the IBL cube viewer, and the switches
that freeze or remove sky ambient — are documented with every other debug command in
[Debugger & Console Commands](./debug-commands.md#sky-ibl), along with what a correct
capture, irradiance row and BRDF map look like.
