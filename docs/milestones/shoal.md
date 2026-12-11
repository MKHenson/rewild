# Shoal

Working doc. It is for planning this work, not a milestone write up. When the work ships, rewrite it as a guide, the same as Sinew.

## Goal

The seas and lakes come alive. A player wades into the shallows and guppies dart away from their feet to hide. Further out, a school of sardines streams past, and tuna cruise below it. In the lakes, minnows school in the shallows and trout hold in the deeper water. Crabs walk the bed of the sea and the lake. Jellyfish drift, and sting if you touch them. A shark circles, and may come for you. A pod of orcas breaks the surface off the coast, rests, and comes over to look at you.

The player can fight back and fish. They carry a spear, and what they catch goes in a basic inventory. Creatures get hurt and die. A fish on land flops and dies. A school that is hunted gets smaller.

Shoal is the next step from Sinew. Sinew gave creatures a body, clip animation, simple movement and habitats. Shoal adds, for water creatures:

- **Where they live**: ocean zones by depth and distance from shore, used by biome rules for creatures and for plants such as kelp and coral.
- **How they swim**: procedural swim motion, so no fish needs a swim clip.
- **How they move together**: schools of hundreds of fish.
- **Life and death**: health, damage and death, for creatures and the player.
- **The first player tool**: a spear, and an inventory to hold what it catches.

Land and air get the same deeper dive in later docs. Shoal builds the shared parts (3D movement, group steering, health, threats, the inventory) so those docs reuse them.

---

## Stages

Shoal is too much for one drop. It ships in five stages. Each stage is playable on its own.

| Stage                | What it gives                                                                                      | Creatures                     |
| -------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------- |
| **1. Place and swim** | 3D movement, shore distance, zone rules, the swim driver, school fish, simple schools, bed walking | Tuna, sardine, minnow, trout, guppy, crab, jellyfish |
| **2. Life and death** | Health, damage and death. Fish die on land. Jellyfish and sharks hurt the player. Sharks hunt     | Shark                         |
| **3. Spear and catch** | A basic inventory and a spear. Fish can be caught, sharks fought                                  | -                             |
| **4. Orcas**         | Pods, curiosity, inspect, play, surface actions, fighting back. Richer school shapes               | Orca                          |
| **5. Watershed**     | Water worked out from the terrain and water pins. Streams and waterfalls. See [Watershed](./watershed.md) | -                    |

Schools in Stage 1 only cruise and get out of the way. Resting, the fear wave and bait balls come in Stage 4.

---

## Creatures

These test assets shape the work. Mat makes them in Blender.

| Creature      | Role                                      | Habitat                       | Drawn with           | Stage |
| ------------- | ----------------------------------------- | ----------------------------- | -------------------- | ----- |
| **Tuna**      | Large fish in small schools               | Open ocean                    | Bones, swim driver   | 1     |
| **Sardine**   | Small fish in big schools                 | Ocean, reef to open water     | Shader swim, no bones | 1    |
| **Minnow**    | Small fish in schools. The sardine model, scaled down | Lake shallows     | Shader swim, no bones | 1    |
| **Trout**     | Lake fish, alone or in twos and threes    | Lakes and tarns               | Bones, swim driver   | 1     |
| **Guppy**     | Small lone fish, darts away to hide       | Shallows of sea and lakes     | Bones, swim driver   | 1     |
| **Crab**      | Walks the bed, sea and lake               | Bed                           | Bones, clips         | 1     |
| **Jellyfish** | Drifts and pulses. Stings on contact      | Ocean, any depth              | Small rig, a pulse clip | 1  |
| **Shark**     | Large lone predator. Can attack the player | Reef and open water          | Bones, swim driver   | 2     |
| **Orca**      | Top predator in a pod. Curious and playful. Leaps, spy hops, tail slaps | Shelf to open ocean, surface | Bones, swim driver, clips, look-at | 4 |

**Jellyfish.** A template with a preset needs a skinned model, so a jellyfish has a small rig of a few bones down the bell. Its `idle` clip is the pulse, which the clip driver plays with no new code. The tentacles are drawn in the texture's alpha. Its material is `BLEND`. A see-through skinned mesh writes depth and draws in a pass of its own: above the water, before the refraction capture, so the water refracts and absorbs it like the bed, drawn solid where its alpha passes a cutoff, since the capture holds one depth a pixel; under it, after the atmosphere composite, fogging itself. Either way the water's light reaches the jellyfish, not what lies behind it. If jellyfish blooms need hundreds, the bell pulse moves to the shader like the school fish.

**Trout and tuna.** Same driver, different presets and habitats. Tuna keep moving, as a group. Trout are loners: each one picks a spot, hovers there with small fin and tail corrections, then moves on. Wander's `hold` does this: through each wait the fish keeps to its spot with small drifts, and the swim driver gives it the hover gait. Any fish can use it.

**Guppies.** Lone fish, not a school. Each is an ordinary creature on the swim driver, like a small trout with a fast turn rate and quick bursts. It holds in the shallows, and when the player comes near it darts away. Darting to cover, such as seagrass, kelp or rocks, waits for creatures that keep to a scatter asset (see Sea biomes, Later). Until then it settles a few metres off.

**Sardines and minnows** are the school fish: sardines in the ocean, minnows in lakes. They share the shader swim, the school object and the sardine model, and differ by preset, habitat and scale. A school fish preset names its model and the scale it is drawn at.

---

## What Sinew gives us

| Part          | Today                                                                                 | Gap for the sea                                                            |
| ------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Water habitat | Between the bed and the surface by a margin. Optional water types                     | No depth band, no distance from shore, no bed or surface habitat           |
| Movement      | Heading about Y, plus a height that eases toward a target. Roll for birds             | No pitch. A fish climbs without tilting its body                           |
| Modes         | Wander, Evade, Seek. Player distance is measured flat in X and Z                      | A fish 20 m below a swimmer reacts as if it were next to them              |
| Groups        | A group shares a drifting `HerdHome`. Each animal wanders round it on its own         | No schooling. Fish in a group do not align, keep spacing or turn together  |
| Swimming      | Tuna plays a swim clip through the clip driver                                        | No procedural swim. Every fish needs bones and clips                       |
| Spawning      | Per biome, groups per hectare. `TUNA` is in every biome's rule list. 120 m spawn      | Rules cannot target depth or shore. Under water you see far less than 120 m |
| Stranding     | A fish on land plays `idle` and stays still                                           | It should flop and die                                                     |
| Health        | The player has health. Creatures have none                                            | Nothing can hurt a creature, and no creature can hurt the player          |
| Budget        | Each creature has a full CPU pose                                                     | A school of 200 sardines would cost 200 poses                              |

---

## Decisions

