# Watershed

Working doc for Stage 5 of [Shoal](./shoal.md). It is for planning this work, not a milestone write up. When the work ships, rewrite it as a guide.

## Goal

Water is worked out from the terrain, never painted. The terrain tools are the only way to shape the world. To make a lake, you place a pin where the water starts. The game pours the water in from the pin until it finds a way out or runs short of water. Sculpt the ground and the water follows. Cut a channel out of a lake and a stream runs down it. Where the channel drops steeply, a waterfall forms.

Nothing about the water can drift out of step with the terrain, because nothing about the water is saved except the pins.

```
   terrain heights ─┐
                    ├──> pour ──> lakes, streams, waterfalls ──> water map, meshes
   water pins ──────┘
```

---

## What we have

| Part            | Now                                                                                              | Problem                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Generated lakes | Seeded per cell in Rust. A bowl carved into the heights, a level from the rim, round coverage    | Coverage is a shape, not where the water would actually stand                            |
| Editing         | A water brush paints coverage, level, body and type per texel, over the generated water          | Painted water and terrain are two saved layers that can disagree                         |
| Edit rules      | After a sculpt, a flood across chunks drains lakes whose rim fell and fills sea channels          | Writes into chunks that are not loaded. Many steps, async, easy to leave half done        |
| Saving          | A water edit blob per chunk, and a water bodies blob per level                                   | More saved state to keep in step                                                         |
| Rivers          | None                                                                                             | A water surface with one level per body cannot slope                                     |
| Waterfalls      | None                                                                                             | A height field surface cannot hang vertically                                            |

What stays: the water map and everything that reads it (shading, waves, shore distance, water queries, habitats, sea biomes, scatter, sound, the under-water view). Watershed changes what the water map is built from, not what it holds.

---

## Decisions

| Topic           | Decision                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Geography       | The terrain tools are the only geography editor. Water never changes the heights                                               |
| Water pins      | The only authored water. A pin has a position and a flow. See Water pins                                                       |
| Pouring         | Water rises from the pin, lowest ground first, and stops at the first place it can run out. See Pouring                        |
| Level           | Never set by hand. The outlet's height, or lower where the lake runs short of water. Lower the rim to lower a lake             |
| Lake size       | A lake grows no larger than its flow divided by the climate's evaporation. See Lake size                                       |
| Overflow        | Water that runs out of a lake becomes a stream down the slope. Lakes never drain away. See Streams                             |
| Waterfalls      | A stream segment steeper than a set slope is drawn as a waterfall. See Waterfalls                                              |
| Rivers          | A river is a stream. The player cuts its course with the terrain tools; the stream follows the lowest ground                   |
| Generated lakes | Seeded pins. The height generator still carves their bowl; the pour decides the water                                          |
| Ocean           | Sea level over the continent's ocean, as now. The sea pours into ground sculpted below sea level. See The ocean                |
| Lagoons         | A lake that meets the sea joins it. Its water type blends from lake water at the pin to ocean water at the sea                 |
| Finding streams | A stream map per chunk at LOD-0 samples, beside the water map. See Finding streams                                             |
| Where pours run | Rust, in the terrain worker. Not the GPU. See Pour cost                                                                        |
| Saving          | One blob of pins per level. No water saved per chunk. Old saves are not migrated                                               |
| Runtime         | Water does not move or spread during play. Pouring runs when a level loads, a chunk loads, or the terrain or a pin changes      |
| Climate         | Out of scope. Moisture from water is a later doc. See Out of scope                                                             |

---

## Water pins

A pin is a point where water starts.

```ts
interface WaterPin {
  id: number;
  /** World position of the pin. */
  x: number;
  z: number;
  /** Water flowing in. Sets the largest the lake can grow and the width of
   *  its stream. */
  flow: number;
}
```

What a pin becomes depends only on the ground around it:

- **In a hollow**: a lake, up to its outlet.
- **In a hollow too big for its flow**: a lake below its rim, with no outlet and no stream.
- **On a slope**: no lake, or a small pool. The water runs straight out as a stream. A pin on a mountainside is a spring.
- **Below sea level next to the sea**: it fills with the sea and joins it.

---

## Pouring

Pouring works out where a pin's water stands. It runs in Rust in the terrain worker, on LOD-0 height samples (2 m), so a narrow cut is not missed.

1. Start at the pin. The water is at the pin's ground height.
2. Take the lowest ground along the water's edge. If it is above the water, the water rises to it. Add it to the lake.
3. If that ground is **below** the water, the water can run out here. This is the **outlet**. The water stops rising.
4. If the lake's area reaches its largest size first, it stops there with no outlet. See Lake size.
5. The lake is every sample added that lies below the final level.

```
              ___                     outlet 100.5
                 \ ~~~~~~~~~~~~~~~~~ /\
                  \______ pin ______/  \___ stream
```

**Cap.** A pour also stops after a set number of samples, whatever its flow, to bound its cost. A pin that reaches the cap keeps the level it had reached and is flagged in the editor.

**Other water.** Pouring treats the sea and other lakes as ground at their water level. A lake whose outlet leads into lower water spills into it. Two pins whose water meets at the same level become one lake.

