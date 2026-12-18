![Water](../images/shoal.webp)

# Water life (Shoal)

Rewild's seas and lakes are alive. Guppies dart away from the player's feet in the shallows.
Schools of sardines and mackerel stream past and tuna cruise below them. Minnows school in the lake shallows
and trout hold in the deeper water. Crabs walk the bed, jellyfish drift and sting, sharks hunt, whale sharks
skim the surface with their mouths open, and pods of orcas breach off the coast and come over to look at you. The player carries a spear, and
what they catch goes in a backpack. This page explains what the system does and how to use it.

> **Where the name comes from.** A _shoal_ is a group of fish swimming together. Shoal was the
> milestone that brought the water to life. That work is complete. This page is now the
> plain-English guide to what it gives you.

---

## The short version

- **Sea biomes.** Under the water has its own biomes, picked by temperature and **zone**
  (shallows, shelf, slope, open water, lake). They own the bed, its plants and its creatures.
- **Depth and shore rules.** Habitats, spawn rules and scatter rules can select on water depth and
  on distance to dry ground.
- **On the water.** Biomes tint the water over them, scale its surf, and lay films such as
  duckweed and scum on its surface.
- **Procedural swimming.** No fish needs a swim clip. A **swim driver** bends the body with a wave.
  School fish are bent in the shader with no skeleton at all.
- **Schools.** One object moves hundreds of fish. They keep spacing, turn together, part round a
  threat, rest, and ball up when hunted.
- **Health and death.** Creatures and the player share one health model. The dead roll belly up,
  go limp and sink or float. A fish on land flails and dies.
- **Predators and prey.** Sharks and orcas hunt, alone or as a pack, tire, feed on bodies and turn
  on whoever hurt them. A shark can grab the player and drag them down.
- **Orcas.** Pods that breathe, leap, spy hop, tail slap, play together and come to look at you.
- **Inventory and spear.** A backpack with slots, weight and stacks, a quick bar, and a spear you
  can thrust or throw.
- **Spawning.** Groups are records that live on while the player is away. Homes travel, the dead
  stay dead, and empty places slowly fill again.
- **Water from the land.** Lakes, streams and waterfalls are poured from water pins. See
  [Watershed](./watershed.md).

---

## The creatures

| Creature      | What it is                                                   | Where it lives            | Drawn with                         |
| ------------- | ------------------------------------------------------------ | ------------------------- | ---------------------------------- |
| **Tuna**      | Large fish in small schools that hunt together               | Open ocean                | Bones, swim driver                 |
| **Sardine**   | Small fish in big schools, and small shoals in the shallows  | Ocean                     | Shader swim                        |
| **Mackerel**  | The sardine model three times over, with its own colouring   | Ocean                     | Shader swim                        |
| **Minnow**    | The sardine model, scaled down, in schools                   | Lake shallows             | Shader swim                        |
| **Trout**     | Alone or in twos and threes. Hovers in a spot, then moves on | Lakes                     | Bones, swim driver                 |
| **Crab**      | Walks the bed, and onto the shore                            | Sea and lake beds         | Bones, clips                       |
| **Jellyfish** | Drifts and pulses. Stings on contact                         | Ocean, any depth          | A small rig and a pulse clip       |
| **Shark**     | Large lone predator. Can attack the player                   | Shelf and open water      | Bones, swim driver                 |
| **Whale shark** | A slow, gentle giant that filter feeds. The player can ride its fin | Shelf and open water | Bones, swim driver, mouth overlay |
| **Orca**      | Top predator in a pod. Curious and playful                   | Shelf to open ocean       | Bones, swim driver, clips, look-at |

**Jellyfish.** A small rig of a few bones down the bell. Its `idle` clip is the pulse. The
tentacles are drawn in the texture's alpha. Being see-through, it draws in a pass of its own:
above the water it draws before the refraction capture, so the water tints it like the bed; under
the water it draws after the fog and fogs itself.

**Files to look at:** `CreaturePresets.ts` (bone creatures), `SchoolFishPresets.ts` (school fish).

---

## Where they live

### Shore distance

Each water texel holds how many metres it is to the nearest dry ground, capped at 255 m. It is
built in Rust in the terrain worker beside the water map, and reads a band past the chunk's edge
so land in the next chunk counts. Sculpting rebuilds it. It runs on the CPU because habitat checks
and spawn planning need it there.

### Sea biomes

Land biomes are picked by temperature and moisture, which means nothing under water. So the sea
has its own biomes, in `ClimateConfig.sea`.

- **Picked by temperature and zone.** Temperature uses the land's bands, so a cold coast has a
  cold sea. The zone takes the place of moisture: `sea.cells[temperatureBand][zone]` names the
  biome.
- **Zones.** A zone is a water type with optional `depth`, `shore` and `shallows` selectors. Where
  zones overlap, they share the bed by their weights.
- **What a sea biome owns.** The bed's surface layers, scatter and creatures. It does not shape the
  ground; the continent and land biomes do that.
- **The waterline.** Land rules keep the water's edge, such as reeds. Over 0.3 m to 1.5 m of water,
  the sea biomes take the bed over from the land and the beach. Lake beds run right to the
  waterline.
- **Shallow coasts.** `continent.shallows` lists kinds of coast where the bed stays shallow far
  out, over gentle hills. Each is a noise field along the coast, with its own zone and biome.