| Topic            | Decision                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope            | Water creatures, their health and death, and the first player tool. Land animals that swim and birds that dive are not Shoal                                                              |
| Stages           | Four stages, each playable on its own. See Stages                                                                                                                                         |
| Shore distance   | Built in Rust in the terrain worker, with the water map. See Shore distance                                                                                                               |
| Zones            | No zone map. Rules select on depth and shore distance with `{ from, to }` selectors. Shallows, shelf and open water are names for common ranges                                     |
| Sea biomes       | Under water has its own biomes, picked by temperature and zone. They own the bed surface, scatter and creatures under the water. See Sea biomes                            |
| New habitats     | `bed` in Stage 1 for crabs. Orcas keep the water habitat and come up to the surface from it. See Surface                                                                                 |
| 3D movement      | Water creatures get pitch, limited per preset. Player distance in modes is 3D for water creatures                                                                                       |
| Swim driver      | A `swim` driver next to `clips`. Clips stay optional, for actions such as a bite                                                                                                         |
| School fish      | Drawn with a shader wave and no skeleton. Spine and fin weights are painted in Blender as vertex colours                                                                                  |
| Schools          | One object with members in flat arrays, not creatures. Own budget, apart from lone creatures. Starting number: 1,000 members                                                                |
| Health           | One health model for creatures and the player. Damage has a source, so a creature knows who hurt it                                                                                      |
| Death            | No death clip. A dead creature rolls belly up, its body goes limp and it sinks or floats. It despawns after a time or when far away. See Death                                          |
| Out of the water | Each preset says what a stranded creature does: flail, hold a pose, or play a clip. See Out of the water                                                                                 |
| Attacks          | An attack plays an action clip, such as `bite`. Damage lands at a set time into the clip                                                                                                  |
| Shadows          | Water creatures cast no shadows. Caustics carry the light under water                                                                                                                     |
| Schools go down  | A hunted or speared school loses members. It refills slowly while the player is away                                                                                                      |
| Inventory        | A backpack with slots on its image, weight limits, stacks, using, dropping into the world and picking up. No crafting or trade. The data is apart from how it is drawn. See Inventory         |
| Spear            | A thrust first: a short reach hit test against creatures, on land or under water. Throwing comes later                                                                                   |
| Saving           | Spawned creatures are not saved, as in Sinew. The inventory is not saved. It lives in memory for one play session                                                                         |

---

## Shore distance

Metres from a water texel to the nearest dry ground. It is worked out in Rust in the terrain worker, next to the water map, and lives in the water map as one more value.

- **Capped.** Distances stop at a cap, for example 256 m. Past it, everything is open water. The cap keeps the work per chunk small.
- **Apron.** Land in the next chunk counts, so the worker reads coverage a cap's width past the chunk's edge. Terrain is made from the seed, so the worker can work out a neighbour's ground without waiting for it.
- **Two passes.** A chamfer distance pass forward and back over the grid. At 8 m texels this is a small grid.
- **Edits.** Sculpting or the water brush rebuild the water map, and the distance with it.

**Why not the GPU.** Habitat checks and spawn planning run on the CPU. A GPU distance field would need a readback to be any use to them. Start in Rust, measure, and move it only if the worker time shows it.

---

## Zones

Depth and shore distance describe the sea well enough. The default continent has a shelf 6 m deep at its edge and an ocean floor 45 m down, so the zones follow those shapes:

| Zone       | Depth          | Shore distance  | Lives there                              |
| ---------- | -------------- | --------------- | ---------------------------------------- |
| Shallows   | 0 – 2 m        | 0 – 20 m        | Guppies, minnows, crabs, seagrass        |
| Shelf      | 2 – 6 m        | To the shelf edge | Sardines, sharks, kelp, coral          |
| Open water | 6 m +          | Past the shelf  | Tuna, sardines, sharks, orcas, jellyfish |

## Sea biomes

Land biomes are picked by temperature and moisture. Moisture means nothing under water, and a land biome on the coast should not decide what grows 30 m down. So under water gets its own biomes, in `ClimateConfig.sea` (`biomes/WaterBiomes.ts`).

- **Picked by temperature and zone.** Temperature uses the land's bands, so a cold coast has a cold sea. Zones take the place of moisture: `sea.cells[temperatureBand][zone]` names the sea biome.
- **Zones.** A zone is a water type with optional `depth`, `shore` and `shallows` selectors, and an optional `shallowsKind`. Its weight is the product of them. Where zones overlap, they share the bed by those weights, so the zones should cover all water between them.
- **Lakes.** A zone with `waterType: 'lake'` is the lake bed, so lakes get their own biome. A lagoon, which is part ocean and part lake, blends the two.
- **What a sea biome owns.** The bed surface (`layers`, with the same rules as land layers), scatter and creatures. It does not shape the ground. The continent and the land biomes still do that.
- **The waterline.** Land biome rules keep the edge of the water, such as reeds with `underwater: true`. Over `sea.handover` (0.3 to 1.5 m of water) the sea biomes take the bed over from the land layers and the beach.
- **Shallows.** `continent.shallows` lists up to four kinds of shallow coast, each a noise field over the coast. Where one is high, the bed slopes down over its `rise` to its `depth` and stays there out to its `reach`, over gentle hills, before falling away to the shelf over its `falloff`. Its `inland` lowers the land behind the beach toward the sea, for a wide flat beach. Where kinds overlap they blend. The `shallows` selector reads their weight over every kind, 0 to 1. `shallowsKind` weights a zone by one kind.
- **Blending.** Sea biomes blend across temperature cuts and zone overlaps, the same as land biomes.
- **Rare things.** Scatter's `noise` selector makes patches. A narrow band with a low density makes rare outcrops.
- **Materials.** Sea layers share the climate's eight splat channels. The default climate's land and coast fill all eight, so its sea reuses their sand, rock and leaf litter.

The default zones:

| Zone     | Water | Depth     |
| -------- | ----- | --------- |
| Shallows | Ocean | 0 – 3 m   |
| Shelf    | Ocean | 2 – 20 m  |
| Slope    | Ocean | 16 – 35 m |
| Open     | Ocean | 28 m +    |
| Lake     | Lake  | Any       |
| Rock pools | Ocean | 0 – 20 m, along the rock pools shallows, taken from the shallows and shelf zones from the waterline |
| Strand   | Ocean | 0 – 20 m, along the strand shallows, likewise |

| Sea biome       | Temperature | Zone     | Bed                 | Grows                           | Lives there |
| --------------- | ----------- | -------- | ------------------- | ------------------------------- | ----------- |
| Seagrass meadow | Any         | Shallows | Sand                | Seagrass, pebbles               | Crabs       |
| Kelp forest     | Cold, mild  | Shelf    | Sand, rock patches  | Sugar, giant, boa and bull kelp |             |
| Coral reef      | Warm        | Shelf    | Sand, reef rock     | Seagrass, rare rock outcrops    |             |
| Sand flats      | Any         | Slope    | Sand                | Little                          | Tuna, jellyfish |
| Open ocean      | Any         | Open     | Sand                | Nothing                         | Tuna, jellyfish |
| Lake bed        | Any         | Lake     | Leaf litter, stones | Pondweed, weed                  | Trout, minnows, crabs |
| Rock pools      | Any         | Rock pools | Sand over hills that crest as sandbars | Round stones, rare boulders, seagrass; kelp in a cool sea | Crabs, sardines |
| Strand          | Any         | Strand   | Sand on one long, even slope, a wide flat beach | A few pebbles | Crabs, sardines |

