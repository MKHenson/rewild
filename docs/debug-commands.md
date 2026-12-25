# Debugger & Console Commands

Every debug tool in the engine except the [perf panel](#perf-panel) is a function
on `window`, callable from the browser DevTools console while the app is running. They're registered in `src/core/debug/`
by `registerDebugCommands()`, which runs wherever a renderer and project are
available — so they repoint at the current scene on every load rather than going
stale.

**Most commands print their own usage when called with no arguments.** If you only
remember half a name, that's the fastest way back in.

This page is the single index of them. The docs for each system describe what it
does; this describes how to look inside it.

---

## Materials & shading

Registered in `PbrHarnessCommands.ts`. Shading has too many places to hide a
mistake — a mis-declared colour space, a flipped normal-map green channel and a
roughness map that never loaded all present as "it looks a bit off". These turn
that into something measurable.

```js
setMaterialChannel('roughness'); // basecolor|metallic|roughness|normal|ao|emissive|direct|indirect
setMaterialChannel('off'); // back to normal shading

showPbrReferenceGrid(); // 7 roughness steps x 3 metallic rows of spheres, 14m ahead
hidePbrReferenceGrid();
```

`setMaterialChannel` covers the standard material, its instanced variant **and
terrain**, so the same channel can be compared across all three. Two of the
channels are outputs rather than inputs: `direct` and `indirect` split the shaded
result by light source, which is the fastest way to tell a sun problem from a sky
one. Input channels are 0–1 quantities pre-divided by exposure so the frame
tonemap passes them through rather than crushing them; the output channels are
left on the scene's own scale so they can be compared against the final image.

**Reading the reference grid.** The highlight should tighten and brighten toward
roughness 0 **without the sphere gaining total energy**; the metal row should take
its colour from what it reflects rather than its albedo; and no sphere should go
black at its rim — that rim is IBL.

The metal row is the sensitive one, because a metal has no diffuse lobe to hide an
energy error behind. It found the first real defect: rough metals were going dark
because the split-sum BRDF only counts a single bounce off a microfacet, and at
high roughness most light bounces several times before leaving. `evaluateIbl` now
adds Fdez-Agüera's multiple-scattering compensation, which returns that energy. If
the right-hand end of the metal row ever goes dark again, that term is the first
thing to check.

See [Materials & Shading (Lichen)](./milestones/lichen.md).

---

## Exposure, bloom & render quality

Registered in `RenderQualityCommands.ts`.

```js
setExposure(0.02); // linear multiplier, not EV stops — see Camera.exposure
setToneMap('aces' | 'aces-srgb' | 'agx' | 'agx-punchy' | 'neutral'); // whole-frame tone curve
setBloom(amount, threshold, maxSource); // uniforms: effective next frame, no rebuild
setRenderQuality('low' | 'medium' | 'high' | 'ultra'); // app-wide tier
```

Exposure is a plain multiplier rather than an aperture/shutter/ISO triple — the
atmosphere's radiance scale is already hand-tuned in absolute terms, and this is
the number it was tuned against. `setRenderQuality` rebuilds the pipelines that
scale with quality, so unlike the bloom knobs it isn't instant.

The swapchain is a non-sRGB format, so the tone curve's output is what the display
shows. `aces` writes ACES output without sRGB encoding; `aces-srgb` encodes it, `agx`
is display-encoded by construction (`agx-punchy` adds Blender's Punchy look), and `neutral` (Khronos PBR Neutral) is encoded.
AgX and Neutral keep the hue of bright saturated light such as a low sun, where
per-channel ACES drifts toward yellow and white. Each maps mid-grey differently, so
retune `setExposure` after switching. Portal bakes invert ACES and read slightly off
under the other curves.

The tier persists to `localStorage` under `rewild.render.quality` and is restored
on the next load. Default is `high`; `ultra` renders the clouds at full canvas
resolution rather than 0.7x, which is roughly twice the cloud pixels.

### Per-subsystem overrides

Individual subsystems can sit on their own tier — `clouds` (which covers the
bilateral that cleans them up), `cloudShadows`, `godRays`, `bloom`, `terrain`,
`water`, `ao`, `heatShimmer` and `drawDistance`. They are read through `renderer.quality.aspect('clouds')` rather than
`.level`, and stored separately under `rewild.render.quality.overrides`.

`terrain` is the one that moves the frame most on an open view, because terrain
fills the screen and draws through the main scene pass. Its cost is texture
reads, not maths: each active splat layer samples albedo, normal and ARM, and
marches its height near the camera.

Its tier controls, in rough order of what they are worth:

- **Materials per fragment**: a fragment blends only its strongest materials,
  3 on `ultra` and `high`, 2 on `medium` and `low`. Over half the ground carries
  three or four. The splat stores each texel's four strongest material ids and
  weights, and the shader keeps the top few. The weakest kept material fades to
  nothing as a dropped one overtakes it, so the cap draws no seam.

- **The parallax march**: step and refinement counts, and the distance the
  march fades out over (20 m on `ultra`, 10 m on `medium`). The displaced patch
  carries the coarse relief as geometry, and the march adds only the finer
  detail, such as single leaves. Steps are capped at the pixels the ray crosses
  on screen. `low` has neither the march nor the patch.
- **The second no-tile tap** (`low` only). Two offset crops mixed together hide
  the repeat of a 1K texture across a 240m chunk. Only the seam band between
  offset regions reads both, about 20% of the ground (`NO_TILE_BAND` in
  `terrain.wgsl`). The rest reads one. `low` takes the repeat instead.

Per-layer detail normals are not on that list. They are gated on the fade
distance at runtime, so pulling the fade in already takes them off the distant
part of the screen, where the macro normal stands in for them. No tier drops
them outright: the macro normal is a 240m-scale map, and standing it in at
arm's length lights near ground with far-range relief.

See `TerrainQuality.ts`.

`cloudShadows` is the one worth reaching for first on a GPU-bound frame. It sets
the shadow map edge and how many frames apart the rebuilds are, 1024² every 2
frames on `ultra` down to 256² every 6 on `low`, and that pass measures as most
of the sky's GPU cost. Pinning it low while the rest of the sky stays high costs
very little on screen, because the map covers a fixed 5000 m of ground and cloud
shadows are soft at any resolution.

`drawDistance` scales the scatter distances in `templates/scatter-layers.json`.
The table holds the `ultra` distances. `high` draws at 0.85 of them, `medium` at
0.7 and `low` at 0.5. The LOD handovers, the impostor handover and the cull
distance all scale together, so coarser tiers take over nearer the viewer. A
layer that hands over to far sprites keeps its cull distance, because the far
sprites start where the chunks stop. Pin it to `ultra` to keep the full view on
a low overall tier. See `ScatterQuality.ts`.

Scatter shadows do not depend on a tier. The finest mesh of a layer casts no
shadow, and its next mesh casts in its place from the viewer out. A layer with
one mesh casts from that mesh. The impostor casts only where it is drawn: its
card faces the sun, so over a tree still drawn as a mesh it would cut across the
crown and shadow half of it. See `shadowTierBand` in `ScatterLayers.ts`.

`setRenderQuality` — like the Render Quality dropdown in the settings menu —
clears them all, since the app-wide tier is the coarse control. To set one
without going through the UI:

```js
setQualityAspect('clouds', 'low');
```

Players reach the same settings from Options on the main menu and Settings in the
in-game menu, which write through `QualitySettings.apply()` so a whole form's
worth of changes costs one rebuild.

---

## Sky IBL

Registered in `SkyDebugCommands.ts`.

```js
showIblCubes(); // Rows bottom-up: capture, irradiance, specular; BRDF map top-right
hideIblCubes();
setIblSpecularMip(3); // Which roughness level the specular row shows (0-7)
setIblCubeExposureBias(8); // Open up a night capture; 1 matches the frame
skyCaptureStats(); // Capture + prefilter schedule state
setSkyCaptureEnabled(false); // Stop capturing entirely

setIblEnabled(false); // Remove sky ambient from shading — isolates direct-light bugs
setIblIntensity(2); // Scale it instead of removing it; 1 is physical
setIblPrefilterEnabled(false); // Freeze the cubes; they keep lighting the scene
```

`setIblEnabled` and `setIblPrefilterEnabled` are different knobs. The first zeroes
the ambient every lit surface receives, which is what separates a direct-lighting
bug from an ambient one. The second stops the cubes being **updated** and leaves
whatever they last held still lighting the scene — useful for checking whether
something is moving because the sky moved.

**Reading the viewer.** The irradiance row should be a smooth gradient with no
visible structure at all, and the specular row **at mip 0 should be identical to
the capture row** — it is a straight copy — then blur monotonically as
`setIblSpecularMip` is stepped up. That identity is the sharpest check available on
the whole chain.

The BRDF map reads red over most of its area with green concentrated in the
top-left. It is vertically flipped against the familiar GL-oriented picture of this
map, because `fragCoord.y` counts down and so roughness 0 is the top row. That is
self-consistent — sampling `vec2f(nDotV, 0)` lands on the row written at roughness
0 — but worth knowing before comparing against a reference image. The BRDF tile
bypasses exposure and tonemapping: it holds dimensionless 0–1 factors, not
radiance.

The cube viewer applies `Camera.exposure` and the same ACES curve as
`frame-compositing/tonemap.wgsl`, with no gamma encode — the swapchain is plain
`bgra8unorm` and the frame tonemap does not encode either. A tile should therefore
read like the sky above it; if it does not, the capture is wrong rather than the
viewer.

See [Sky Rendering](./sky-rendering.md).

---

## Day, night & weather

Registered in `AtmosphereDebugCommands.ts`. They act while the Sky's **Dynamic
Day & Weather** switch is on.

```js
weather(); // State, output vs weather knobs, drivers, wind bearing, forecast
setWeather('Storm'); // Jump to a state; setWeather('Storm', true) skips the ease
setDayCycle({ cycleSeconds: 120 }); // Also dayShare, twilightHold, paused, timeScale, weatherPausesWithCycle
setTimeOfDay(90); // Sun elevation: 0 sunrise, 90 noon, 180 sunset, 270 midnight
setWeatherClimate('tropical'); // arid | temperate | tropical | coastal | tundra
setWeatherVariation(2); // Scale on the wander and bursts inside a state; 0 off
setWeatherSeed(12345); // Restart from the Sky's knobs with this seed, to replay a run
```

A short `cycleSeconds` is the fastest way to watch a sequence: weather durations
are fractions of a cycle, so everything speeds up together. The in-state
variation runs in seconds and does not.

See [Weather System](./weather.md#atmosphere-system).

### Air

Registered in `AtmosphereDebugCommands.ts`. Works with the cycle on or off.

```js
setAtmosphere(); // Print the current medium
setAtmosphere({ aerosolDepth: 0.2 }); // Hazier: redder low sun, wider glow, paler sky
setAtmosphere({ aerosolG: 0.9, ozone: 1.5 }); // Tighter sun glow, bluer twilight
```

Keys: `aerosolDepth` (haze averaged over the day, 0.02 clear to 0.3+ hazy),
`aerosolDiurnal` (how far it thins at sunrise and thickens at sunset, 0..1), `aerosolAngstrom`,
`aerosolAlbedo`, `aerosolG`, `aerosolScaleHeight` (km), `rayleigh` and `ozone`
(scales on the defaults) and `groundAlbedo`. Each change rebuilds the
transmittance and multiple-scattering LUTs on the next frame. See
[Sky Rendering](./sky-rendering.md#atmosphere).

### Moon

Registered in `SkyDebugCommands.ts`. Works with the cycle on or off.

```js
setMoon({ phase: 0.25 }); // 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter
setMoon({ baseIntensity: 8 }); // Light of a full moon; scaled by phase, moon height and night
setMoon({ size: 2, nightRadiance: 40, dayRadiance: 3 }); // Disc radius in degrees, disc brightness
setMoon({ daysPerCycle: 2 }); // Day/night cycles from one new moon to the next (8)
```

While the cycle runs the phase moves on with the sun; `setTimeOfDay` jumps leave it
where it is.

The moon trails the sun along its path by the phase, so `setTimeOfDay(200)`
with `phase: 0.5` puts a full moon just over the horizon.

### Heat shimmer

Registered in `SkyDebugCommands.ts`.

```js
setHeatShimmer(0.5); // Scale on the haze; 1 the default, 0 off
setHeatShimmer(1, 1); // Hold the temperature at 1, as on an arid noon, whatever the weather
setHeatShimmer(); // Back to the default, following the weather
```

See [Weather System](./weather.md#heat-shimmer).

---

## Shadows

Registered in `ShadowDebugCommands.ts`.

```js
startShadowDebug(); // Cascade tint: red=0 green=1 blue=2, plus the atlas viewer bottom-left
stopShadowDebug();

setSpotShadowEnabled(false); // The flashlight lights everything it reaches, unshadowed
toggleCloudShadowDebug(); // Report the cloud shadow map's resolution and update rate
```

`setSpotShadowEnabled` exists because a spot's shadow factor is multiplied into the
shaded output — and into the `direct` material debug channel too — so a beam the
shadow map is wrongly rejecting and a beam that never reached the surface look
identical. Turning shadows off leaves the light and takes the map away, which tells
the two apart in one A/B.

See [Lighting (Foxfire)](./milestones/foxfire-lighting.md).

---

## Ambient occlusion

Registered in `AoDebugCommands.ts`.

```js
setAoEnabled(false); // A/B the frame without SSAO
showAoBuffer('raw'); // raw | blurred | off — the half-res AO target, full screen
tuneAo(1.25, 1, 0.3); // exponent on visibility, tier radius multiplier, share on sunlight
setShadowFloors(0.05, 0.15); // ground, foliage: the floors in force right now
```

`showAoBuffer` draws over the finished frame: white is open sky. `raw` shows the
4×4 rotation pattern, which `blurred` should remove completely; if `blurred` still
crawls when the camera moves, the blur and the pattern have gone out of step.

`directStrength`, the third `tuneAo` argument, is how much of the AO also darkens
direct light: 0 is ambient only, so contact darkening vanishes in full sun. Sunlit
ground turns dirty and haloed if it is pushed too high.

`setShadowFloors` sets whichever pair is in force — the AO pair while AO is
applied, the base pair otherwise — so toggle `setAoEnabled` to tune the other. AO
is never applied on the `low` tier or while a material debug channel is showing.

The perf panel shows the three passes as `ao`, `ao blur` and `ao resolve` under
`gpu · scene`.

See [Materials & Shading (Lichen)](./milestones/lichen.md#screen-space-ambient-occlusion).

---

## Terrain

Registered in `ChunkSnapshotDevCommands.ts` and `TerrainDebugCommands.ts`.

```js
writeChunkSnapshotFixture(cx, cy); // Save an unmistakable plateau and re-mesh in place
clearChunkSnapshots(); // Remove every saved edit for this level and reload
setTerrainFarOnlyHeight(1500, 1200); // Camera heights over the ground where chunks have faded out, and where they are fully in
```

Chunks fade into the horizon ring as the camera climbs between the two heights.
A little above the first, no chunks stream or draw, and the ring covers all the
ground, the ground under the camera included. On the way down chunks stream in
from the first height and fade in with the descent. Chunks that appear for any
other reason, such as finishing late, fade in over 0.6 s.

Terrain has no timing command of its own. It is not a separate render pass —
its LOD meshes draw through the main scene pass alongside all opaque geometry —
so its cost shows up in the `scene` row of the [perf panel](#perf-panel). Point
the camera at terrain and that row is dominated by terrain's fragment cost.

`writeChunkSnapshotFixture` exercises the save/load round-trip without the sculpt
UI: it takes the chunk's current heights, presses a smooth plateau into the middle,
persists it through the normal asset path and re-meshes just that chunk — no
reload, neighbours untouched. **`clearChunkSnapshots` deletes real edits** for the
current level, so it is not a command to try casually on a world you care about.

See [Terrain (Strata)](./milestones/strata.md).

---

## Scatter

Registered in `ScatterDebugCommands.ts`.

```js
showScatterStats(); // Table of every scatter draw: chunk, layer, LOD tier, instance count, whether it drew
showScatterChunks(); // Which resident chunks have generated scatter, and against which heights version
setScatterLayerEnabled('oak_01', false); // Hide one layer everywhere; true brings it back
setScatterLodBias(1); // Force every layer one LOD tier coarser; -1 finer; 0 back to normal
showScatterLodTiers(); // Paint each LOD tier a flat colour: green 0, yellow 1, orange 2, red 3+. showScatterLodTiers(false) turns it off
showColliderBands(); // How many scatter instances hold a physics collider, per layer, against the band radii and the budget. Game only
setWindOverride(1, 90); // Force foliage wind: strength 0..1, bearing in degrees the air moves toward (0 = +x, 90 = +z). setWindOverride() follows the weather again
```

A layer's LOD chain is a list of handover distances (`lodDistances` in
`templates/scatter-layers.json`): the model draws out to the first, the next mesh from there
to the second, and the last mesh out to the impostor's `fromDistance`, where a
billboard baked off the model takes over to `cullDistance`. The impostor is
always the last tier. Each handover is a cross-fade a few metres wide — the two
tiers either side draw complementary screen-door patterns across it — and the
last tier fades out short of `cullDistance`. `showScatterLodTiers` shows where
those handovers land on screen; the fade shows as a band of mixed tints. `setScatterLodBias(2)` brings the impostor right up to the camera so
its quality can be judged; `setScatterLodBias(-2)` draws the full model to the
cull distance for a before/after on frame time.

`showScatterStats` is for "why is that tree not there". Each row is one draw:
one chunk, one layer, one tier. `drawn` is whether the draw was issued;
`band` is the distance range that tier keeps; `distance` is how far the
viewer was from that chunk's instances when the cull last ran. A chunk with no
rows never generated scatter (see `showScatterChunks`); a row with `drawn: false` and a `distance` inside its `band` means the cull has not re-run since
the camera moved.

`showColliderBands` reads the physics side. A scatter instance holds a Rapier
collider only while the player is near: it gains one inside the activate
radius, keeps it out to the deactivate radius, and never more than the budget
are resident at once — nearer instances win, and a held collider gets the
band width of grace before a newcomer takes its slot. `active` well under
`candidates` is the point; `active` pinned at `budget` means the forest is
denser than the budget and the furthest colliders are unregistered. Only
layers with a `collider` proxy in `templates/scatter-layers.json` count as candidates.

`setWindOverride` is for tuning a layer's wind block and a model's bend
weights without waiting for a storm. Foliage sways by `COLOR_0` — R bend, G
phase, B flutter — along the direction clouds and rain drift. A layer's
`wind` block is tuned for windiness 1; the weather scales all three fields
down from there, and the wind clock runs at the windiness, so a calm day
sways slower as well as less. Gusts are a smooth noise field over world
position blown downwind at the wind's speed and read per vertex, so
neighbours lean together and a crown's upwind side leads its lee — trees
moving independently means the field has lost its world position. A model
without `COLOR_0` stays rigid whatever the layer says; a primitive that
carries it sways in the scene pass and the shadow pass alike, so a shadow
that stays still under moving leaves means the shadow pipeline missed the
variant.

See [Understory](./milestones/understory.md).

---

## Creatures

Registered in `SkinnedDebugCommands.ts`.

```js
showSkinnedInstances('chicken', 20); // a grid of a skinned model's instances, 8m along the view
playSkinnedClip('Idle'); // every shown instance crossfades to a clip, each starting at its own time
playSkinnedClip('Walk', 0.5); // crossfade over 0.5s
stopSkinnedClips(); // fade back to the bind pose
animateSkinned(0, { clipSpeeds: { walk: 0.6, run: 2.5 } }); // an animation controller on each instance, at a ground speed
animateSkinned(1.5); // change the speed: idle, walk and run blend with no pop
skinnedLocomotion('injured'); // crossfade to a locomotion set
skinnedAction('Idle2'); // an action over locomotion; skinnedAction('Idle2', false, true) stops it
skinnedInstancesInfo(); // pose count, clips, camera against the first instance, and what each primitive drew
hideSkinnedInstances();
```

The model id is a geometry id from the templates, and the model must have a skin. The grid stands
on the terrain when it is within 5m below the view point, and floats there otherwise. Each instance
stands in its bind pose, and each primitive of the model is one draw for every visible instance.
`skinnedInstancesInfo` reports each primitive's last draw: `drawnCount` instances, `drawnMsAgo`
milliseconds ago, or `'never'` when the cull dropped them all. A creature that renders but casts
no shadow means the shadow pass missed the skinned caster.

`playSkinnedClip()` with no clip lists the model's clips. Clip names match the glTF exactly. A
crossfade should show no pop, and the instances should stay out of step with each other.

`animateSkinned` takes a template's animation fields as its config. Between the walk and run
speeds the feet should keep in step with no slide.

```js
showSwimInstances('sardine'); // a block of 1,000 shader-swim fish along the view, side on, waving in place
showSwimInstances('minnow', 200, 0.3, 0); // count, m/s, share of turnCurve
hideSwimInstances();
```

The preset is a school fish preset in `SchoolFishPresets.ts`, which names a static model facing +Z
and the scale it is drawn at. Each primitive is
one draw for the whole block. Each fish beats at its own phase, at the rate the preset gives for
the speed, and its spine curves into a turn and back over 4 s. The tail should swing about a tenth
of the body length either side while the head stays nearly still. A model with a `COLOR_0.r` fin
mask also flutters its fins. Registered in `SwimDebugCommands.ts`.

Spawning is registered in `CreatureDebugCommands.ts` and works in game only.

```js
showCreatureSpawns(); // the spawner's state, land and sea biome weights at the player, and the nearest 20 groups, spawned or not
goToGroup('tuna'); // moves the player over the home of the nearest tuna group, spawned or not
goToGroup('tuna', 1); // the second nearest
refillCreatures(); // slots whose group died refill at the next spawn check instead of after their delay
showSeaBiomes(); // the water at the player and the sea biome weights over it
showCreaturesNear(); // placed and spawned creatures within 30m: water depth, mode, habitat, stranded, health, dead
showCreatureSpawns(100); // more groups
showCreatureSpawns(20, 'great-white-shark'); // only great white groups and live great whites
goToCreature(); // moves the player 4m from the nearest live creature, facing it along +Z
goToCreature(3); // the fourth nearest
goToCreature(0, 'lioness'); // the nearest of one creature template
showSchools(); // live schools, spawned and placed, nearest first: members, state, home, and the school budget
goToSchool(); // moves the player 3m short of the nearest school's members, facing them along +Z, and prints their size, depth and draw count
goToSchool(2); // the third nearest
```

Health and death, registered in the same file. Each acts on the nearest creature in game, placed or
spawned, or the one at `index` by distance:

```js
hurtCreature(); // 25 damage from the player; a creature with an evade mode flees for a few seconds
hurtCreature(5, 2); // 5 damage to the third nearest
killCreature(); // a fish rolls belly up and goes limp; any body sinks, floats or stays by preset; it despawns after its death.despawn seconds or past 80m
strandCreature(); // drops it 2m in front of you; on dry ground a fish flails on its side and dies, a crab walks back to the water
```

Predators, registered in the same file:

```js
showHunts(); // live predators, nearest first: hunt phase, the prey it hunts, kills, pack size, fullness, seconds left of the phase
startHunt(); // the nearest predator ends its rest and hunts what it wants most within reach, whatever its hunger, the player included
startHunt(1); // the second nearest
showSchoolHunts(); // schools that hunt other schools, nearest first: state, the prey it hunts, seconds in, catches, members chasing prey of their own, seconds of rest left
startSchoolHunt(); // the nearest school that hunts ends its rest and looks for prey now
setFullness(0); // the nearest predator is empty: it hunts soonest and looks furthest
setFullness(1, 1); // the second nearest is full and does not hunt
goToCreature(0, 'great-white-shark'); // swim near a shark to watch it hunt, or be hunted
watchCreatures('orca'); // a panel on the nearest group of a kind: each member's mode, action, play, curiosity, fullness, hunt, breath, health, speed, depth and distances
watchCreatures('sardine-school'); // a school kind shows the nearest school as a whole
watchedAct('leap', 0); // a watched member leaps now; also 'slap', 'spyhop', 'play' and 'inspect' (all curiosity)
watchCreatures(); // closes the panel
```

A predator rests, then hunts in runs. Before each run it moves fast to a spot `standoff` metres from
its prey on its own side (phase `place`), sweeps round to face it (`turn`), and charges the nearest
member, biting as it comes in reach (`run`). A bite, passing its target or running out of time
starts the next run. A kill, its last run or losing the prey starts a rest. It digests from full to
empty over `digest` seconds, and a kill fills it by its kind's `meals` share: three tuna fill a
great white. Past its rest, each look for prey starts a hunt by a chance that grows with its hunger,
and it looks from `radius` out to `starvingRadius` as it empties. A predator with `pack` set, as tuna,
calls the members of its group within that many metres as it starts a hunt; each joins by a chance
of its own hunger, and the pack runs from sides spread round the prey. A stray hunts alone. Its `prey` appetite scales how far it notices each kind: the
shark notices the player at 0.6 of its radius. A school it bites loses that member, and grows back
slowly while the player is past its despawn radius.

The live creature table gives each creature's position against the ground under it, whether it is
visible and its movement mode. A land creature's `y` should match `ground`. The group table gives
each group's `drift` speed and how far its home has `drifted` from where it spawned.

A chunk is planned once its heights load. No groups in a loaded chunk means the biome weights or the
habitats rejected every home. A group stays `idle` until its home is within its `spawnRadius`,
`loading` while its creatures build, and `failed` when building them threw.

See [Sinew](./milestones/sinew.md).

---

## Player

Registered in `PlayerDebugCommands.ts`. They work in a game only.

```js
player(); // health, hunger, stamina, oxygen, body temperature and how wet the body is
setHealth(20); // 0..100
hurtPlayer(); // 10 damage, as a creature's blow lands: the pain grunt plays
hurtPlayer(40); // a big one
setHunger(10); // 0..100
setStamina(0); // 0..100; empty exhausts the player, as running it down does
godMode(); // toggles god mode: fly where you look at 3x walking pace (Shift faster, Space up, C down), hunger and oxygen hold
godMode(false); // off
followCam(); // orbits the camera round the nearest creature or whole school, in god mode, hidden from creatures; look orbits, the wheel zooms; again follows the next
followCam(false); // back to the body, as it was; M in god mode follows the nearest creature, and M or Escape while following goes back in god mode
followCamEase(1); // seconds the follow cam takes to settle on the look, the zoom and the creature; default 0.5, 0 is exact
setOxygen(30); // 0..100
setBodyTemperature(0.8); // -1 really cold .. 1 really hot, held until released
setBodyTemperature('weather'); // lets it follow the weather again
inventory(); // the pack, each slot, the quick slots, and the weight against the capacity
giveItem('apple', 5); // adds to the pack; what has no room drops in front of the player
setBaseCarry(0); // kilograms carried with no pack, default 20; 0 makes the player overweight sooner
resetInventory(); // the small pack, 2 apples, a sandwich and 2 spears, as a new game starts
```

Health, stamina and oxygen carry on from the value set: health regenerates, stamina and oxygen
refill. Body temperature would ease back toward the weather within seconds, so a set value is held
until `setBodyTemperature('weather')`. Each command with no argument prints its range and the
current value.

---

## Audio

Registered in `AudioDebugCommands.ts` when the app starts, so they work on the main
menu too, not only after a game or the editor has loaded.

```js
audio(); // context state, world muffle, duck and reverb, sounds loaded, and a table of every bus
setAudioVolume('weather', 0.5); // bus gain, 0 to 1; not saved, unlike the Audio tab
muteAudio('world'); // toggles; no argument mutes master
soloAudio('weather'); // hear one bus; call again, or with no argument, to clear
playSound('test'); // plays a sound from templates/sounds.json once, in 2D
playSound('test', 'ui'); // on another bus; the default is effects
playSound('test', [10, 2, -30]); // in 3D at a world position
playSoundNear('test', [-20, 0, 0]); // in 3D, 20 m to the listener's left
playSoundNear('test', [0, 10, 0]); // 10 m above; [right, up, ahead] in metres
playSound(); // lists the sound names
addEmitter('test-loop', [10, 2, -30]); // a looping sound at a place; plays while it can be heard
addEmitterNear('test-loop', [0, 0, 50]); // 50 m ahead of the listener
clearEmitters(); // removes every emitter
setPanning('equalpower'); // 3D voices pan by level only; 'HRTF' (the default) to switch back
holdBed('test-loop', 0.5); // holds a looping sound at a gain, on the ambience bus
holdBed('test-loop', 0); // fades it out; its source stops a few seconds later
footsteps(); // the footstep signals, the surfaces under the last step and each layer's gain
voice(); // the body values, what the mouth is saying, each rule's weight and each layer's gain
soundscape(); // the signals, the reverb, each biome profile at the listener with its rules' weights, and each sound's gain and cutoff
reloadSoundscapes(); // loads templates/soundscapes.json again and rebuilds the soundscape
reverbShape(); // the reverb's level and shape
reverbShape({ seconds: 4, gain: 0.7 }); // changes the shape and rebuilds the reverb
```

The buses are `master`, `music`, `world`, `ambience`, `weather`, `effects`,
`player` and `ui`. `ambience`, `weather` and `effects` feed `world`; the rest feed
`master`. A solo keeps the soloed bus, the buses above it and the buses under it.
The `effective` column in `audio()` is the bus gain times every gain above it.

Sounds started from the console during a game belong to that game, so a restart
or quitting to the menu fades them out like the game's own. Outside a game they
belong to no one and play until stopped.

The context is created by the first click or key press on the page, so before
that `audio()` reports `idle`. Volume, mute and solo changes made earlier still apply
once it starts.

`audio()` shows the listener and panning mode, and lists the 3D voices in use with their position and loudness, every emitter with its heard gain and state (`playing` or `virtual`), and every bed with its gain, blend and state, so `holdBed(name, 0)`
can be watched going from `playing` to `stopped`. It also counts the sound files loaded, pending and failed, the on-demand files nothing wants (such as another climate's soundscape), and the decoded
size of the bank. Decoded audio is float PCM, so this is the real memory cost,
several times the size of the files. A file that fails to load logs its own
error with the sound's name and URL.

`setPanning('equalpower')` puts a sound at your side in one speaker only, whatever
its pitch, so it is the quickest check that left and right are wired the right way.
HRTF is built for headphones: through speakers, and with a pure tone, its sense of
direction is weak.

An emitter takes a voice when its heard gain is above -40 dB and gives it back
below -46 dB. With the default distance curve, a gain-1 emitter plays inside
about 200 m and goes virtual beyond about 400 m.

`footsteps()` works in a game only. Its surface table shows the weight of each surface under the
last step, from the terrain's splat; its layer table shows the gain each sound played at after the
rules, so a wet, wading or crouched step can be checked against `templates/footsteps.json`.

`voice()` works in a game only. `speaking` is the priority of what the mouth is saying: 3 pain,
2 a gasp, 1 the strain, 0 a breath, and -1 nothing. Its tables show each rule's weight and each
layer's gain, to check against `templates/voice.json`.

`soundscape()` works in a game, and in the editor with its sound on. It shows only the biome
profiles with weight at the listener, and only the sounds playing, with whether each one's file has
loaded. A rule's weight is how far its
`when` holds, 0 to 1. `reloadSoundscapes()` applies an edit to `templates/soundscapes.json` with
no reload of the page; a bad profile logs its error and leaves the soundscape silent until the
next good load.

`reverbShape(shape)` changes only the settings it names and keeps the rest: `seconds`, `gain`,
`predelay` and `cutoff`, from `ReverbShape` in `packages/rewild-audio/lib/Reverb.ts`. A page
reload goes back to its defaults.

See [Susurrus](./milestones/susurrus.md).

---

## Perf panel

Press the backquote key (`` ` ``) in the game or the editor. Press it again to
close. There are no performance console commands: everything they used to print
is a row here.

**Copy** puts the whole panel on the clipboard as plain text, ready to paste into
a bug report or at an LLM. The button works anywhere the cursor does, and `c`
does the same while the panel is open, which is the one that works in game where
pointer lock swallows clicks. The text carries the canvas size, the quality tier
and any per-aspect pins, so a paste says what it was measured on. It also carries
a note explaining the amortised rows, since a reader who does not know that a
periodic pass is averaged will misread it.

The panel is the only reader of `MetricsRegistry`, which every subsystem
publishes into. Adding a number means publishing it from the renderer, not
editing the panel. While the panel is closed the registry is disabled and
records nothing.

**The top line is the verdict.** Frame time, fps, CPU milliseconds spent inside
`Renderer.render()`, GPU milliseconds across every timed pass, and which of the
two is the limit. `vsync capped` means neither is: both have headroom and the
frame is waiting on the display. Shrink the window or find a heavier view before
reading anything into the rest.

**Sections.** `frame` is the wall clock and the CPU total. `gpu · scene`,
`gpu · sky` and `gpu · post` are the render passes, each with its own subtotal.
`cpu · render()` splits the JavaScript side into scene graph, cull, organize,
encode and creature poses. `counts` holds draw groups, visible solids, shadow
casters, live creatures and the creatures that built a pose this frame.

**Every row carries a second number.** Normally it is `max`, the highest single
sample in the two-second window. Read it. A mean hides exactly the spike you are
chasing: a pass costing 9 ms on one frame in two averages to 4.6 and looks
unremarkable.

**Rows that do not run every frame read differently.** Where a pass is periodic
the right-hand number becomes `9.18 @ 1/2`, meaning it cost 9.18 ms on the frames
it ran and runs on one frame in two. The main value stays the amortised cost, so
it is comparable with every other row, and the spike stays visible beside it.
`sky-cloud-shadow` is the one to watch. The cube capture and IBL prefilter run on
their own schedule too.

Two rows still need a caveat. `sky-cube-capture` times **one** face, so multiply
by the faces drawn that frame. `sky-ibl-prefilter` times **one face of specular
mip 1**, the largest unit of prefilter work there is, since every later level
quarters in size.

`no gpu timings` on the verdict line means the adapter has no `timestamp-query`.
CPU rows and counts still work. `settling` means the first 30 frames after a
pipeline rebuild are being discarded, which takes about half a second.

**Sanity check every capture against the frame row.** GPU work is sequential, so
the sum of the GPU subtotals cannot exceed the frame time. If it does, something
is being double counted and the rest of the reading is not safe to act on.

### Attributing the scene pass

Terrain, scatter and everything else all draw through one `renderGroupings` call
inside a single render pass, and a GPU timestamp can only bracket a whole pass.
There is no `terrain` row and there cannot be one without splitting that pass,
which on a tile-based GPU would add a tile store and reload per split and so
change the thing being measured.

Attribution is by ablation instead. Hide a category and read how far the `scene`
row falls:

```js
setSceneCategoryEnabled('scatter', false); // Also drops its shadow cost
setSceneCategoryEnabled('scatter', true);
showAllSceneCategories();
```

Categories are `terrain`, `scatter`, `water` and `opaque`, set by `profileCategory` on the
material pass. Hiding one holds it back from **every** pass including shadows,
which is what you want: it answers "what would removing this buy me". Each call
clears the metrics window, so wait for `settling` to clear before reading.

The `counts` section says which category is worth ablating first. A scene with
ten thousand scatter meshes and two hundred of everything else has an obvious
first suspect.

### Why the GPU numbers are not raw durations

`GpuPassTimer` does not report `end - begin` blindly, and the correction matters
enough to know about.

A duration is a pass cost only when the pass has a begin timestamp of its own.
Some backends resolve a pass-boundary write to the start of the whole command
buffer, so several passes in one encoder claim the same start and every
`end - begin` comes out as a running total from that point. Ends stay monotonic
and correct, so when begins repeat the timer takes each cost from the gap to the
previous end instead. This is why `GpuPassTimer.init` must be given its labels in
encode order.

The collapse is usually partial. In `SkyRenderer.render` the first pass keeps its
own begin and the three after it share one. Where begins genuinely are all
distinct the measured durations are used unchanged, and they may sum past the
buffer's wall time, because passes do overlap.

`derivePassCosts` is a pure function and is covered by
`GpuPassTimer.spec.ts` against both real captures.

---

## Adding a command

Put it in a `register*Commands(renderer, project?)` function in `src/core/debug/`
and call it from `index.ts`. Two conventions worth keeping:

- **Print usage when called with no arguments**, including the current value. A
  console command nobody can remember the signature of is a command nobody uses.
- **Validate the arguments.** They arrive from a console having been through no
  type checking at all.

Then add it here.

Performance numbers are the exception: they do not get a command. Add them to the
panel instead.

## Adding a metric

Publish it from wherever it is measured. The panel picks it up with no change of
its own.

```ts
// A CPU span. Declare it in Renderer.declareMetrics so the row order is stable.
metrics.begin('cpu.cull');
// ...work...
metrics.end('cpu.cull');

// A count.
metrics.record('counts.solids', solids.length);
```

For a GPU pass, hand `GpuPassTimer` its labels **in encode order** and pass
`writes(label)` into `beginRenderPass`:

```ts
this.gpuTimer = new GpuPassTimer(renderer.metrics, 'gpu/sky');
this.gpuTimer.init(device, ['clouds', 'atmosphere']);
encoder.beginRenderPass({ ..., timestampWrites: this.gpuTimer.writes('clouds') });
this.gpuTimer.resolve(); // once per frame, after the submits
```

**Calling `writes(label)` counts as encoding that pass**, and that, not the
timings, is where duty comes from. A readback lands a few frames late and only
on about two frames in three, so counting arrivals would report a pass that runs
every frame as running on two in three, and under-report its cost by a third.

So a pass that only runs on some frames must not have its descriptor built on
the frames it sits out. Take a `TimestampWritesFn` and call it inside your own
guard:

```ts
render(encoder: GPUCommandEncoder, timestampWrites?: TimestampWritesFn) {
  if (!this.shouldUpdate()) return; // Before the call, not after.
  encoder.beginRenderPass({ ..., timestampWrites: timestampWrites?.() });
}
```

Evaluating `writes(label)` into the argument list of a method that might return
early is the one way to get this wrong, and it is silent.

Add the group to `GROUP_ORDER` and `GROUP_LABELS` in `PerfPanel.tsx` if it is a
new one. Anything else is picked up automatically.