| Zone       | Water | Depth                             |
| ---------- | ----- | --------------------------------- |
| Shallows   | Ocean | 0 – 3 m                           |
| Shelf      | Ocean | 2 – 20 m                          |
| Slope      | Ocean | 16 – 35 m                         |
| Open       | Ocean | 28 m +                            |
| Lake       | Lake  | Any                               |
| Rock pools | Ocean | 0 – 20 m, along rock pool coasts  |
| Strand     | Ocean | 0 – 20 m, along strand coasts     |

| Sea biome       | Temperature | Zone       | Bed                                     | Grows                                         | Lives there           |
| --------------- | ----------- | ---------- | --------------------------------------- | --------------------------------------------- | --------------------- |
| Seagrass meadow | Any         | Shallows   | Sand                                    | Seagrass, pebbles                             | Crabs                 |
| Kelp forest     | Cold, mild  | Shelf      | Sand, rock patches                      | Sugar, giant, boa and bull kelp               |                       |
| Coral reef      | Warm        | Shelf      | Sand, reef rock                         | Seagrass, rare rock outcrops                  |                       |
| Sand flats      | Any         | Slope      | Sand                                    | Little                                        | Tuna, jellyfish       |
| Open ocean      | Any         | Open       | Sand                                    | Nothing                                       | Tuna, jellyfish       |
| Lake bed        | Any         | Lake       | Rock or sand, stones in patches         | Pondweed, weed, pebbles                       | Trout, minnows, crabs |
| Rock pools      | Any         | Rock pools | Sand over hills that crest as sandbars  | Round stones, boulders, seagrass, kelp; scum on the water | Crabs, sardines |
| Strand          | Any         | Strand     | Sand on one long, even slope            | A few pebbles                                 | Crabs, sardines       |

The arid climate has a warm sea throughout, so every shelf is reef.

A sea biome's scatter rules look like land ones, and every one grows under water:

```ts
{
  name: 'kelp-forest',
  layers: [{ material: 'aerial_beach_01' }, { material: 'aerial_rocks_01', noise: { ... } }],
  scatter: [{ layer: 'kelp_01', density: 0.45, shore: [{ from: 15, to: 30 }, { from: 220, to: 180 }] }],
  creatures: [{ creature: 'sardine', density: 0.2 }],
}
```

**Where it runs.** `SeaResolver` in Rust (`sea.rs`) turns the water at a point into sea biome
weights. The splat and scatter read them in the terrain worker. Spawning reads them through
`BiomeProbe.probeSea`.

**Files to look at:** `WaterBiomes.ts`, `ClimatePresets.ts`, `sea.rs` in the terrain crate.

### On the water

Biomes also change the water over them: its colour, its surf and what floats on it.

- **Tints.** A sea biome's `tint` names an entry in `SeaConfig.tints`. Where it has weight, its
  colour, absorption and haze take the place of the water type's. A tint can have `depth` and
  `noise` selectors, and an `edge` that turns its fade into a ragged line. Rock pools are green
  with algae in the default climate and sandy in the arid one, and a kelp forest's water is green
  and hazy. The water map holds up to four tints.
- **Surf.** A sea biome's `surf` scales its breaking waves and swash. Rock pools take 0.4, as the
  stones break the swell before it reaches them.
- **Covers.** Films that float on the surface, such as duckweed and scum. They hide the water
  under them and take the place of its colour and sheen.

#### Water covers

A climate lists its covers in `ClimateConfig.waterCovers`, at most four. Land and sea biomes lay
them with `waterCovers` rules, which add up over the biomes at a point by their weights:

```ts
waterCovers: [
  { cover: 'duckweed', amount: 0.8, waterType: 'lake', depth: { from: 3, to: 1 },
    noise: { scale: 12, seedSalt: 263, band: { from: 0.35, to: 0.5 } } },
]
```

`amount` is how much of the surface it covers where every selector holds: low is scattered
patches, 1 a film from bank to bank. A rule can select on `waterType`, `depth`, `shore` and
`noise`. Where covers would take more than the whole surface, they share it.

Generation bakes each cover's share into the water map, one texel every 8 m (`sea.rs`). The water
shader then lays it out finer:

- **Patches.** A noise pattern of the cover's own size lays it in patches. Their edges break into
  small clumps, each fully there or not, with a few strays past the edge.
- **Drift lines.** `streak` stretches the patches along the shore, so scum gathers in lines
  parallel to the waterline.
- **The image.** Within a patch the cover tiles its image, one tile every `patternScale` metres.
  Shifted and turned copies of the tile hide its repeat. The image's alpha says how much of the
  water it hides, so the gaps between duckweed's fronds stay open.
- **Opacity.** `opacity` scales how much it hides, so a thin scum lets the bed show through.
- **Light.** Its normal map tilts the film along with the waves under it. The sun's highlight takes
  the cover's own roughness. The sky and the scene reflect off the wet skin of the water over it,
  so the waves still show across a mat.
- **Swash.** As a swash sheet runs up the beach, it carries the covers with it and back again.

| Setting          | What it does                                                         |
| ---------------- | -------------------------------------------------------------------- |
| `texture`        | Its image in `WATER_COVER_TEXTURES`                                  |
| `patternScale`   | Metres across its patches, and the metres one tile spans             |
| `softness`       | 0..1: how wide the band at a patch's edge where it breaks into clumps |
| `streak`         | 0..1: how far the patches stretch along the shore. Default 0         |
| `opacity`        | 0..1: how much of the water it hides where its image is opaque. Default 1 |
| `roughness`      | 0..1: perceptual roughness of the sun's highlight on it              |
| `normalStrength` | How strongly its normal map tilts it: 1 as authored. Default 1       |