The arid climate has a warm sea throughout: coral on every shelf. Coral models do not exist yet; the reef grows rock outcrops until they do.

Scatter rules in a sea biome use the same shapes as land rules. Every one grows under water, so it has no `underwater` flag:

```ts
{
  name: 'kelp-forest',
  layers: [{ material: 'aerial_beach_01' }, { material: 'aerial_rocks_01', noise: { ... } }],
  scatter: [{ layer: 'kelp_01', density: 0.45, shore: [{ from: 15, to: 30 }, { from: 220, to: 180 }] }],
  creatures: [{ creature: 'sardine', density: 0.2 }],
}
```

The creature's own habitat still decides where it may move.

**Where it runs.** In Rust, `SeaResolver` (`sea.rs`) turns the water at a point into sea biome weights. The splat reads the chunk's water and shore distance, so the worker builds the water map first, and a water edit rebuilds the splat. Scatter weighs sea rules by the same weights. The far map sees only the ocean, from the coast out. Spawning plans sea biome creatures like land ones, and reads their weights through `BiomeProbe.probeSea`, without the handover's fade, since the creature's habitat decides how shallow it lives. `showSeaBiomes()` prints the weights at the player.

**Later.** Creatures that keep to a scatter asset, such as fish that stay in the kelp.

---

## Habitats

### Water

The water habitat gets `depth` and `shore` selectors. The swim band can be measured from the bed or from the surface, so a ray keeps near the bed and a jellyfish near the top. The surface it is measured from is the troughs of the sea, about half its significant wave height under the rest level, so a creature stays under the waves when the sea is rough. Where the water is too shallow for that, the troughs take only what room there is, and rough water never strands a creature.

### Bed

For crabs. The creature walks the bed, tilts with its slope, and keeps under a depth of water, from a centimetre or two down to about 8 m. Dry ground strands it, unless the habitat's `land` lets it walk there too, on ground under a slope limit; the waterline's last 10 cm counts as land. Crabs walk on land and prefer the water: Wander's `prefer` makes that share of their points ones in the water, and their home in the shallows draws them back. Crabs use clips only. Foot planting is kept for big or complex animals. Lakes and sea both work.

### Surface

For orcas breathing and doing surface actions. Surface is not a habitat of its own: a water creature keeps its water habitat, and while it is up its movement holds its pivot a set depth under the surface in place of its swim band (`MovementSystem.surfaceDepth`). Within 80 m of the player it takes a GPU water probe (32 points, a few frames late) while it breathes or does a leap, spy hop or tail slap (`MovementSystem.wantWaves`), and once up it rides the swell closely, not at its climb speed. Further out it uses the rest level. Back down, it swims to its band at its climb speed; it falls only from above the water.

**Breathing.** A preset's `breath` brings it up every so often, unless it is hunting, fleeing or stranded; one that starts to on the way up turns back down. Up, it blows its breaths, an orca one, then dives. A blow throws up a spout from the sea spray's pool, which keeps its last particles for blows, and plays `ocean-breath`.

**Foam.** Within 60 m of the player, a swimmer churns foam (`SurfaceChurn`) where its nose, middle or tail is within its body radius (an eighth of its length) of the surface. Foam grows with the square of how fast each point moves, so a cruise along the top leaves a light lace and a breach a thick patch. The water shows it over the crest foam (see renderer.md, Surface foam).

### Out of the water

A water creature on land is stranded. Today it stands still. In Shoal each preset says what it does, and how fast it loses health:

```ts
stranded: { act: 'flail', damage: 10 } // health a second
```

| Act     | What it does                                                                          | Used by           |
| ------- | ------------------------------------------------------------------------------------- | ----------------- |
| `flail` | Rolls onto its side and the swim driver bends the body in fast, uneven bursts         | Fish, sharks      |
| `pose`  | Holds its current pose, still                                                         | Orcas, jellyfish  |
| `clip`  | Plays a named clip                                                                    | Any with one      |

When health runs out, it dies. A fish thrown on land by the spear does the same.

---

## Swimming

A fish swims with a wave that travels down its body:

- **Amplitude envelope.** The head hardly moves and the tail moves most. Eels bend along the whole body, trout along the rear half, tuna only at the tail.
- **The wave travels** from head to tail, a little faster than the fish swims.
- **Speed changes the frequency.** The tail amplitude stays near 0.2 of the body length.
- **Accumulate the phase** each frame (`phase += frequency * dt`). A phase from `frequency * time` jumps when the speed changes.

### Gaits

| Gait            | What it looks like                                                             |
| --------------- | ------------------------------------------------------------------------------ |
| Hover           | Body almost still. Small tail corrections                                      |
| Cruise          | A steady travelling wave                                                       |
| Burst and coast | A few strong tail beats, then a glide with a straight body. The default cruise |
| Turn            | The whole spine curves into the turn. A bend, not an oscillation               |
| Escape          | The body snaps into a C, then springs out, in about 50 ms                      |

Orcas use the same controller with the wave turned 90°, so the body moves up and down.

### The swim driver

A locomotion driver, the seam Sinew left for it. It reads the movement values (speed, turn rate, climb) and outputs wave values: frequency, amplitude, envelope and spine curve. Modes do not change.

- **Bones.** Tuna, trout, guppies, sharks and orcas. A chain layer in the pose pipeline's procedural slot bends the spine bones. Clips still play over it.
- **Shader.** Sardines and minnows. The vertex shader bends the body by the chain layer's rule, so a shader fish and a bone fish of one shape swim alike. Where a vertex lies along the body comes from its Z, so no spine weight is painted. `COLOR_0.r` is an optional fin mask: masked vertices also turn about the body's long axis, so a tail fin swishes and a side fin flaps. Each instance sends its phase, amplitude and curve. No skeleton, no CPU pose.

The chain layer serves tails and snakes in the land doc.

---

## Schools

A school is one object. It owns a home (as in Sinew) and its members' positions, headings and speeds in flat arrays. Neighbours come from a small spatial grid rebuilt each frame.

A school is not a creature, and its members are not objects. What the two share is behaviour, so each piece is an interface that a creature answers for itself and a school answers per member index:

| Interface    | What it answers                                         | Used by                            |
| ------------ | ------------------------------------------------------- | ---------------------------------- |
| Swim source  | Phase, amplitude and curve for the wave                 | Chain layer, shader swim           |
| Damageable   | Health, damage with a source, death                     | Spear, predators, stranding        |
| Hit target   | A reach test along a ray, returning what it hit         | Spear                              |
| Threat       | Its position and how much it frightens                  | The threat query                   |
| Prey         | Its position and kind, to be picked and chased          | Hunt mode                          |