### Lake size

Water evaporates from a lake's surface, so a bigger lake loses more. A lake stops growing when what evaporates matches what flows in:

```
  largest area = flow ÷ evaporation
```

- **Flow** is per pin.
- **Evaporation** is per climate: high in deserts, low in cold, wet climates.

A small hollow fills to its outlet long before this limit. The limit matters in a closed basin, where the lowest way out is far above the floor. There, a spring gives a pond at the bottom and a large flow gives a large lake.

### Footprints

The result of a pour is a footprint:

- the final level
- a bounding box
- a coverage mask for each chunk it covers, at water map texels
- the outlet, if there is one, and the stream that leaves it

Footprints are a cache. They are never saved, and can always be poured again from the heights and the pins.

**Reading heights.** A pour reads the heights of every chunk it covers, loaded or not: in memory, else the saved snapshot, else the generator. It only reads. It never writes to another chunk.

### When pins are poured

A chunk can only draw a lake once the lake's pin has been poured, and a pin can sit in another chunk.

- **Placed pins** are few. All of them are poured when a level loads, and kept in memory.
- **Generated pins** are poured when they come within the load radius plus the largest reach a lake can have. The cap sets that reach.
- **A chunk** that loads looks up the footprints whose bounding box overlaps it.

Nothing about a footprint is saved, not even its bounding box.

### Pour cost

A 1 km lake on 2 m samples is about 800,000 samples. The pour is a priority flood: it always takes the lowest sample next, one at a time. That order is what finds the outlet, and it does not split across GPU threads. The results are also needed on the CPU, by water queries, habitats and spawning. So pours run in Rust in the terrain worker, next to the heights they read.

If pours are too slow, measure first. Then pour large lakes on every second sample, and only refine near the shore.

---

## Streams

Water that leaves through an outlet runs downhill as a stream.

1. Start at the outlet.
2. Step to the lowest neighbouring sample.
3. Repeat until the stream reaches the sea, a lake, or a dip with no lower neighbour.

**Dips.** A dip becomes a pond: a pin with the stream's flow, which fills to its own outlet. The stream carries on from there. A chain of ponds has a length limit.

**Mesh.** A stream is a ribbon mesh along its path, as wide as its flow gives, and drawn at least 2 m wide. On gentle ground its path swings in bends about twelve widths long, or shorter on a short run. They swing about a third as far on steep ground, and are pulled back wherever the ground beside the path rises more than 0.3 m above it, which would bury the water, or falls more than 0.15 m below it, which would strand it. Its drawn width swells and pinches along it, and its banks fray. The ground under and beside it is wet to twice the width drawn. The displaced terrain patch around the camera keeps no texture relief under it, and the terrain mesh sinks up to 0.4 m under it in a channel, deepest in the middle and rounding into the banks, and its surface is drawn 0.15 m below the ground along its path, whatever the stream's depth; the ground heights a chunk keeps and saves are left uncarved, and its height lookups sink by the same channel. A stream cut short by a limit narrows, shallows and slows toward its end as its share of the flow falls to none. Its surface slopes with the ground along its path. It shows the ground through it from the refraction capture, bent by its ripples but untinted, and mirrors the scene on screen as lakes do, the sky where that misses. Its surface rises and falls up to 0.15 m over bumps from the water normal map's height, more on steep water, on a mesh with vertices every 0.5 m, so where the water is shallow the bed shows through the troughs. Its bumps and ripples move downstream. The ripples' height moves the waterline by a few centimetres more, so where the bed comes near the surface it breaks up and the ground shows through. Foam lies in thin streaks drawn out along the flow, with the water's foam texture as bubbles in them, shaded and partly see-through. The streaks hold still while clumps of foam run along them with the water. Ground that stands near or out of the water trails a wake of thin foam lines a few metres downstream, fainter on slow water. On fast water, more streaks show on bump crests. Steep water shows them at any speed. A gentle stream stays clear but for its wakes. Foam parts where the bed comes within a few centimetres of the surface.

**Cutting a river.** The stream follows the lowest ground, so a channel cut with the terrain tools is where the river goes. The stream does not carve.

### Finding streams

Water map texels are 8 m, wider than most streams, so streams are not written into the water map. Each chunk has a **stream map** beside it, at LOD-0 samples (2 m). The worker builds it by drawing the stream paths that cross the chunk into it.

Each texel holds:

- how much of it is stream, softened at the banks
- the stream's surface height
- the flow direction

Everything that reads the water map reads the stream map too:

- **Water queries** (wading, swimming, sounds) check the water map, then the stream map.
- **Habitats, scatter and spawning** read it in Rust, the same way.
- **The terrain shader** reads it for the wet band along the banks.

The ribbon mesh draws the stream. The stream map is how everything else finds it.

---

## Waterfalls

A stream step that drops more than a set height over a short run is a waterfall.

- **Mesh.** A sheet hanging from the lip to the pool below, scrolling down.
- **Base.** Mist and splash from the particle system, and foam on the water below.
- **Sound.** A loop at the base, louder with flow.