| Cover    | Where it lies                                                        | Look                                    |
| -------- | -------------------------------------------------------------------- | --------------------------------------- |
| Duckweed | Lakes: along plain banks, and over forest shallows under 3 m         | Waxy fronds, open water between them    |
| Sea scum | Rock pools under 3 m, in both climates                               | Weed and foam in drift lines, see-through |

**Adding an image.** Add it to `WATER_COVER_TEXTURES` with a `url`, and optionally a `normalUrl`
and its `normalConvention` (`opengl` or `directx`). Every image is sRGB RGBA, tiles seamlessly and
has the same size as the others, as they load into one texture array.

**Files to look at:** `Water.ts`, `TemperateBiomes.ts`, `WaterBiomes.ts`, `WaterCoverTextures.ts`,
`water.wgsl`, `sea.rs` in the terrain crate.

### Habitats

| Habitat   | What it does                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------- |
| **Water** | Between the bed and the surface by a margin. Takes `depth`, `shore` and `waterTypes`. The swim band can be measured from the bed or from the surface |
| **Bed**   | Walks the bed and tilts with its slope, under up to about 8 m of water. Its `land` lets it walk onto the shore too |

- **Under the waves.** The surface a swimmer measures from is the troughs of the sea, so creatures
  stay under the waves when the sea is rough. Rough water never strands a creature.
- **Crabs** walk on land but prefer the water. Wander's `prefer` makes most of their points ones in
  the water, and their home in the shallows draws them back.
- **At the surface.** An orca keeps its water habitat. While it is up, its pivot holds a set depth
  under the surface and rides the swell. Within 80 m of the player it reads the real waves from
  the GPU; further out it uses the rest level.

**Files to look at:** `Habitat.ts`, `MovementSystem.ts`.

---

## Swimming

A fish swims with a wave that travels from head to tail. The head hardly moves and the tail moves
most. Faster swimming means a faster beat, not a bigger one. The phase builds up frame by frame, so
it never jumps when the speed changes.

| Gait            | What it looks like                                                      |
| --------------- | ----------------------------------------------------------------------- |
| Hover           | Body almost still. Small tail corrections                               |
| Cruise          | A steady travelling wave                                                |
| Burst and coast | A few strong beats, then a glide with a straight body                   |
| Turn            | The whole spine curves into the turn                                    |
| Escape          | The body snaps into a C and springs out                                 |

Orcas use the same wave turned on its side, so the flukes beat up and down.

- **Pitch.** Water creatures tilt nose up and down as they climb and dive, limited per preset.
- **3D distance.** Water creatures measure the player in 3D, so a fish 20 m below a swimmer does
  not flee.

### The swim driver

A locomotion driver that reads the movement (speed, turn rate, climb) and gives the wave:
frequency, amplitude, envelope and spine curve.

- **Bones.** Tuna, trout, sharks, whale sharks and orcas. A chain layer in the pose pipeline bends the
  spine bones. Clips such as a bite still play over it.
- **Shader.** Sardines, mackerel and minnows. The vertex shader bends the body by the same rule, so a shader
  fish and a bone fish of one shape swim alike. A vertex's place along the body comes from its Z.
  `COLOR_0.r` is an optional fin mask: masked vertices also twist, so tails swish and side fins
  flap. No skeleton, no CPU pose.
- **Flop.** For orcas, four points on springs (`ChainFlop`) follow the body late, so a turn or roll
  reaches the tail last and the tail swings past it.

**Files to look at:** `SwimDriver.ts`, `SwimGaits.ts`, `ChainFlop.ts`.

---

## Schools

A school is one object. It owns a home and its members' positions, headings and speeds in flat
arrays, with a small spatial grid for neighbours. Members are not creatures and not objects.
What a school and a creature share is behaviour, so each piece is an interface both answer:

| Interface   | What it answers                                 | Used by                   |
| ----------- | ----------------------------------------------- | ------------------------- |
| Swim source | Phase, amplitude and curve for the wave         | Chain layer, shader swim  |
| Damageable  | Health, damage with a source, death             | Spear, predators          |
| Hit target  | A reach test along a ray                        | Spear                     |
| Threat      | Its position and how much it frightens          | The threat query          |
| Prey        | Its position and kind                           | Hunt mode                 |

Each member steers by **separation**, **alignment**, **cohesion**, a pull to the **home**,
staying inside its **habitat**, and turning away from **threats**. A school splits round a threat
because each member flees on its own, and `regroup` draws the parts back together. Optional
steering settings add:

- **Rest.** While the home rests, members slow down and loiter instead of circling.
- **Variety.** Each member has its own pace and a slow wander, so they do not move alike.
- **Fear wave.** A member takes part of its frightened neighbours' fear, so a turn runs across the
  whole school before the threat reaches its far side.
- **Bait ball.** A school hunted for long enough balls up where it is, tight and near the top of
  its band, and holds there until the pressure ends. A fish near a threat lets go of the ball to
  dodge, so the ball opens round a predator or the player rather than being carried off. Sardine
  and mackerel schools ball; mackerel hold out a little longer first. Minnows and sardine shoals
  scatter instead.
- **Startle.** A school fears the player by how fast they move. Still, the player can come within
  a quarter of the school's `threatRadius` (1 m); swimming at it, they are feared from the whole
  of it by 1.5 m/s. A spear thrust counts as speed. Predators are feared from the whole of it,
  still or not.