The habitat sample and the threat query are shared functions, not interfaces. A school calls them per grid cell, a creature for itself.

Each member steers by:

- **Separation.** Keep a spacing from near neighbours.
- **Alignment.** Turn toward the heading of near neighbours.
- **Cohesion.** Move toward the middle of near neighbours.
- **Home.** Move toward the school's home.
- **Habitat.** Stay inside the habitat. Cache the water sample per grid cell.
- **Threat.** Turn away from the player or a predator.

Splitting round a threat comes from each member fleeing on its own, and `regroup` draws the parts back together. Stage 4 adds these. Each is a steering setting a preset may leave out:

- **Rest.** While the home rests, members slow to `restSpeed`, so the school loiters instead of circling the home.
- **Variety.** Each member has its own `pace` and a slowly turning `wander`, so members do not all move alike.
- **Fear wave.** A member takes part of the fear of its frightened neighbours, less at each step, so a turn runs across the whole school before the threat reaches its far side.
- **Bait ball.** A school that has evaded for long enough in a short window balls up where it is. Its home holds there with a stronger pull, spacing shrinks, a stronger `regroup` pulls every member to the middle, and the school rises to the top of its band. Members dodge a hunter with a weaker push and pass no fear on, so the ball stays where the hunt started rather than fleeing out of sight. It goes back to cruising once the pressure ends.

The school stays one shoal by pulls to its whole middle (`regroup`), not by stronger cohesion or a mill. Both of those act on near neighbours only, and break a school into separate balls.

### Losing members

A member hit by a spear or bitten by a predator dies. The school gets smaller. A school below its size refills slowly while the player is more than a set distance away, so a reef is not emptied for good.

---

## Health and death

One health model serves creatures and the player.

- **Health.** A number and a maximum, per creature. Presets set the maximum.
- **Damage.** An amount and a source: the player, a creature, the world (stranding, a fall).
- **Reaction.** A hurt creature switches to its flee locomotion set or fights back, by preset. A shark that is speared may turn on the player.
- **Death.** See Death.
- **Despawn.** A body despawns after a time, or when the player is far away.
- **Blood.** A preset's `bleed` gives a creature a cloud of blood from each wound a creature or the player deals. Below `bleed.below` of its health it keeps bleeding smaller clouds, and once dead of its wounds it bleeds on until its body is gone. Stranding draws no blood. The cloud is the `blood` particle effect in `src/core/effects/ParticleEffects.ts`.

### Death

No death clip. Death is procedural, so every creature gets it for free:

- **Belly up.** The body rolls over across a second or two.
- **Limp.** The swim driver's wave fades to nothing and the spine relaxes to a slight curl. School fish do the same in the shader.
- **Drift.** The body sinks, floats to the surface or stays where it died, by preset, and sways a little with the water unless it rests on the bed. A jellyfish stays. A floating body rides with its pivot `death.floatDepth` under the surface, so an orca lies low with its belly just showing, and near the player it rides the waves.
- **On land.** A fish lies on its side, its pivot lifted off the ground by about half its thickness, so a small one is not lost in the terrain's displacement.
- **Caught.** It can be picked up if the preset says it can be caught.

Clip creatures do not roll. A preset's `death.clip` plays once and holds its last frame, as the crab's `death` does; without one the creature holds the pose it died in.

### Hurting the player

The player already has health, and low health already dazes the audio.

- **Jellyfish** sting on contact. A small hit, with a short cooldown.
- **Sharks** bite. They hunt in runs: swim out to a spot, sweep round to face the prey, charge and bite, then pick a new spot.

### Attacks

An attack is an action clip played over the swim driver, such as `bite` with the mouth opening. The preset sets the damage and when it lands:

```ts
attack: { meaning: 'bite', reach: 1.5, damage: 30, hitAt: 0.25, cooldown: 3 }
```

Damage lands `hitAt` seconds into the clip if the target is still inside `reach`. The same shape serves predators biting prey.

Creature damage lowers the player's health. At zero the player dies and the game ends, through the existing game over flow (`InGame.tsx`, `GameOverMenu.tsx`). Shoal adds nothing there.

---

## Predators and prey

A small food chain, not a full ecology.

- **Threats.** Every creature can ask "what threats are near me?". The player and predators answer. Prey reacts to both the same way. The query is shared, so lions and gazelles in the land doc use it too.
- **Hunt.** A new mode for predators. It picks a near school and makes runs at it from fresh spots around it. A run that reaches a member kills it. A flee or a group's travel aims at a point ahead and does not brake for it, so a creature that glides still reaches its speed.
- **Sharks** hunt sardines and tuna, and may hunt the player.
- **Prey out of reach.** A hunter picks and keeps prey only inside its habitat. A swimmer takes only prey no more than 1.5 m above the surface, so the player is safe on the shore or on a rock, and no more than 2 m under its band. A hunt's `dive` takes it that many metres under its band while it hunts: orcas dive 30 m after tuna that swim deeper than they cruise. Prey that leaves ends the hunt.
- **Climbing while it hunts.** A hunter changes height as steeply as its `pitch` allows at its speed, past its calm `climbSpeed`, so it can follow prey up and down.
- **Orcas** hunt tuna and sharks.
- **Sharks** flee orcas once one is within about 15 m. Their evade sets `player: false`, so it flees predators only and the shark still hunts the player. A shark bursts away at 15 m/s and tires within about 8 s; orcas run at 13 m/s with far more stamina and chase out to 100 m, so a pod wears a shark down.
- **Stamina.** A preset's `stamina` sets the speed it can keep up for ever (`easy`), how long it lasts flat out (`sprint`) and how long it takes to recover. Above `easy` it tires, the faster the quicker; as it tires its top speed falls to `easy`. Sharks sprint and tire; orcas last.
- **Fleeing up or down.** A fleeing swimmer heads for the depth furthest from the threat, or with the evade's `surface` chance for the surface. Tuna flee up half the time, so a hunt can be seen from above.
- **Group hunts.** A hunt's `pack` makes its group hunt together, as tuna and orcas do. No member starts a hunt alone until the group's mean fullness is under half. The group is then hungry until it is 85% full on average. While hungry, each member hunts any prey it finds, with no rest between hunts, and the group neither plays nor visits the player. The one that picks prey calls every member within `pack` metres, and they run from sides spread round the prey. A hunt stops once the group is fed. While it is on, the group's home follows the hunters, so a member that drops out rejoins them. One out of reach of the pack does not hunt until it is back with it. While the group is fed, a hungry member may snatch prey within 10 m with one run and come straight back. Hunters with no group hunt alone by their own hunger.
- **Bodies are food.** A preset's `food` is how many bites its body makes, the kill's included; left out, 1. Each bite fills the hunter by that share of the meal its kind makes. The killer feeds on the body it killed, and any other hunter of that kind, its pack mates first, comes to feed on it too: it circles the body and bites as it passes. A hunter that is full leaves it. The last bite, or the despawn timer, takes the body away. Tuna make 2 bites and sharks 6.

