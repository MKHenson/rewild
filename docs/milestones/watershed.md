# Water from the land (Watershed)

Rewild's lakes, streams and waterfalls are worked out from the shape of the ground. Nobody paints
them. To make a lake, you place a **water pin** where the water starts, and the game pours water
in from it until the water finds a way out. Sculpt the ground and the water follows. Cut a channel
out of a lake and a stream runs down it. Where the channel drops steeply, a waterfall forms. This
page explains how the system works and how to use it.

> **Where the name comes from.** A _watershed_ is the land that gathers rain and sends it down to
> one river. Watershed was the milestone that built this system, as part of
> [Shoal](./shoal.md). That work is complete. This page is now the plain-English guide to what it
> gives you.

---

## The short version

- **Water comes from pins.** A pin is a point and a **flow**: how much water feeds it. Pins are
  the only water you place. Everything else is worked out.
- **The terrain tools are the only way to shape the land.** Water never changes the heights.
  Raise a dam and a lake rises. Cut a gap and it drops.
- **Pouring.** The game fills the ground around a pin from the lowest point up, until the water
  finds a way out or runs short.
- **Overflow becomes a stream.** Water that spills out of a lake runs downhill to the sea, another
  lake or a dip, which fills as a pond.
- **Steep water becomes a waterfall.** It falls as a sheet, with spray and mist at its foot and a
  roar you can hear from far away.
- **The world makes its own pins.** The seed places pins across the land, so each world has the
  same springs, lakes and rivers every time.
- **The sea fills what you dig.** Sculpt a channel below sea level from the coast and the sea runs
  into it.
- **Only the pins are saved.** The water is poured again when a level loads, so it can never get
  out of step with the ground.

```
   terrain heights ─┐
                    ├──> pour ──> lakes, streams, waterfalls ──> water map, stream map, meshes
   water pins ──────┘
```

---

## Water pins

A pin is a point where water starts:

```ts
interface WaterPin {
  id: number;
  x: number; // world position
  z: number;
  flow: number; // cubic metres a second
}
```

What a pin becomes depends only on the ground around it:

| Where the pin is                    | What you get                                                   |
| ----------------------------------- | -------------------------------------------------------------- |
| In a hollow                         | A lake, filled up to its lowest gap, with a stream out of it   |
| In a hollow too big for its flow    | A lake below its rim, with no way out and no stream            |
| On a slope                          | A spring: the water runs downhill and fills the first dip      |
| Near the coast, below sea level     | It joins the sea                                               |

Flow runs from 0.0005 m³/s (a trickle) to 5 m³/s (a river). It sets how big a lake can grow and
how wide and deep its stream is.

**Files to look at:** `WaterPins.ts`.

---

## Pouring

Pouring works out where a pin's water stands. It runs in Rust in the terrain worker, on the
finest height samples (2 m apart), so a narrow cut in a rim is never missed.

1. The water first runs downhill from the pin until it settles in a dip.
2. From there it rises. Each step, it takes the lowest ground along its edge and adds it to the
   lake.
3. When the lowest ground along the edge is **below** the water, the water can run out there.
   That is the **outlet**, and the lake stops rising.
4. Past the outlet, if the ground runs down into another dip, the water fills that too and joins
   the same lake. This can chain through several dips.
5. A lake can also stop early because it has run short of water (see below), or because it hit
   the **sample cap**, a limit that keeps a pour from running forever.

```
              ___                     outlet
                 \ ~~~~~~~~~~~~~~~~~ /\
                  \______ pin ______/  \___ stream
```

**The level is never set by hand.** It is the height of the outlet, or lower if the lake runs
short. To lower a lake, lower its rim.

**Other water.** The pour treats the sea and other lakes as ground at their water level. A lake
whose outlet leads into lower water spills into it. Two pins whose water meets become one lake.

**Reading heights.** A pour can cover chunks that are not loaded. It reads their heights from
memory, the saved file or the generator, in that order. It only reads. It never writes to another
chunk.

### How big a lake can grow

Water evaporates from a lake's surface, so a bigger lake loses more. A lake stops growing when
what evaporates matches what flows in:

```
  largest area = flow ÷ evaporation
```

Each climate sets its **evaporation** in metres a year: 0.8 in the temperate climate, 2.5 in the
arid one. A small hollow fills to its outlet long before this limit. The limit matters in a wide
basin with no low way out. There, a trickle gives a pond at the bottom and a big flow gives a big
lake.

### When pours run

Water does not move or spread during play. Pours run when:

- a level loads (every placed pin)
- a seeded pin comes near enough to the camera to matter
- a sculpt stroke ends (every pour the stroke touches)
- a pin is placed, moved, changed or deleted

The result of a pour is never saved. It can always be poured again from the heights and the
pins.

**Files to look at:** `pour.rs` in the terrain crate, `WaterPours.ts`.

---

## Streams

Water that leaves a lake through its outlet runs downhill as a stream:

1. It starts at the outlet.
2. It steps to the lowest ground next to it.
3. It stops at the sea, at a lake, or at a dip with no lower ground around it.