A school kept together by `regroup` stays one shoal. Stronger cohesion only acts on near
neighbours and breaks a school into separate balls.

**Losing members.** A member speared or bitten dies, and the school gets smaller.

**Files to look at:** `School.ts`, `Flocking.ts`.

---

## Health and death

One health model serves creatures and the player.

- **Health.** A number and a maximum. Presets set the maximum.
- **Damage** has an amount and a source: the player, a creature or the world. So a hurt creature
  knows who hurt it, and flees or fights back by its preset.
- **Blood.** A preset's `bleed` gives a cloud of blood from each wound. Badly hurt, it keeps
  bleeding, and a body bleeds until it is gone.
- **Out of the water.** Each preset's `stranded` sets what it does on land and how fast it loses
  health:

```ts
stranded: { act: 'flail', damage: 10 } // health a second
```

| Act     | What it does                                                      | Used by          |
| ------- | ----------------------------------------------------------------- | ---------------- |
| `flail` | Rolls onto its side and bends in fast, uneven bursts              | Fish, sharks     |
| `pose`  | Holds its pose, still                                             | Orcas, jellyfish |
| `clip`  | Plays a named clip                                                | Any with one     |

### Death

There is no death clip. Death is procedural, so every creature gets it for free:

- **Belly up.** The body rolls over across a second or two.
- **Limp.** The swim wave fades and the spine relaxes to a slight curl. School fish do the same in
  the shader.
- **Drift.** The body sinks, floats or stays, by preset, and sways with the water. A floating body
  rides the waves near the player.
- **On land.** A fish lies on its side.
- **Despawn.** A body goes after a time, or when the player is far away.

Clip creatures do not roll. A preset's `death.clip` plays once and holds its last frame, as the
crab's does.

### Hurting the player

- **Jellyfish** sting on contact: a small hit with a short cooldown.
- **Attacks** are action clips over the swim driver, such as `bite`. Damage lands `hitAt` seconds
  into the clip if the target is still within `reach`:

```ts
attack: { meaning: 'bite', reach: 1.5, damage: 30, hitAt: 0.25, cooldown: 3 }
```

- **A creature's blow** jolts the view.
- **The player bleeds in the water.** Each blow leaves a cloud of blood. Under 90% health they
  keep bleeding while swimming, and the lower their health, the more often and the larger the
  clouds: one every 3 s just under, four a second near death.

At zero health the player dies and the game ends through the usual game over flow.

**Files to look at:** `Health.ts`, `Vitals.ts`, `Bleeding.ts`, `Attack.ts`, `Sting.ts`.

---

## Predators and prey

A small food chain, not a full ecology.

- **Threats.** Any creature can ask "what threats are near me?". The player and predators answer,
  and prey reacts to both the same way.
- **Hunt mode.** A predator picks a near school or creature and makes runs at it from fresh spots
  around it: out to a spot, sweep round, charge and bite.