---

## Spear and inventory

The first player tool. Stage 3.

### Inventory

The player wears a backpack. Press **I** to open it. The pack's image shows open, with its slots on it. The mouse is free, and the game does not pause.

- **Closing.** The close button, a click behind the pack and **I** close it and lock the mouse again. Escape and gamepad B close it and leave the mouse free. The next click on the game locks it.
- **Packs.** A pack names its image, where each slot sits on it, and the weight it lets the player carry. Packs can place slots anywhere on the image. The first pack is the small pack: six slots in a 3 by 2 grid, and 10 kg. The player can later change packs.
- **Weight.** The player carries 20 kg with no pack, and the pack adds to it. Clothes can add to it later. Past the limit the player is overweight: they move at half speed and cannot sprint. Nothing refuses an item for its weight.
- **Stacks.** Each item has a stack size. Stacks of one item merge up to it, in any pack.
- **Items.** Each item is defined in a library: a name, an icon, a weight, a stack size, a use and a model. An icon is a hand-made image under `ui/inventory-items` in the shared assets, and a pack image is under `ui`. An image can have more pixels than it is drawn with. The UI scales it down with mipmaps, so high-density screens show it sharp.
- **Using.** An item with a use, such as food, has an effect on the player. Highlight it and press **E**. Using takes one from the stack.
- **Moving.** Slots pick up and place, through the UI's carry. A click picks a stack up, and a click on a slot puts it down. The right button takes half or puts one.
- **Dropping.** Put a carried stack down off the slots, or highlight it and press **Q**. An item with a model lands on the ground in front of the player, at a random turn. It has no physics and stays where it lands. An item with no model cannot be dropped.
  - A model is a plain shape (the apple's sphere) or a loaded model: the scatter instance or the creature the item came from. A loaded model lies on its side, so it does not look planted or alive, and a skinned one holds its rest pose.
- **Taking.** Look at something within 2.5 m that the player can take. A prompt names it, such as "E Pick Cardinal flower". Press **E** (gamepad X). Three kinds of thing can be taken:
  - A dropped item.
  - A scatter instance the player takes whole: plants such as the cardinal flower now, and rocks and other things later. A harvest table maps its scatter layer to the item it gives. Scatter has no collider, so the view goes through it. Each instance counts as an upright column from its base to its model's top, at its scale, and the column the view passes closest within 20 cm wins.
  - A dead creature the player takes whole, such as a trout. A second table maps its template to the item.
- **Keeping what is taken.** The same rule for everything, and a line such as "+1 Trout" shows. The stack goes into the selected quick slot when it is empty and last held that item, so a thrown spear picked up comes back to hand. Then onto stacks of the same item, in the pack and the quick slots, then into the empty quick slots, then the pack's empty slots. Only what does not fit opens the pack with it carried, so the player places it. A stack that has no room when the pack closes drops again.
- **Taken scatter does not come back.** The level's saved picks belong to the editor, so the game keeps its own list for the play session. The terrain forgets a chunk's picks when the chunk streams out, so the list adds them back as the chunk loads again. A new game puts them all back.
- **Later.** Extracting: using a tool on a body or a scatter instance to get something from it, and leaving it in the world.
- **Quick slots.** Four more slots, in a row under the pack. They hold items as the pack does, and count to the weight. Pickups fill them before the pack. The player fills them in the open pack: by pick and place, or by highlighting a stack and pressing its number. Clothes can add quick slots later.
- **Quick bar.** The quick slots show on the HUD above the bars, always, the empty ones faint, so a slot keeps its place and its key. One slot is selected, empty or not. The mouse wheel steps the selection, as the D-pad does, without using the slot. Q drops the selected slot's stack, as it does in the open pack. The selected slot's item is held when it can be: selecting another slot puts the held item away.
  - Keyboard: **1–4** select a slot and use it at once, as **E** does in the open pack. **E** keeps its own job: world-panel buttons and picking up.
  - Gamepad: D-pad left and right move the selection, round the end. D-pad up uses the selected slot. The bar shows the number keys only while the keyboard plays.
  - A used slot flashes. The slot hides its item when the last one is used.
- **A new game** starts with the small pack, two apples and a sandwich, and two spears in the first quick slot. An apple adds 10 hunger, a sandwich 30. An apple drops as a red sphere, a sandwich as a white box.
- **Taken items.** A cardinal flower adds 10 health. A trout or a crab adds 6 hunger, and a sardine or a minnow 3, eaten raw until there is cooking. Minnows share the sardine's icon and model.

No crafting or trading yet. The spear goes in a quick slot: using its slot arms or disarms it. The land and air docs, and later gameplay, build on this.

**Files.** `src/core/inventory`: `Inventory.ts` (the data), `Items.ts` and `Packs.ts` (the libraries), `InventoryView.ts` (the open pack), `QuickBar.ts` (the HUD's quick bar), `Harvest.ts` (what scatter and bodies give, and the session's taken scatter), `WorldItems.ts` (dropped items) and `InventoryArt.ts` (the icons and pack images).

### Ready for VR

A WebXR headset session shows only what the renderer draws. Page elements do not show in the headset. So:

- **The inventory is plain data** in TypeScript: the pack and the stack in each slot. It knows nothing about how it is drawn.
- **Stage 3 draws it with the UI framework**, as the open pack in a modal. This is quick and fits the rest of the UI.
- **A VR port draws the same data in the world**, for example on a wrist or a belt, through the renderer. The data does not change.

The view model follows the same rule: a held object in the scene, attached to the camera. In VR it attaches to a hand instead.

Inventory is not a CPU or GPU question. The data is tiny and lives on the CPU either way. The question is only whether its view is a page element or something the renderer draws.

### Spear

The spear is an item with a model. The player carries spears in a stack, and a new game starts with two in the first quick slot.

**Held items.** An item with a `held` definition is held, not used: selecting its quick slot holds it, and using the slot again puts it away or holds it again. Selecting another slot, empty or not, puts it away. A held slot that empties stays held, so the same item put back comes up again. A new game starts with it put away. The held item is drawn in front of the camera with no hands, so any item can be held the same way.

- **Poses.** Each held item names poses in the eye's space: `rest` standing still, `tuck` moving fast, and one per action, such as `thrust` and `aim`. Code blends them: it tucks the item in as the player speeds up, bobs it with each step, sways it a little at rest, and blends to an action's pose. No clips, so the model can be static.
- **Raising.** A new item comes up from below the view. The thrust keeps the grip and the butt below the view. Switching lowers the old one first. The personal assistant lowers it while open. It casts no shadow.
- **Model.** The item's model, its origin at the grip and pointing along −Z. A bone or node named `tip` marks the tip. A model not loaded yet shows its `standIn` shape, here a long box.

**Thrust.** Click, or the right trigger. The spear draws back, reaches out fast, holds at full reach, and comes back, and the next thrust waits a second. While it reaches out, the stroke of the tip since the last frame is tested against creatures and school members. It hits the first it meets, once a thrust. A hit stops the thrust for a moment and kicks the view down, and it springs back.

- **Hitting the body.** A lone creature is tested against its skeleton: a capsule per bone, round the vertices that bone drives most, built once per model and posed each frame. A sphere round its pivot rules it out first. A school member is a small sphere. A thrust counts as the player moving, so it startles fish that startle at movement.

**Throw.** Hold the right button, or the left trigger, to lift the spear over the shoulder. Let go once it is up to throw it, or sooner to lower it. The throw aims for a point in the centre of the screen, 20 m out. After a steady second, the aim starts to wander: a ring in the centre of the screen grows, the view wobbles, and the throw lands at a random point within the ring. One spear leaves the stack, and the next comes up.

- **Flight.** It falls under gravity in air, and slows and sinks in water. It strikes the first creature its tip meets, then falls short. Where its tip meets the ground or a collider, such as a trunk, it sticks in, and stays there as an item to pick up again. A catch falls to the ground below. A spear that flies 30 seconds lies on the ground under it.

**Damage and catch.** A thrust deals 35 and a throw 60, with the player as the source, so a hurt creature flees. A small fish a blow kills is kept: one a thrust kills goes in the inventory, and one a throw kills lands beside the spear. The body table gives the item: a trout, a crab, a sardine or a minnow. A large creature takes several blows, and its body stays to take.

**Files.** `src/core/routing/player`: `PlayerTools.ts` (arming, the thrust, the throw, the aim ring and the wobble), `HeldItem.ts` (the held item and its poses), `SpearAction.ts` (the spear's timing), `SpearHit.ts` (the stroke's hit test) and `ThrownSpears.ts` (spears in flight). `src/core/inventory/ItemModels.ts` builds the models to hold and throw.

---

## Orcas (Stage 4)

- **Pod.** A creature group of 3 to 6 that travels together in the `roam` mode, as tuna do. Each orca is a bone creature, so it keeps look-at and clips. Each is drawn at its own size, and keeps a body length or so from the others. Roam's `follow` makes each follow a mate ahead of it, so a turn passes back through the pod. Roam's `maxSpeed` holds the pod to 4.5 m/s as it keeps together, so only a hunt's runs reach its 13 m/s sprint. While the home rests, roam's `rest` keeps the pod milling round it together, so no orca wanders off alone.
- **Where.** Shelf, slope and open ocean, in water 4 m deep or more, so pods spawn and travel close to shore as well as far out. A new pod spawns at least 600 m from every other (the habitat's `groupSpacing`).
- **Stroke.** The swim driver with a `vertical` chain, so the flukes beat up and down.
- **Looking.** Sinew's look-at turns the head toward the player, with small yaw and pitch limits, since an orca has little neck. The look-at bone is the head. Look-at runs after the chain layer, so the head turns from where the swimming body puts it.
- **Breathing.** They rise to the surface, blow and dive. The blow is code: a spout and a sound at the surface, no clip. See Surface.
- **Hunting.** They hunt tuna and sharks. They hunt the player only when starving and very close, through a small appetite.

### Surface actions

Leaps, spy hops and tail slaps are code, not clips. Each takes over the orca's pitch, surface depth, speed and stroke for a few seconds, then hands them back.

- **Leap.** A ballistic arc out of the water and back. It drops to about 5 m, speeds up, angles up and clears the surface by 2 to 3 m. In the air it holds its heading and pitches along the arc, past its swimming pitch limit. Breaching and re-entry churn foam through `SurfaceChurn`, and each throws a sea spray burst. A travelling orca leaps now and then at random. Some leaps breach near straight up: the nose stays up as it rises, and it tips over to fall back on its side.
- **Spy hop.** It stops, stands nose up with its head out of the water and pumps its tail to hold itself there, bobbing and rocking with each beat. It plays its swim clip throughout, so its mouth stays shut and its fins in. It turns slowly to look round, then sinks back. It needs about 5 m of water, so near shore it does without.
- **Tail slap.** At the surface it tips nose down, lifts its flukes and brings them down hard, with a spray burst and a slap. It slaps in play, and now and then while it keeps with its pod.

An action takes the body through `MovementSystem.perform`, and the modes get it back when the action ends. It sets the swim driver's `strokeGain`, `bend` and `beat`. The orca's spine flops through all of them: behind its pivot, four points on springs (`ChainFlop`) each follow the one in front late, so a pitch, turn, roll or bend reaches the tail last and the tail swings on past it. The turns are the body's own, so a roll onto its side twists the tail after it. The preset's `swim.flop` sets how late each point follows (`delay`) and how far it swings past (`bounce`). The chain layer bends and twists the bones by them (`setChainFlop`). Its splashes go to `onSplash`, which throws the `splash` particle effect and a body splash sound. Files: `src/core/creatures/actions` (`Leap.ts`, `SpyHop.ts`, `TailSlap.ts`), `modes/Play.ts` and `modes/Inspect.ts`.

### Curiosity

Each orca has a curiosity, 0 to 1. It rises while the orca is calm and not hunting, over a couple of minutes, toward a level of its own picked as it spawns between 0.3 and 1, higher for a small one. A visit leaves a fifth of it, and it stays there for 4 to 7 minutes before it rises again. Fright takes it all. A pod visits as one: once the pod's average curiosity is 0.5 or more, the first orca to find a still player near brings every calm mate near along. Alone, an orca's own curiosity decides. It lives in the Inspect mode, `modes/Inspect.ts`.

### Inspect

A new mode. It outscores play and roam, and loses to hunt, evade and an alarm. A curious orca comes to a player within 40 m who has moved under 2 m/s for a second. A visit lasts 20 to 30 s, then it goes back to its pod. It ends early if the player goes past 60 m, or the orca takes fright or starts to hunt. Through a visit it mixes:

- **Circling** at 10 to 15 m, turning back where its way round leaves its habitat.
- **Hanging** a body length or two off, three-quarters on so its head turns to the player, drifting a little.
- **Spy hopping** toward the player, when they are above the water.
- **Opening its mouth**: half its hangs, it plays `bite` once, with no attack.

Look-at turns its head to the player, with its limits raised to 0.5 rad of yaw and 0.35 of pitch. The rest of the pod keeps to its home.

### Play

A new mode. A calm, fed orca plays for 20 to 40 s, and pod mates near it join by chance. It keeps within 30 m of its home, and swims back before it plays on. It waits a few minutes before it plays again. Through play it mixes:

- **Leaps**, one, or two or three in a row.
- **Following** something near, on its tail or beside it: a pod mate, a player swimming at the surface, a jellyfish or a school, which it noses at and does not bite.
- **Tail slaps**, one or a few in a row.

### Hurt

A preset's `retaliate` gives a hurt creature a chance to turn on what hurt it in place of fleeing. It hunts that one whatever its hunger. A pack hunter calls its group in, so a pod turns on the player together; a lone hunter's kind does not join, so spearing a shark sets only that shark on the player. Below a share of its health it always flees. Orcas and sharks turn on the player.

---

## Spawning

Once a group exists, it stays until it dies. It keeps moving while the player is away. A place that loses its animals slowly gets new ones, and rare animals stay rare.

- **Rules in sea biomes**, with depth and shore selectors. See Sea biomes.
- **Schools.** A rule's `school` field gives a member count. School rules use the school budget.
- **Records.** A group is a record: its rule, its home, and the members still alive. The population owns every record, not the chunk that planned it. A chunk plans its records from the seed the first time it comes within the sim radius, so the same seed gives the same starting groups and ids.
- **Actors are a view.** A record's creatures or school spawn when its home comes within the habitat's spawn radius, and despawn once its home and every one of its creatures are past its despawn radius. The record stays. Under water the player sees tens of metres, so fish spawn at about 60 m and despawn at about 80 m. Orcas spawn at 250 m and despawn at 300 m, since the player sees them from the shore.
- **Homes keep moving.** A home rests and travels by turns (a rule's `settle` and `travel`), with no limit on how far it goes. When a member takes fright, its home moves clear of the threat, past where the members stop fleeing, then ends any rest and sets off away from it, so the group moves on and does not turn back past the threat. A home with no actors steps at the spawn check rate. Past the sim radius it is dormant and holds still.
- **Death is final.** A member that dies leaves its record. A record with no members left is removed, and that group is gone.
- **Slots refill.** Each group a chunk plans is a slot. When a slot's group dies, the slot waits a few minutes, then plans a new group in its chunk, out of the player's spawn radius. A group that travels away still holds its slot, so travel moves animals about without adding to them.
- **Rarity.** A rule's density is groups per hectare, and a chunk's slots come from it. A rare rule gives most chunks no slot at all, and refills only restore slots, so rare animals stay rare.
- **Placed creatures.** A creature placed in the level gets a home that moves as its template's first spawn rule in the climate says, and holds still without one. Placed creatures of one template within 15 m of each other share a home and move together. Placed schools drift as their preset says. Neither has a limit on how far it goes.
- **One owner.** Every change to a record goes through the population: plan, move, lose a member, remove. In single player the game owns it. With a server, the server owns it and players apply its changes.
- **Finding prey.** The population answers the nearest record of a creature, live or not, for predators that explore for a school.
- **No popping.** Spawn outside the fog edge, unless the player moves fast.

---

## In the editor

Every new creature can be placed in the editor, the same as Sinew's creatures. Where you put it is its home.

- **Schools** are placed as one asset with a member count and a spread. In the editor they hold in place and wave, so you can see them.
- **Bed creatures** snap to the bed under the water, not to the water surface.

Each creature's ticket includes its placement.

### Debug views and commands

- A debug view of shore distance.
- A debug view of sea biome weights.
- Console commands for schools: list them, go to the nearest, show member count and state. They join `showCreatureSpawns()` and `goToCreature()`.
- `watchCreatures(kind)` opens a panel on the nearest group of that kind: each member's mode, action, play, fullness, hunt, breath, health, speed, depth and distances, refreshed five times a second. A school kind shows the nearest school as a whole, as its members are too many for a row each. A member's curiosity shows as its share and level, its rest after a visit, or its visit's turn and time left. A pod also shows its average curiosity. `watchedAct('leap' | 'slap' | 'spyhop' | 'play' | 'inspect', index)` makes a watched member do it now; `inspect` makes it all curiosity.

---

## Sound

Susurrus plays the sounds. Each stage lists the files to make when it is ready, and the sound manifest is matched to them.

| Stage | Sounds                                                                |
| ----- | --------------------------------------------------------------------- |
| 1     | Small splashes as fish break the surface near the player              |
| 2     | Flailing on land, a bite, a jellyfish sting, a body hitting the water |
| 3     | Spear thrust in air and under water, a hit, picking up a catch        |
| 4     | Orca calls, blows at the surface, leap and tail slap splashes         |

`CreatureSoundPlayer` plays them in 3D on the effects bus, for `CreatureSounds` on the movement system:

- **Surface splashes** (`fish-splash`). A fish whose pivot is within 0.3 m plus a quarter of its length of the surface and within 30 m of the player breaks it now and then, more often the faster it swims, and several times as it takes fright. A school tests one random member a step at a rate for all its members (`SurfaceSplash`).
- **Bodies hitting the water** (`body-splash-small`, `body-splash-big` from 1.5 m long). A swimmer dropped into the water, or a body falling onto it, faster than 2.5 m/s. The gain grows with the speed.
- **Blows** (`ocean-breath`), heard from the shore, and **calls**: a preset's `calls` plays its sound every so often, an orca's `orca-call` every 20 to 60 s. Both fade slowly with distance.
- **Bites** (`creature-bite`) where a hunt's blow lands, and **stings** (`jelly-sting`), the player jolting in a splash at the jellyfish. The player's pain grunt plays on top.
- **Flailing on land** is still to come.

Until their own files are made, these reuse the step splash and plunge files at other pitches.

`ItemSound`, in `PlayerSounds`, plays the bag and the spear on the player bus, in 2D: the bag opening and closing (`bag-open`, `bag-close`), taking an item, a scatter pick or a body from the world (`item-pick-up`), arming and putting away a held item (`equip`, `unequip`), the thrust's swing (`spear-thrust`), the throw (`spear-throw`) and a spear meeting a body (`spear-hit`). A thrown spear's hit plays where it struck, in 3D on the effects bus.

---

## Quality and performance

- **School fish have no CPU pose.** The shader waves them.
- **Bone fish** use Sinew's pose LOD.
- **Steering LOD.** Each member steers once an interval: every 33 ms within 15 m of the player, rising to every 100 ms at 40 m, and 100 ms for a school out of view. The members due are spread over the frames between, so the cost per frame stays even. A far school out of view moves as one point.
- **No shadows.** Water creatures cast no shadows.
- **Stats.** The perf panel counts schools, school members and members steered a frame, and shows steering time under `cpu · game`.

---

## Out of scope

- Land animals that swim, and birds that dive for fish.
- Ocean currents and tides. Jellyfish drift with the wind near the surface.
- Crafting, cooking and trading what the player catches.
- Light catching the flanks of school fish as they turn.
- Predators circling a school.
- Saving creature state, as in Sinew.
- Plants that react to creatures, such as kelp pushed aside by a fish.
- Multiplayer. Two players see the same spawns, but creatures move differently for each.
- The deep sea and anglerfish. The player runs out of air long before reaching it. A later milestone may explore it.

---

## Answered questions

- **Test assets.** Tuna, shark, sardine, minnow, crab, orca, trout, guppy and jellyfish. See Creatures.
- **School fish weights.** The spine comes from the model's Z. Only a fin mask is painted, in `COLOR_0.r`.
- **Guppies.** Lone bone fish that dart away to hide, not school fish. Sardines and minnows are the school fish.
- **Shore distance.** Needed. Rust first, in the terrain worker.
- **Schools go down.** Yes, by predators and the spear. They refill slowly while the player is away.
- **Player death.** The game ends, through the existing game over flow.
- **Inventory saving.** Not saved. In memory for one play session.
- **View model.** Held items are drawn alone, with no hands. The arms are the personal assistant's.
- **Trout.** Loners that hover in place, then move on. Tuna keep moving as a group.
- **Shadows.** Water creatures cast none.
- **Death.** No death clip. Belly up, limp and drifting.
- **Crabs.** Clips only, no foot planting.
- **Inventory and VR.** Data apart from its view, so a VR port draws it in the world.
- **Sea biomes.** Their own climate grid, by temperature and zone.
- **Breath.** The player already runs out of air under water.
- **Multiplayer.** Out of scope.

---

## TODOs

Each TODO is one GitHub ticket in the Shoal milestone. The order follows the dependencies. "Expect" is what is true when the ticket is done.

### Stage 1: place and swim

- [x] **1. 3D movement for water creatures**

  - Scope: pitch toward the climb, limited per preset. 3D player distance in Seek and Evade for water creatures.
  - Expect: a tuna tilts nose up as it climbs. A fish 20 m below a swimmer does not flee.

- [x] **2. Shore distance**

  - Scope: a capped distance to dry ground in the water map, built in Rust in the terrain worker with an apron. Rebuilt on edits. A debug view.
  - Expect: the debug view shows the distance rising from the coast. Worker time stays within budget.

- [x] **3. Depth and shore rules**

  - Scope: `depth` and `shore` selectors on the water habitat, on creature rules and on scatter rules. Swim bands from the bed or the surface. Spawn radius per habitat.
  - Expect: a fish stays over the depths its habitat allows. Trout only in lakes.

- [x] **4. Sea biomes**

  - Scope: sea biomes in the climate, picked by temperature and zone, with their own cell grid. Bed layers, scatter and creatures. Weights in the terrain worker, read by the biome probe. Lake beds by water type. A debug view.
  - Expect: a cold coast grows a kelp forest on the shelf, a warm coast a coral reef with rare coral heads, and the shallows seagrass. Lakes have weed beds.

- [x] **5. Swim driver**

  - Scope: the swim controller with phase, envelope, gaits and turn curve. The chain layer in the pose pipeline. The Hold mode. Tuna, trout and guppies.
  - Expect: tuna and trout swim with no swim clip, burst and coast, and curve into turns. A trout hovers in place, then moves on.

- [x] **6. Shader swim**

  - Scope: an instanced pass with no skeleton. Per-instance wave values. A painted fin mask. The sardine model, used by sardine and minnow presets at their own scales. A console command that lays out a test batch.
  - Expect: 1,000 fish draw in one call each model, each waving at its own phase.

- [x] **7. Schools**

  - Scope: the school object, flat member arrays, spatial grid, steering, habitat checks, the school budget, school spawn rules. Placing a school in the editor. Console commands.
  - Expect: sardines stream past and part round the player. Minnows school in the lake shallows. A placed school holds in place in the editor.

- [x] **8. Bed creatures and jellyfish**

  - Scope: the `bed` habitat. Crabs with clips. Jellyfish with a pulse clip and slow drift. Placing both in the editor.
  - Expect: crabs walk the bed of the sea and of a lake. Jellyfish drift and pulse.

- [x] **9. Spawning round the player, and homes that travel**

  - Scope: the population of group records, owned apart from chunks. Chunks plan records from the seed within the sim radius. Actors spawn and despawn as a view of a record. Homes keep moving with no actors, and go anywhere the habitat allows. Dead members stay dead, and a group with none left is removed. Slots refill after a delay, out of the player's spawn radius. A nearest group query for predators. Minnow density tuned for the lake. Console commands to find groups and hurry refills. See Spawning.
  - Expect: fish can be found in any large lake or along any coast within a minute or so of looking. A group of tuna lingers, then sets off and travels as one, and is still there when the player follows it. A group killed off is gone, and its slot refills later while the player is away.

### Stage 2: life and death

- [x] **10. Health and death**

  - Scope: health and damage with a source, shared with the player. Procedural death: belly up, limp, sink or float, despawn. The `stranded` preset rule: flail, pose or clip.
  - Expect: a fish dropped on the shore flails on its side and dies. A stranded crab stays still. A body rolls belly up, sinks or floats, and goes after a time.

- [x] **11. Threats and sharks**

  - Scope: the shared threat query. The hunt mode. Attacks as action clips with `hitAt`. The shark. Jellyfish stings. Schools lose members and refill.
  - Expect: a shark circles a school and kills members. A shark can bite the player. A jellyfish stings on contact.

- [x] **12. Stage 1 and 2 sounds**

  - Scope: the sounds for Stages 1 and 2. See Sound.
  - Expect: fish splash, flail, bite and sting with sound.

### Stage 3: spear and catch

- [x] **13. Basic inventory**

  - Scope: inventory data apart from its view. Backpacks with slots on their image and a carry weight. Overweight slows the player. An item library with stacks, uses and models. Use, drop and pick up. The open pack drawn with the UI framework. Starting items. Console commands.
  - Expect: the player opens the pack with I, eats an apple with E, drops the sandwich, and picks it up again into the pack.

- [x] **14. View model**

  - Scope: the player's arms, a skinned model at the eye with its own clips.
  - Expect: the arms raise the watch for the personal assistant.

- [x] **15. Spear**

  - Scope: held items in front of the camera, with code-driven poses. Arming and putting away from a quick slot. The thrust, its hit test against creatures and school members, damage, catching into the inventory. The throw: aim, spread, flight, landing and picking it up again. Spear sounds.
  - Expect: the player holds a spear in view and thrusts. The player spears a trout or a sardine and it goes in the inventory. A thrown spear lands and can be picked up. A long aim wanders. A speared shark turns away.

### Stage 4: orcas

- [x] **16. Orcas**

  - Scope: the `surface` habitat, the up and down wave, pods, look-at with small limits, breathing, hunting. Leaps, spy hops and tail slaps in code. Curiosity, Inspect and Play. Shallower water. `retaliate` for orcas and sharks. Orca sounds.
  - Expect: a pod swims near shore and far out, rises to breathe and leaps now and then. One or two of it come to look at a still player, hang there and spy hop, then leave and come back later. A fed pod plays: leaping, chasing each other and slapping their tails. A speared orca may turn on the player with its pod.

- [x] **17. School shapes**

  - Scope: resting, variety between members, the fear wave, and the bait ball under sustained pressure.
  - Expect: a resting school loiters as one shoal. A fright runs across the whole school at once. Sardines hunted by tuna or a shark ball up near the surface, then spread out again when the hunt ends.

- [x] **18. Steering LOD and stats**

  - Scope: steering rate by distance, far schools as one point, perf panel counts and time.
  - Expect: 1,000 members fit the frame budget, and the perf panel shows their cost.

### Stage 5: watershed

The TODOs are in [Watershed](./watershed.md).