A dip on the way becomes a **pond**, which fills to its own outlet, and the stream carries on from
there.

A stream follows the lowest ground and never carves its own bed. So to make a river go somewhere,
cut its course with the terrain tools.

### What a stream looks like

- **A ribbon of water** along its path, as wide as its flow gives, and never thinner than 2 m.
- **Bends.** On gentle ground the stream swings from side to side. It swings less on steep
  ground, and keeps to its channel where the banks would bury or strand it.
- **Sloping water.** Unlike a lake, a stream's surface slopes with the ground.
- **A channel.** The ground under the stream sinks a little, deepest in the middle, so the water
  sits in a bed. Only the drawn ground changes. The saved heights stay as they are.
- **Clear water.** You see the bed through it, bent by ripples and tinted like the climate's lake
  water. It reflects the scene the way lakes do.
- **Movement.** Its ripples run downstream, and where the bed comes close to the surface, the
  water breaks up and the stones show through.
- **Foam.** Thin streaks drawn out along the flow, with clumps running along them. Rocks trail a
  wake of foam. Fast and steep water foams more; a gentle stream stays mostly clear.
- **Wet banks.** The ground along the stream is darker where it is wet.
- **Ends.** A stream that runs out of length narrows, shallows and slows to nothing.

### The stream map

The water map's texels are 8 m across, wider than most streams. So each chunk also has a
**stream map** at 2 m, built by the terrain worker beside the water map. Each texel holds how
much of it is stream, the stream's surface height and the direction it flows.

Everything that reads the water map reads the stream map too: water queries (wading, swimming,
sound), scatter, creature habitats and spawning, and the wet band on the banks.

Streams are their own kind of water, `stream`. They look like the climate's lake water, but lake
plants and creatures do not live in them.

**Files to look at:** `stream.rs` in the terrain crate, `StreamMap.ts`, `StreamRibbons.ts`,
`stream.wgsl`.

---

## Waterfalls

There is no separate waterfall feature. Wherever a stream's water leaves the ground or runs down
steep ground, it is drawn as a **curtain**: a sheet of water from a **lip** to a **foot**.

- **The lip** is anywhere the ground ahead falls steeper than about 40°, far enough that the
  water drops at least half a metre.
- **Flying and sliding.** Where the ground falls away faster than the water, the water flies
  through the air. Where it lands on steep ground, it slides down the face and speeds up.
- **The foot** is where the ground flattens out again. A short ledge does not stop it; the
  water carries on falling.
- **The sheet** is as wide as the stream, and widens toward its foot. Its streaks run down at the
  speed of the water, its edges fray, and it turns white as it falls.

### White water

Particles show where the water is rough:

- **At every curtain:** drops at the lip, and splash, froth and mist at the foot. Even a trickle
  over a cliff splashes. More flow, a taller drop and a wider sheet throw more.
- **Along steep water:** small splashes where the stream runs steep but not steep enough for a
  curtain.
- Only emitters near the camera throw particles, and a cap each frame keeps the shared particle
  pool from running out.

**Files to look at:** `StreamCurtains.ts`, `curtain.wgsl`, `StreamSpray.ts`,
`ParticleEmitters.ts`.

---

## The world's own water

Each world places its own pins from the seed, in `lakes.rs`:

- **Where.** The land is divided into large cells, 1.6 km across. Each cell may hold one pin, at
  a place picked from the seed. The climate sets the chance: every cell in the temperate climate,
  three in ten in the arid one. Two pins that land too close together lose one.
- **Anywhere but the sea.** No test decides whether a spot suits a lake. The pour decides: a pin
  in a hollow becomes a lake, a pin on a slope becomes a spring and a stream, and a pin near the
  coast may become a lagoon.
- **Flow.** Each pin picks its flow from the seed, spread evenly from trickles to rivers, so
  springs, brooks and rivers are equally common.
- **The ground is not shaped for them.** Unsculpted ground is the noise alone, and the water
  finds its own way over it.

**Lagoons.** A lake that reaches the sea joins it. Its colour blends from lake water near the pin
to sea water where it meets the sea.

Any chunk can work out every seeded pin near it from the seed alone, so nothing about them is
saved.

**Files to look at:** `lakes.rs` in the terrain crate, `Lakes.ts`. The settings are in
`ClimateConfig.lakes` and `ClimateConfig.evaporation`.

---

## The sea

The ocean comes from the continent field, as described in [Water](./pelagic.md). Unsculpted
chunks need nothing more.

**Sea channels.** When you sculpt ground below sea level next to the ocean, the sea pours into it.
This runs when a sculpted chunk loads or a stroke ends. It only fills ground below sea level that
joins the ocean. A hollow below sea level with no way to the sea stays dry.

---

## The water map