---

## Generated lakes

The seeded lake roll in `lakes.rs` stays: the cell grid, spacing, tarns and lagoons, and the bowl carved into the heights. Its output changes from a coverage shape to a pin at the lake's centre, with a flow from the seed. The pour then decides where the water stands. If the terrain in its reach has been sculpted, the pour reads the sculpted heights.

**Lagoons.** A lagoon's pour meets the sea, so it joins the ocean body. Its water type blends from lake water near the pin to ocean water where it meets the sea.

---

## The ocean

The ocean comes from the continent field, as now. Chunks that have not been sculpted need nothing more.

**Sea channels.** Ground sculpted below sea level next to the ocean fills with the sea. When a sculpted chunk loads or a stroke ends, the sea pours into it: a pour from the chunk's ocean texels at sea level, with no size limit. It adds only ground below sea level that joins the ocean. A hollow below sea level that does not join it stays dry.

Only sculpted chunks need this. Ground below sea level in an unsculpted chunk is already ocean or already dry. The pour is the same as a pin's, so this adds little work.

---

## The water map

Built per chunk, as now. Its inputs become:

- the ocean, from the continent field, and the sea's pours into sculpted chunks
- the footprints of every pour that covers the chunk

Its outputs do not change: level, ground height, coverage, water type, body, flow, shore distance and wet.

---

## In the editor

- **The water brush goes**: paint, carve, lip, cut bank and level brushes.
- **Pin tool.** Click to place a pin. Drag to move it. While dragging, the editor shows the water, the outlet and the level, and whether the lake is limited by its outlet or its flow.
- **Pin panel.** Flow. Delete.
- **Sculpting.** When a stroke ends, every pin whose footprint or stream the stroke touches is poured again, and the water maps of the old and new footprints refresh.
- **Undo.** Undoing a sculpt or a pin change pours again. There is no water state to restore.

### Debug views and commands

- Footprints, outlets and stream paths drawn over the terrain.
- Pins limited by their flow, and pins that hit the cap.
- A command to pour a pin again and print its level, outlet and size.

---

## What goes

- `WaterEdit`, the edit blend in `water.rs`, and the `water-edits` blobs.
- `WaterBodyRules`, `SpillHeight` and `WaterCarve`.
- `WaterBodies` and the `water-bodies` blob.
- The water brush controller, toolbar and store, and the water edit dev commands.

---

## Out of scope

- Water that moves during play: rain filling lakes, rivers flooding, dams breaking.
- Erosion. Streams do not carve.
- Moisture worked out from water, and new climate axes. A later doc, along with the height map changes.
- Tides.

---

## Answered questions

- **Level.** Not set by hand. A pin is a position and a flow.
- **Huge basins.** A lake grows no larger than its flow over the climate's evaporation. A sample cap bounds the cost.
- **Finding streams.** A stream map per chunk at 2 m, read by everything that reads the water map.
- **Lagoons.** They join the ocean and blend from lake to ocean water.
- **Sea channels.** The sea pours into sculpted chunks on its own.
- **When pins are poured.** Placed pins on level load. Generated pins as they come in range. Nothing saved.
- **Where pours run.** Rust in the terrain worker. Measure, then pour coarser if needed.

---

## TODOs

Each TODO is one GitHub ticket in the Shoal milestone. The order follows the dependencies. "Expect" is what is true when the ticket is done.

- [x] **1. Pour**

  - Scope: the pour in Rust: priority flood from a point, outlet, lake size from flow and the climate's evaporation, cap, other water as ground. Footprints with per-chunk coverage. Unit tests on small height fields.
  - Expect: a pin in a bowl fills to its lowest gap. A pin with little flow in a wide basin gives a pond below the rim. A pin on a slope gives no lake.

- [x] **2. Generated lakes as pins**

  - Scope: the lake roll gives pins. The water map is built from the ocean and footprints. A read-only height source for chunks not loaded. Debug views for footprints and outlets.
  - Expect: generated lakes, tarns and lagoons appear where they did, and their shores follow the ground exactly. A lagoon blends into the sea.

- [x] **3. Pin tool**

  - Scope: placed pins, saved per level, poured on level load. The pin tool and panel. Pouring again after a sculpt or a pin change. The sea's pour into sculpted chunks. Remove the water brush, the edit rules and the water blobs.
  - Expect: place a pin in a hollow and the lake fills and shows where it spills. Build a dam and the lake rises. Cut a gap and it drops. Fill the gap and it comes back. Dig a channel in from the coast and the sea fills it.

- [x] **4. Streams**

  - Scope: the stream path from an outlet, ponds in dips, the ribbon mesh with flow. The stream map, read by water queries, habitats, scatter, spawning and the wet band.
  - Expect: cut a channel from a lake to the sea and a stream runs down it. A dip on the way becomes a pond. The player wades in the stream and hears it, and its banks are wet.

- [ ] **5. Waterfalls**

  - Scope: steep stream steps as waterfall sheets, mist and splash at the base, the waterfall sound.
  - Expect: a stream off a cliff falls as a sheet into a misty pool, and can be heard from a distance.