- **Who hunts what.** Sharks hunt mackerel and tuna, and bodies of any kind before either. The
  player is their last choice, unless hurt (see [Sharks](#sharks)). Orcas hunt tuna and sharks,
  whale sharks now and then, and the player only when starving and very close. Tuna hunt sardines and mackerel, a mackerel
  filling a tuna three times as much as a sardine. Mackerel schools hunt sardines. Sharks flee
  orcas.
- **Out of reach.** A land hunter only takes prey inside its habitat. While it hunts, a swimmer
  leaves its habitat for any water deep enough to swim in, and follows its prey down as far as the
  bed, however deep it cruises; so prey cannot escape by diving or by keeping to water the hunter
  does not live in, and only water too shallow to swim in is out of reach. A swimmer takes nothing
  more than 1.5 m above the surface, so the player is safe on the shore or on a rock. A hunt's
  `dive` limits how far under its band it goes. Hunting schools leave their habitat the same way.
- **Aiming at schools.** A school's place, for predators, is the middle of its members, not its
  home, which members stray far from as they flee.
- **Stamina.** A preset's `stamina` sets the speed it can keep up, how long it lasts flat out and
  how long it takes to recover. Sharks sprint and tire; orcas last, so a pod wears a shark down.
  Its `surge` gives stamina back with each wound, so a bitten shark can break away.
- **Losing prey.** A hunt's `lose` lets prey slip away. Once a hunter has closed within
  `distance`, prey that gets that far from every hunter of the pack has a `chance` each second of
  being lost. The whole pack then leaves it be for `forget` seconds and will not answer a call to
  hunt it, so a pod stays together. Orcas lose a shark 35 m clear a quarter of the time each
  second.
- **Bumps.** A blow that lands slows the biter to a third of its speed and knocks the bitten aside,
  rolling it. The knock dies away in about a second.
- **Fleeing up or down.** A fleeing swimmer heads for the depth furthest from the threat, or for
  the surface by chance. Tuna flee up half the time, so a hunt can be seen from above.
- **Pack hunts.** A hunt's `pack` makes a group hunt together, as tuna and orcas do. A hungry group
  hunts until it is fed, runs at the prey from spread sides, and its home follows the prey. A
  swimmer's home follows it out of its habitat and heads back once the hunt ends.
- **Bodies are food.** A preset's `food` is how many bites its body makes at full size, scaled by
  its size. The killer feeds, and others of its kind come to feed too, circling and biting as they
  pass. Tuna make 2 bites and an adult great white 20; a whole shark is 2.5 meals to an orca. A
  hunt's `carrion` gives an appetite for any body, whatever its kind, and the meal a
  body of a kind `meals` leaves out makes.
- **Wounded prey.** A hunt's `wounded` gives prey of a kind a new appetite once its health is
  below `below`.
- **Fighting back.** A preset's `retaliate` gives a hurt creature a chance to turn on what hurt it.
  A pack hunter calls its group in, so a pod turns on the player together. Badly hurt, it always
  flees.

**Files to look at:** `Threats.ts`, `Prey.ts`, `modes/Hunt.ts`.

### Schools that hunt

A school fish preset's `hunt` makes a whole school hunt other schools, as mackerel hunt sardines.

- **Looking.** After a rest of `rest` seconds, it looks round its home for a school it hunts,
  within `radius` × its appetite and inside its own habitat.
- **Chasing.** Its home follows the prey member nearest its own middle, so the school keeps up
  with prey that scatters as well as prey that balls up. Its members swim at `speed`.
- **Each to its own.** Each member picks the prey nearest it within `sight` and is drawn straight
  at it by `pull`, picking again every half second. A member with none in sight swims for the
  school's chase point. So the school breaks into single fish darting after single fish.
- **Fright.** While it hunts it is a threat to its prey from each of its members: prey flees the
  nearest hunter, not the hunters' middle, within its `threatRadius` × `fright`. A sardine school
  under attack balls up.
- **Catches.** A member within `reach` of its own prey catches it, at most `rate` a second for the
  whole school.
- **Ending.** It rests again once it has caught `meal`, after `length` seconds, when the prey is
  gone or out of its habitat, or as soon as it takes fright itself.
- **Far off.** A school that moves as a point, out of sight past 40 m, chases only as a whole:
  no member picks prey of its own and nothing is caught, so a hunt nobody sees costs little.
- **Debugging.** `showSchoolHunts()` lists them; `startSchoolHunt()` ends the nearest one's rest.

```ts
hunt: { prey: { 'sardine-school': 1, 'sardine-shoal': 1 }, radius: 60, rest: [20, 60],
        length: 40, meal: 20, speed: 2.4, pull: 3, sight: 5, reach: 0.5, rate: 2, fright: 1.5 }
```

A threat spread over many bodies gives `nearest`, its point nearest the one asking, in place of
one `position`.

**Files to look at:** `SchoolHunt.ts`, `School.ts`, `Threats.ts`.

### Sharks

A shark is not a simple killing machine. It is curious about the player, wary of them while they
are well, and bolder the bigger it is and the more they bleed.

- **Size.** Sharks spawn at a quarter of full size to full. Their attack is `scaled`, so a bite's
  reach and damage grow with size. Only one of at least 0.6 grabs.
- **Agility.** A preset's `nimble` multiplies turn rate and acceleration at the smallest size,
  easing to 1 at the largest. A small shark darts; a big one sweeps.
- **Speed.** A preset's `smallSpeed` is the share of its speeds it swims at the smallest size,
  easing to all of them at the largest. The smallest sharks swim at 0.4 of an adult's speed.
- **Skittish.** A preset's `skittish` gives a chance of a fright each time the player comes within
  `distance`, the smaller the likelier, none at full size. The shark flees for a few seconds,
  then goes back to what it was doing.
- **Interest.** Sharks inspect the player as orcas do, circling at 6 to 12 m and passing close.
  Without `hover` they never stop: a hang is a slow pass. They keep their `body` clear of the
  player while they look. A visit lasts 10 to 20 s, and one that runs its course ends in a hunt
  half the time (`strike`). Between visits a shark rests 90 to 180 s.
- **Appetite.** A hunt's `grown` is its appetite at the largest size, and each kind eases to it
  from `prey` as it grows. A small shark hunts mackerel and leaves the player last; an adult
  takes fewer mackerel and wants the player before tuna, though bodies still come first. Below 80%
  health the player comes first for any shark (`wounded`). A bleeding player also clouds the
  water.
- **Nerve.** Each run at the player tests the shark's `nerve`: 40% at the smallest to 90% at the
  largest, raised toward certain by the player's hurt. Failing, it bolts off and down for 2 to
  4 s, then comes back to run again three times in four, or breaks off its hunt. Either way it may
  return, to hunt or to circle.

```ts
hunt: { prey: { 'mackerel-school': 1, tuna: 1, player: 0.15 },
        grown: { 'mackerel-school': 0.5, tuna: 1, player: 1.5 },
        wounded: { below: 0.8, appetite: { player: 3 } },
        carrion: { appetite: 2, meal: 0.5 }, nerve: [0.4, 0.9],
        bolt: { time: [2, 4], back: 0.75 } }
```

### Grabs

An attack's `grab` lets a predator take prey in its jaws and drag it off. Sharks grab the player.
Orcas carry the player in play (see [Carrying the player](#carrying-the-player)).

```ts
grab: { chance: 0.5, mouth: 2, drop: 0.6, hold: [8, 12], distance: [20, 40], speed: 6,
        every: [1.2, 2.2], struggle: 0.08, cooldown: 60 }
```

- **The grab.** A bite that does not kill grabs by `chance`. Only prey that can be held is grabbed:
  today, the player.
- **The drag.** The shark picks a spot `distance` away and heads for it as deep as it can go,
  holding the player `mouth` metres ahead of its pivot and `drop` under its nose line, clear of
  its nose so the view is outside the body. Every `every` seconds it shakes its head with a bite,
  which does no harm.
- **Held.** The player is pulled with their eye to the jaws. They can look round freely, but
  cannot hold an item: what was held is put away and stays away. Air runs out as usual, so the
  danger is drowning.
- **Struggling.** Each click (or right trigger) is a struggle. It jolts the view, uses a little
  air, and breaks free by the chance `struggle`. Nothing is sure: a shark gives about one in 12.
- **Letting go.** The shark lets go once `hold` seconds have passed, at its spot, when the player
  struggles free, or when something else takes its body over, as fleeing an orca does. Then it
  runs at the player again, and cannot grab for `cooldown` seconds. The player stays at the depth
  they were let go, as if they had dived there, and must swim up.
- **Death.** Only the first bite hurts. A held player can still drown.

**Files to look at:** `Grip.ts`, `modes/Hunt.ts`, `src/core/routing/player`: `PlayerGrip.ts`,
`PlayerBleeding.ts`.

### Whale sharks

A whale shark is 11 m long, slow and harmless. It hunts nothing and never attacks; it feeds by
swimming with its mouth open.

- **Mouth.** Its mouth opens and closes with the template's `overlay` clips, `mouth-open` and
  `mouth-close`, so its fins keep swimming while it feeds. See
  [Overlays](./sinew.md#overlays).
- **Filter feeding.** Every 40 to 120 s it feeds for 30 to 60 s (`filter`). It skims with its
  back at the surface, its dorsal fin out and its mouth open, toward points round its home.
- **Sardines.** Through a bout it turns to swim through any sardine school within 40 m. It opens
  its mouth as it comes near and takes the members that come within its `gulp` of its mouth, at
  most `rate` a second, until it has eaten its `meal`. Sardines fear it a little, so the school
  parts round its mouth.
- **Bumps.** A player who touches its body (`touch`) startles it, and it sinks away for 6 to 10 s.
- **Curious.** Now and then it comes past a still player, slowly, and never strikes.
- **Hurt.** It plays its `hurt` clip, flees slowly, and never fights back. Orcas take one now and
  then; its body is a feast for every shark near.

```ts
filter: { every: [40, 120], length: [30, 60], speed: 0.8, skim: 0.6, roam: 40,
          prey: { 'sardine-school': 1, 'sardine-shoal': 1 }, radius: 40,
          mouth: 2.7, drop: 0.3, gulp: 1.2, rate: 4, meal: 40 }
```

#### Riding its fin

Look at its dorsal fin within reach and press **E** (gamepad X) to hold on (`tow`).

- **Calm.** For 12 to 20 s it carries the player along with its back at the surface, their head
  out of the water.
- **Dive.** Then it dives for 6 to 10 s and shakes them off, deep. Air runs out as usual.
- **Letting go.** **E** again, or any click, lets go at once. While holding on, the player cannot
  hold an item.
- **Fright.** A fright, such as a spear, makes it let go. It ignores the player's touch for a few
  seconds after, and will not take them again for 30 s.

```ts
tow: { hold: -3.2, drop: -1, side: 0.6, grip: 1.2, skim: 0.6, speed: 1.2, diveSpeed: 1.8,
       calm: [12, 20], dive: [6, 10], cooldown: 30 }
```

`hold`, `drop` and `side` place the player's eye beside the fin, in model metres from the pivot.
`grip` is how near the fin the view must pass.

**Files to look at:** `modes/Filter.ts`, `modes/Tow.ts`, `MovementSystem.ts` (touch),
`PlayerTargets.ts`.

---

## Orcas

- **Pods** of 3 to 6 travel together in the `roam` mode. Each follows a mate ahead of it, so a turn
  passes back through the pod. Pods keep at least 600 m apart and live in water 4 m deep or more,
  close to shore as well as far out.
- **Looking.** Look-at turns the head toward the player with small limits, since an orca has little
  neck.
- **Breathing.** A preset's `breath` brings it up every so often. It blows a spout from the sea
  spray and dives again. It holds a breath for `hold` seconds (60 for an orca), filled at once by
  each blow and by any leap. Out of air, it goes up whatever it is doing; a hunt keeps steering it
  on the way, so it stays with its pod. The watch panel shows its air.
- **Foam.** A swimmer near the surface churns foam (`SurfaceChurn`), more the faster it moves, so a
  breach leaves a thick patch.

### Surface actions

Leaps, spy hops and tail slaps are code, not clips. Each takes over the orca's body for a few
seconds through `MovementSystem.perform`, then hands it back.

- **Leap.** A ballistic arc 2 to 3 m clear of the water, with foam and spray at each end. Some
  breach near straight up and fall back on their side.
- **Spy hop.** It stands nose up with its head out of the water, bobbing with each tail beat, and
  turns slowly to look round. It needs about 5 m of water.
- **Tail slap.** It tips nose down, lifts its flukes and brings them down hard.

### Curiosity, inspect and play

- **Curiosity** rises while an orca is calm, toward a level of its own. A visit uses most of it,
  and fright takes it all. A pod visits as one once its average curiosity is high enough.
- **Inspect.** A curious orca comes to a player within 40 m who is keeping still. For 20 to 30 s it
  circles, hangs a body length or two off, spy hops toward the player and opens its mouth, then
  goes back to its pod. With the player under water, three turns in ten it stops still where it
  is and watches them. While it hangs or watches still, it bites at them every 2 to 4 s.
- **Room.** While it inspects or plays, an orca keeps its body clear of the player, so it never
  swims through them. Its preset's `body` gives the capsule it keeps clear, in model metres. Hanging
  and watching let it slow below its cruise speed. Its swim's `hoverShare` keeps its tail
  beating while it is still.
- **Play.** A calm, fed orca plays for 20 to 40 s, and pod mates may join: leaps, following a mate
  or a swimming player, nosing at jellyfish and schools, and tail slaps.

### Carrying the player

Now and then a playing orca carries the player off. It means no harm, but it can still hurt them.

- **Taking them.** A turn following the player becomes a carry by `chance`. The orca swims at them
  and takes them on its nose, with a nip.
- **The carry.** For 20 to 35 s it swims off on a heading of its own, past its leash, by turns
  under the water, 3 to 7 m down, and at the top, where the player can breathe. Coast turns it aside.
- **Letting go.** It lets go at the end, or by `toss` it leaps with the player and lets go at the
  top of the arc, so they fall back into the sea. It can leave them far out.
- **As with a grab,** the player can struggle free, though an orca holds on harder, about one
  click in 33. They cannot hold an item, and can drown. Fright,
  hunger or a hunt makes the orca let go. It does not carry again for `cooldown` seconds.
- **Size.** The hold is in model metres, so it fits orcas of every size.

```ts
carry: { chance: 0.3, reach: 2, approach: 15, mouth: 4.2, drop: -0.7, nip: 8, hold: [20, 35],
         under: [4, 8], top: [4, 8], depth: [3, 7], ride: 0.4, speed: 4, toss: 0.4,
         struggle: 0.03, cooldown: 900 }
```

**Files to look at:** `actions/Leap.ts`, `actions/SpyHop.ts`, `actions/TailSlap.ts`,
`modes/Inspect.ts`, `modes/Play.ts`, `modes/Roam.ts`, `Grip.ts`.

---

## Inventory

The player wears a backpack. Press **I** to open it. The game does not pause.

- **Packs.** A pack has an image with its slots on it and a carry weight. The first is the small
  pack: six slots and 10 kg.
- **Weight.** The player carries 20 kg with no pack, plus the pack's. Overweight, they move at half
  speed and cannot sprint.
- **Items** come from a library: name, icon, weight, stack size, use and model. Icons are hand-made
  images under `ui/inventory-items` in the shared assets.
- **Using.** Highlight an item and press **E**. An apple adds 10 hunger, a sandwich 30, a cardinal
  flower 10 health. A trout, mackerel or crab adds 6 hunger, a sardine or minnow 3.
- **Moving.** Click to pick a stack up and click a slot to put it down. The right button takes half
  or puts one.
- **Dropping.** Put a stack down off the slots, or press **Q**. An item with a model lands on the
  ground in front of the player.
- **Taking.** Look at something within 2.5 m and press **E** (gamepad X): a dropped item, a plant
  from the scatter, or a dead creature. Taken scatter stays gone for the play session.
- **Where it goes.** Into the selected quick slot if it last held that item, then onto matching
  stacks, then empty quick slots, then the pack. What does not fit opens the pack so you can place
  it.
- **Closing.** The close button, a click behind the pack or **I** close it and lock the mouse.
  Escape and gamepad B leave the mouse free.

**Quick bar.** Four quick slots under the pack, shown on the HUD above the bars. **1–4** select a
slot and use it. The mouse wheel or D-pad left and right move the selection, and D-pad up uses it.
**Q** drops the selected stack.

**A new game** starts with the small pack, two apples, a sandwich and two spears. The inventory is
not saved; it lives for one play session.

**Ready for VR.** The inventory is plain data with no idea how it is drawn. Today it is drawn with
the UI framework. A headset can draw the same data in the world.

**Files to look at:** `src/core/inventory`: `Inventory.ts`, `Items.ts`, `Packs.ts`,
`InventoryView.ts`, `QuickBar.ts`, `Harvest.ts`, `WorldItems.ts`, `InventoryArt.ts`.

---

## The spear

The spear is an item that is **held**, not used. Selecting its quick slot holds it, and using the
slot again puts it away.

- **Held items** are drawn in front of the camera with no hands. Each names poses such as `rest`,
  `tuck`, `thrust` and `aim`, and code blends between them, bobbing with each step. So any item can
  be held the same way.
- **The model** has its origin at the grip and points along −Z. A bone or node named `tip` marks
  the tip.

**Thrust.** Click, or the right trigger. While the spear reaches out, its tip is tested against
creatures and school members. A creature is tested against a capsule per bone, so the hit follows
its body. A hit kicks the view down and springs back. A thrust deals 35.

**Throw.** Hold the right button, or the left trigger, to lift the spear, and let go to throw. It
aims at the centre of the screen. After a steady second the aim starts to wander, and a ring shows
how far. It falls under gravity, slows in water, and sticks into the ground or a trunk, where it
can be picked up again. A throw deals 60.

**Catching.** A small fish a blow kills is kept: a thrust puts it straight in the inventory, and a
throw lands it beside the spear. A large creature takes several blows, and its body stays.

**Files to look at:** `src/core/routing/player`: `PlayerTools.ts`, `HeldItem.ts`,
`SpearAction.ts`, `SpearHit.ts`, `ThrownSpears.ts`. `src/core/inventory/ItemModels.ts`.

---

## Spawning

Once a group exists, it stays until it dies, and keeps moving while the player is away.

- **Records.** A group is a record: its rule, its home and the members still alive. The
  population owns every record. A chunk plans its records from the seed the first time it comes
  within range, so a seed always gives the same starting groups.
- **Actors are a view.** A record's creatures spawn when its home comes within its habitat's spawn
  radius and despawn once they are past its despawn radius. Fish spawn at about 60 m and go at
  80 m. Orcas spawn at 250 m and go at 300 m, since they are seen from the shore.
- **Homes travel.** A home rests and travels by turns (a rule's `settle` and `travel`). When a
  member takes fright, the home moves clear of the threat and sets off away from it.
- **Death is final.** A member that dies leaves its record. A record with no members left is gone.
- **Slots refill.** When a group dies, its slot waits a few minutes, then plans a new group out of
  the player's sight. Rare rules give few slots, so rare animals stay rare.
- **Schools.** A rule's `school` field gives a member count.
- **Placed creatures** get a home that moves as their spawn rule says. Placed creatures of one kind
  within 15 m share a home.

Spawned creatures are not saved.

**Files to look at:** `Population.ts`, `SpawnPlanner.ts`, `HerdHome.ts`.

---

## In the Editor

Every water creature can be placed in the editor. Where you put it is its home.

- **Schools** are placed as one asset with a member count and a spread. In the editor they hold in
  place and wave.
- **Bed creatures** snap to the bed under the water.

---

## Sound

Creature sounds play in 3D on the effects bus, through `CreatureSoundPlayer`:

- **Surface splashes** (`fish-splash`) as fish near the top break the surface, more when they take
  fright.
- **Bodies hitting the water** (`body-splash-small`, `body-splash-big`).
- **Blows** (`ocean-breath`), heard from the shore, and **orca calls** (`orca-call`) every 20 to
  60 s.
- **Bites** (`creature-bite`) and **stings** (`jelly-sting`).

`DrownSound` loops `drowning` on the player bus while the player is out of air, or held under by
a creature. The player bus skips the world's muffle, so it muffles itself with the camera under
water.

`ItemSound` plays the bag and the spear on the player bus: opening and closing the bag, picking up,
holding and putting away, the thrust, the throw and the hit.

**Files to look at:** `CreatureSounds.ts`, `SurfaceSplash.ts`, `Calls.ts`, `Breathing.ts`,
`DrownSound.ts`.

---

## Quality and performance

- **School fish have no CPU pose.** The shader bends them.
- **Bone fish** use Sinew's pose LOD.
- **Steering LOD.** A member steers every 33 ms near the player, rising to every 100 ms at 40 m and
  out of view. The work is spread across frames. A far school out of view moves as one point.
- **No shadows.** Water creatures cast none. Caustics carry the light under water.
- **Stats.** The perf panel counts schools, members and members steered a frame, and shows
  steering time under `cpu · game`.

---

## Debugger / console functions

| Command                                  | What it does                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `showCreatureSpawns(limit, creature)`    | Reports the spawner: the climate, the player's chunk and the groups.    |
| `goToCreature(i, creature)`              | Moves to the i-th live creature, of one kind if given.                  |
| `goToGroup(creature, i)`                 | Moves to the i-th nearest group of a kind, live or not.                 |
| `showCreaturesNear(radius)`              | Lists the creatures around the player.                                  |
| `showSchools(limit)`, `goToSchool(i)`    | Lists the live schools, and moves to one.                               |
| `refillCreatures()`                      | Refills empty slots now.                                                |
| `watchCreatures(kind)`                   | A live panel on the nearest group of a kind: mode, hunt, health and more. |
| `watchedAct(action, i)`                  | Makes a watched orca `leap`, `slap`, `spyhop`, `play`, `inspect` or `carry`. |
| `showHunts()`, `startHunt(i)`            | Lists the predators' hunts, and starts one.                             |
| `showSchoolHunts()`, `startSchoolHunt(i)` | Lists the hunts of schools that hunt schools, and starts one.         |
| `setFullness(value, i)`                  | Sets a predator's fullness.                                             |
| `hurtCreature(amount, i)`, `killCreature(i)`, `strandCreature(i)` | Hurts, kills or strands a creature near the player. |
| `showSeaBiomes()`                        | Prints the sea biome weights at the player.                             |
| `setWaterShoreDistanceDebug(enabled)`    | Paints shore distance on the water.                                     |
| `setWaterRefractionDebug(5)`, `(6)`      | Paints the sea's tint weights, or the water covers' weights, on the water. |
| `showSwimInstances(preset)`, `hideSwimInstances()` | Lays out a test batch of shader fish.                         |
| `hurtPlayer(amount)`                     | Hurts the player.                                                       |
| `inventory()`, `giveItem(id, count)`, `resetInventory()`, `setBaseCarry(kg)` | Inspect and change the inventory.       |

The commands are registered in `CreatureDebugCommands.ts`, `SwimDebugCommands.ts`,
`PlayerDebugCommands.ts` and `WaterDebugCommands.ts`.

---

## Related docs

- [Creatures (Sinew)](./sinew.md): bodies, animation, movement modes and habitats.
- [Water (Pelagic)](./pelagic.md): the water map, the sea and how water is drawn.
- [Water from the land (Watershed)](./watershed.md): lakes, streams and waterfalls.
- [Sound (Susurrus)](./susurrus.md): the sound engine creature sounds play through.
- [Debugger & Console Commands](../debug-commands.md): all the other console commands.