Each chunk still has its [water map](./pelagic.md#the-water-map), and everything that reads it
works as before. What changed is what it is built from:

- the ocean, from the continent field
- the sea's pours into sculpted chunks
- the result of every pour that covers the chunk

---

## Life in and around the water

- **Stream stones.** Round river stones gather in runs along stream beds, and thin out where the
  bed is steep.
- **Lake stones.** Clusters of round stones run from a lake's shore out into the water. The
  shallow ones stand clear, so you can climb onto them.
- **Lake beds** run their own ground right to the waterline, since lakes have no beach.
- **Shallow coasts.** Along some stretches of coast the sea bed stays shallow far out, and two
  sea biomes live there:
  - **Rock pools:** sand over low hills that crest as sandbars, with clusters of round stones,
    seagrass, kelp in cool seas, crabs and small shoals of sardines.
  - **Strand:** a long, even sandy slope with a few pebbles, crabs and sardine shoals.
- **Shallow fish.** Small sardine shoals live in water too shallow for the big schools, and
  scatter from a threat instead of balling up. Minnows keep to the lake shallows.

**Files to look at:** `SharedRules.ts` (stream and lake stones), `WaterBiomes.ts` (rock pools,
strand, lake bed), `ClimatePresets.ts` (the shallow coasts), `SchoolFishPresets.ts`.

---

## In the game

- **Wading and swimming** work in streams the same as in lakes. The player reads the stream map
  under their feet.
- **Climbing out.** A swimmer who pushes against a ledge up to a metre above the water pulls
  themselves up onto it, such as a rock in a lake or a stream's bank.
- **Standing on rocks.** A swimmer over a rock stands on it once the water is shallow enough.

### Sound

- **Running water.** A loop plays from the nearest point on a stream, louder with more flow.
- **Waterfalls.** A loop plays from the nearest point on a curtain that drops 3 m or more. It is
  louder with more flow and a taller drop, and carries much further than a stream.
- **Lake shores** lap as before.

**Files to look at:** `StreamSound.ts`, `StreamFallSound.ts`, `streamMapping.ts`, `Swimming.ts`,
`PlayerMovement.ts`.

---

## The water pin tool in the Editor

Open it with the **droplets** button in the editor ribbon, next to sculpt, biome paint and
scatter. A small panel shows over the viewport.

| Control             | What it does                                                         |
| ------------------- | -------------------------------------------------------------------- |
| **Add pin**         | The next click on the ground places a pin there. Click again to cancel. |
| **Flow**            | The selected pin's flow, or the next new pin's.                      |
| **Largest lake**    | How big a lake this flow can keep filled in this climate.            |
| **Delete pin**      | Removes the selected pin and its water.                              |

- **Select** a pin by clicking it or its water. The panel shows what its pour found.
- **Drag** a pin to move it. The water pours again as you go.
- Hold **Alt** and drag, or drag with the right mouse button, to move the camera.
- Press **Esc** to cancel placing, and again to close the tool.

### Sculpting near water

When a sculpt stroke ends, every pour the stroke touches is poured again:

- **Raise a rim** and the lake rises to the new lowest gap.
- **Cut a gap** and the lake drops to it, and a stream runs out through it.
- **Fill the gap** and the lake comes back.
- **Cut a channel** from a lake and the stream follows it.
- **Dig a trench below sea level** from the coast and the sea fills it.

There is no water to undo. Undo the sculpt and the water pours again to match.

**Files to look at:** `WaterPinController.ts`, `WaterPinToolbar.tsx`, `WaterPinStore.ts`,
`TerrainSculptController.ts`.

---

## Saving & sync

- **One file per level** holds its placed pins: `water-pins.json`, beside the level's chunk
  files.
- **Nothing else about water is saved.** Lakes, streams, falls and the sea channels are poured
  again from the heights and the pins.
- **Seeded pins** are never saved. The seed makes them again.
- Pins save to the browser first and sync to the cloud when you log in, like terrain edits.

**Files to look at:** `water-pins.ts` in `src/database`.

---

## Debugger / console functions

Type these in the browser console.

| Command                            | What it does                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| `showPours()`                      | Lists the pours near the camera: level, size, what stopped it, its outlet and stream. |
| `repour(i)`                        | Pours the i-th pour from `showPours()` again and times it.                   |
| `showLakes(radiusKm)`              | Lists the seeded pin cells around the camera and what each rolled.           |
| `goToLake(i, radiusKm)`            | Flies the editor camera to the i-th nearest seeded pin.                      |
| `showWaterTexels(radius, onTop)`   | Draws the water map's texels and stream points. Click one to see what owns it. |
| `hideWaterTexels()`                | Hides them again.                                                            |
| `waterAt(x, z)`                    | Logs the water at a point, streams included.                                 |

The **Location panel** also names the water under you, such as a pin's lake or the sea, or the
nearest seeded pin and its flow.

The commands are registered in `LakeDebugCommands.ts`; the texel view is `WaterTexelView.ts`.

---

## Related docs

- [Water](./pelagic.md): the water map, the sea and how water is drawn.
- [Shoal](./shoal.md): the creatures that live in the water.
- [Terrain (Strata)](./strata.md): the heights the water is poured over.
- [Debugger & Console Commands](../debug-commands.md): all the other console commands.
