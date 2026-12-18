// The biomes under water, ocean and lake: their zones, beds, plants and creatures.
import { LAKE_WATER, OCEAN_WATER, SEA_SCUM, WaterTint } from '../Water';
import type {
  BiomeCreatures,
  NoiseSelector,
  SeaBiomeParams,
  SelectorBand,
  SeaConfig,
  SeaScatter,
  SeaZone,
} from './BiomeTypes';

// Fish in open water; the habitat keeps them off the bed. The home rests a
// while, then moves on, and the group travels with it.
export const TUNA: BiomeCreatures = {
  creature: 'tuna',
  density: 1,
  group: [8, 20],
  spread: 5,
  drift: 1,
  settle: [20, 60],
  travel: [30, 90],
};

// Lake fish, alone or in twos and threes. They hold a spot for a few
// minutes, then move on.
export const TROUT: BiomeCreatures = {
  creature: 'trout',
  density: 25,
  group: [1, 3],
  spread: 3,
  drift: 0.2,
  settle: [30, 40],
  travel: [20, 60],
};

// Sardines in schools, from the reef out to open water.
export const SARDINES: BiomeCreatures = {
  creature: 'sardine-school',
  density: 1.5,
  school: [50, 150],
  spread: 5,
};

// Mackerel in schools, from the reef out to open water.
export const MACKERELS: BiomeCreatures = {
  creature: 'mackerel-school',
  density: 1.5,
  school: [50, 150],
  spread: 10,
};

// Small shoals of sardines over the sandy shallows.
export const SARDINE_SHOALS: BiomeCreatures = {
  creature: 'sardine-shoal',
  density: 4,
  school: [15, 40],
  spread: 3,
};

// Minnows in small schools in the lake shallows.
export const MINNOWS: BiomeCreatures = {
  creature: 'minnow-school',
  density: 8,
  school: [20, 50],
  spread: 3,
};

// Crabs on the bed of the shallows and of lakes, alone or in twos and threes.
export const CRABS: BiomeCreatures = {
  creature: 'crab',
  density: 6,
  group: [1, 3],
  spread: 2,
};

// Jellyfish drifting at any depth past the shelf, alone or in blooms.
export const JELLYFISH: BiomeCreatures = {
  creature: 'jellyfish',
  density: 3,
  group: [1, 50],
  spread: 10,
  drift: 0.2,
};

// Lone great whites on the reef and in open water, rare and roaming.
export const GREAT_WHITES: BiomeCreatures = {
  creature: 'great-white-shark',
  density: 0.15,
  group: [1, 1],
  spread: 1,
  drift: 0.8,
  settle: [10, 20],
  travel: [60, 120],
};

// Lone whale sharks over the reef and in open water, rarer than great whites,
// cruising slowly. Deep enough water for an 11 m body.
export const WHALE_SHARKS: BiomeCreatures = {
  creature: 'whale-shark',
  density: 0.05,
  group: [1, 1],
  spread: 1,
  drift: 0.8,
  settle: [20, 40],
  travel: [60, 120],
  depth: { from: 6, to: 8 },
};

// Orca pods along the coast and out to open water, rare and far-ranging. The
// home travels at their cruising speed, so the pod keeps with it.
export const ORCAS: BiomeCreatures = {
  creature: 'orca',
  density: 0.04,
  group: [3, 6],
  spread: 12,
  drift: 2.8,
  settle: [20, 60],
  travel: [90, 180],
};

// Kinds of the continent's shallows, each with a sea zone and biome.
export const ROCK_POOLS = 'rock-pools';
export const STRAND = 'strand';

// Depth bands of the ocean, each handing over to the next across a few metres.
// The shelf reaches past the shelf edge onto the top of the slope, where the
// kelp still holds. Along the continent's shallows their own zones take over
// from both, from the waterline.
export const SEA_ZONES: SeaZone[] = [
  {
    name: 'shallows',
    waterType: OCEAN_WATER,
    depth: { from: 3, to: 2 },
    shallows: { from: 1, to: 0 },
  },
  {
    name: 'shelf',
    waterType: OCEAN_WATER,
    shallows: { from: 1, to: 0 },
    depth: [
      { from: 2, to: 3 },
      { from: 20, to: 16 },
    ],
  },
  {
    name: 'slope',
    waterType: OCEAN_WATER,
    depth: [
      { from: 16, to: 20 },
      { from: 35, to: 28 },
    ],
  },
  { name: 'open', waterType: OCEAN_WATER, depth: { from: 28, to: 35 } },
  {
    name: 'lake',
    waterType: LAKE_WATER,
    handover: { from: 0, to: 0.15 },
  },
  {
    name: ROCK_POOLS,
    waterType: OCEAN_WATER,
    depth: { from: 20, to: 16 },
    shallowsKind: ROCK_POOLS,
    handover: { from: 0, to: 0.3 },
  },
  {
    name: STRAND,
    waterType: OCEAN_WATER,
    depth: { from: 20, to: 16 },
    shallowsKind: STRAND,
    handover: { from: 0, to: 0.3 },
  },
];

// Water tints. The water map holds one every 8 m, so a noise patch needs
// several of them: scales here are 15+ samples (30+ m).

// Where the tint fades with depth: whole to a metre and a half, gone by 4 m,
// so it sits in the shallows and the deeper hollows run clear.
const SHALLOW_TINT: SelectorBand = { from: 4, to: 1.5 };

// About half the pools tinted, with clear patches between. A narrow band
// keeps the patches' edges crisp, so they do not read as cloud shadows.
const POOL_PATCHES: NoiseSelector = {
  scale: 15,
  seedSalt: 223,
  band: { from: 0.45, to: 0.55 },
};

// Algae in the rock pools: green goes furthest and blue least, so the sand
// under a few hand-widths of water reads yellow-green. Little silt, so the
// water brightens with the algae rather than greys.
export const ROCK_POOL_ALGAE: WaterTint = {
  name: 'rock-pool-algae',
  scatter: [0.03, 0.045, 0.012],
  inScatter: [0.07, 0.1, 0.03],
  absorption: [0.35, 0.12, 0.8],
  turbidity: 0.15,
  depth: SHALLOW_TINT,
  noise: POOL_PATCHES,
};

// Warm rock pools: a little sand stirred up, close to clear.
export const ROCK_POOL_SAND: WaterTint = {
  name: 'rock-pool-sand',
  scatter: [0.015, 0.03, 0.035],
  inScatter: [0.04, 0.1, 0.12],
  absorption: [0.4, 0.07, 0.07],
  turbidity: 0.1,
  depth: SHALLOW_TINT,
  noise: POOL_PATCHES,
};

// Water through a kelp forest, a little green and hazy with drifting matter:
// the bed fades within about 5 m, against 9 m in the open sea. The forest's
// own edge follows the shelf's smooth depth, so the tint thins over the whole
// slope, from 4 m to 20 m. A soft edge field wobbles that fade in 80 m
// wiggles, so it does not run along one depth.
export const KELP_WATER: WaterTint = {
  name: 'kelp-forest',
  scatter: [0.005, 0.024, 0.02],
  inScatter: [0.015, 0.075, 0.07],
  absorption: [0.48, 0.08, 0.1],
  turbidity: 0.12,
  depth: { from: 20, to: 4 },
  edge: { scale: 40, seedSalt: 227, width: 0.6 },
};

// Sea biomes take the bed over a metre and a half below the waterline, so the
// beach's wet sand and the land's waterline rules keep the edge. Lakes have no
// beach, so their bed runs to the waterline.
const HANDOVER = { from: 0.3, to: 1.5 };

const SEAGRASS: SeaScatter = {
  layer: 'seagrass_01',
  density: 1,
  waterDepth: [
    { from: 0.4, to: 0.8 },
    { from: 25, to: 18 },
  ],
  shore: [
    { from: 15, to: 30 },
    { from: 220, to: 180 },
  ],
  noise: { scale: 16, seedSalt: 149, band: { from: 0.25, to: 0.45 } },
};

// Cobbles on the bed, thinning on steep ground.
const BED_PEBBLES: SeaScatter = {
  layer: 'granite_pebble_01',
  density: 0.5,
  slope: { from: 30, to: 10 },
  noise: { scale: 40, seedSalt: 167, band: { from: 0.4, to: 0.65 } },
};

// Sugar kelp in the shallows of the shelf, two giant kelps and feather boa in
// forests over it, and bull kelp scattered among them. Each stand is a patch
// of the noise, so the shelf holds stands with open ground between.
const KELP: SeaScatter[] = [
  {
    layer: 'kelp_sugar_01',
    density: 0.2,
    waterDepth: [
      { from: 0.6, to: 1 },
      { from: 4, to: 3 },
    ],
    shore: [{ from: 40, to: 25 }],
    noise: { scale: 12, seedSalt: 151, band: { from: 0.3, to: 0.5 } },
  },
  {
    layer: 'kelp_01',
    density: 0.5,
    waterDepth: [
      { from: 2.5, to: 3.5 },
      { from: 25, to: 18 },
    ],
    shore: [
      { from: 15, to: 30 },
      { from: 220, to: 180 },
    ],
    noise: { scale: 30, seedSalt: 157, band: { from: 0.35, to: 0.5 } },
  },
  {
    layer: 'kelp_02',
    density: 0.5,
    waterDepth: [
      { from: 6, to: 9 },
      { from: 25, to: 18 },
    ],
    shore: [
      { from: 15, to: 30 },
      { from: 220, to: 180 },
    ],
    noise: { scale: 30, seedSalt: 157, band: { from: 0.35, to: 0.5 } },
  },
  {
    layer: 'kelp_boa_01',
    density: 0.4,
    waterDepth: [
      { from: 2, to: 3 },
      { from: 14, to: 10 },
    ],
    shore: [
      { from: 10, to: 20 },
      { from: 160, to: 120 },
    ],
    noise: { scale: 24, seedSalt: 163, band: { from: 0.45, to: 0.6 } },
  },
  {
    layer: 'kelp_bull_01',
    density: 0.1,
    waterDepth: [
      { from: 3, to: 4 },
      { from: 25, to: 18 },
    ],
    shore: [
      { from: 20, to: 40 },
      { from: 220, to: 180 },
    ],
  },
];

// Pondweed past the reeds, giving way to bare silt in deep water.
const LAKE_WEED: SeaScatter[] = [
  {
    layer: 'seagrass_02',
    density: 0.7,
    waterDepth: [
      { from: 0.0, to: 0.4 },
      { from: 4, to: 3.5 },
    ],
    noise: { scale: 16, seedSalt: 149, band: { from: 0.35, to: 0.55 } },
  },
  {
    layer: 'pondweed_01',
    density: 0.5,
    waterDepth: [
      { from: 0.1, to: 0.3 },
      { from: 3.5, to: 2.8 },
    ],
    noise: { scale: 9, seedSalt: 137, band: { from: 0.4, to: 0.6 } },
  },
];

// Rock showing through the sand in patches, over about `share` of the bed.
function rockySand(sand: string, rock: string, share: number) {
  return [
    { material: sand },
    {
      material: rock,
      noise: {
        scale: 60,
        seedSalt: 173,
        band: { from: 1 - share, to: 1 - share + 0.15 },
      },
    },
  ];
}

export function seagrassMeadow(sand: string): SeaBiomeParams {
  return {
    name: 'seagrass-meadow',
    layers: [{ material: sand }],
    scatter: [SEAGRASS, BED_PEBBLES],
    creatures: [CRABS],
  };
}

export function kelpForest(
  sand: string,
  rock: string,
  tint?: string
): SeaBiomeParams {
  return {
    name: 'kelp-forest',
    layers: rockySand(sand, rock, 0.55),
    scatter: [...KELP, BED_PEBBLES],
    creatures: [SARDINES, MACKERELS, GREAT_WHITES, WHALE_SHARKS, ORCAS],
    tint,
  };
}

// Reef rock in patches over sand, with seagrass between. The rare outcrops are
// a narrow band of their own noise field.
export function coralReef(sand: string, rock: string): SeaBiomeParams {
  return {
    name: 'coral-reef',
    layers: rockySand(sand, rock, 0.45),
    scatter: [
      { ...SEAGRASS, density: 0.4 },
      BED_PEBBLES,
      {
        layer: 'granite_01',
        density: 0.08,
        noise: { scale: 50, seedSalt: 179, band: { from: 0.8, to: 0.9 } },
      },
    ],
    creatures: [SARDINES, MACKERELS, GREAT_WHITES, WHALE_SHARKS, ORCAS],
  };
}

export function sandFlats(sand: string): SeaBiomeParams {
  return {
    name: 'sand-flats',
    layers: [{ material: sand }],
    scatter: [{ ...BED_PEBBLES, density: 0.05 }],
    creatures: [
      TUNA,
      SARDINES,
      MACKERELS,
      JELLYFISH,
      GREAT_WHITES,
      WHALE_SHARKS,
      ORCAS,
    ],
  };
}

export function openOcean(bed: string): SeaBiomeParams {
  return {
    name: 'open-ocean',
    layers: [{ material: bed }],
    creatures: [
      TUNA,
      SARDINES,
      MACKERELS,
      JELLYFISH,
      GREAT_WHITES,
      WHALE_SHARKS,
      ORCAS,
    ],
  };
}

// Thick stands of kelp among the rock pools, and feather boa in the deeper
// hollows: dense where they grow, over about two thirds of the pools.
const POOL_KELP: SeaScatter[] = [
  {
    layer: 'kelp_01',
    density: 0.9,
    waterDepth: [
      { from: 0.2, to: 0.4 },
      { from: 4, to: 3 },
    ],
    noise: { scale: 14, seedSalt: 199, band: { from: 0.3, to: 0.4 } },
  },
  {
    layer: 'kelp_boa_01',
    density: 0.9,
    waterDepth: [
      { from: 1.5, to: 2.2 },
      { from: 6, to: 5 },
    ],
    noise: { scale: 20, seedSalt: 211, band: { from: 0.35, to: 0.45 } },
  },
];

// Rock pools sit behind the stones and reefs that break the swell, so only
// part of the surf reaches them.
const ROCK_POOL_SURF = 0.4;

// Sand over the shallows' hills, strewn with stone in three sizes: large
// stones over most of the pools, the tallest standing clear of the water,
// medium ones between them and small cobbles between those. The stones fill
// only some of their cells, so they lie in uneven groups rather than rows.
// Each size keeps its own kind apart (jitter.position in the library), and a
// smaller stone against a larger reads as one resting on it. With `kelp`,
// kelp grows in stands. `rock` shows through the sand in patches about 50 m
// across, mottles the sand between them every dozen metres or so, and covers
// the humps' steep sides. The sand keeps what the rock leaves. `stones` are the
// large and medium pool stone layers, `cobbles` the small one. `tint` names
// the sea's tint over the pools, and `algae` a water cover that floats in
// patches over their shallows, where the tint turns the water green.
export function rockPools(
  sand: string,
  rock: string,
  stones: { large: string; medium: string },
  cobbles: string,
  kelp: boolean,
  tint?: string,
  algae?: string
): SeaBiomeParams {
  return {
    name: ROCK_POOLS,
    layers: [
      { material: sand },
      {
        material: rock,
        noise: { scale: 6, seedSalt: 239, band: { from: 0.55, to: 0.7 } },
      },
      {
        material: rock,
        noise: { scale: 25, seedSalt: 241, band: { from: 0.4, to: 0.55 } },
      },
      { material: rock, slope: { from: 10, to: 20 } },
    ],
    scatter: [
      {
        layer: stones.large,
        density: 0.6,
        slope: { from: 32, to: 18 },
        waterDepth: { from: 4.5, to: 3.5 },
        noise: { scale: 30, seedSalt: 193, band: { from: 0.25, to: 0.32 } },
      },
      {
        layer: stones.medium,
        density: 0.6,
        slope: { from: 32, to: 18 },
        waterDepth: { from: 4.5, to: 3.5 },
        noise: { scale: 18, seedSalt: 197, band: { from: 0.2, to: 0.3 } },
      },
      {
        layer: cobbles,
        density: 1,
        waterDepth: { from: 4.5, to: 3.5 },
        noise: { scale: 12, seedSalt: 233, band: { from: 0.2, to: 0.3 } },
      },
      { ...SEAGRASS, density: 0.2 },
      ...(kelp ? POOL_KELP : []),
    ],
    creatures: [CRABS, { ...SARDINE_SHOALS, density: 10 }],
    tint,
    surf: ROCK_POOL_SURF,
    waterCovers: algae
      ? [
          // To a metre deep and gone by 3 m, in the same patches as the
          // tint, with open water between its drift lines.
          {
            cover: algae,
            amount: 0.7,
            depth: { from: 3, to: 1 },
            noise: POOL_PATCHES,
          },
        ]
      : [],
  };
}

// Bare sand on a long, even slope: a shell of pebbles here and there.
export function strand(sand: string): SeaBiomeParams {
  return {
    name: STRAND,
    layers: [{ material: sand }],
    scatter: [{ ...BED_PEBBLES, density: 0.03 }],
    creatures: [CRABS, SARDINE_SHOALS],
  };
}

// One material, or stones through it in patches.
export function lakeBed(bed: string, stones?: string): SeaBiomeParams {
  return {
    name: 'lake-bed',
    layers: stones ? rockySand(bed, stones, 0.3) : [{ material: bed }],
    scatter: [...LAKE_WEED, BED_PEBBLES],
    creatures: [TROUT, MINNOWS, CRABS],
  };
}

// Kelp on cold and mild shelves, coral on warm ones. Rows follow the default
// climate's temperature bands: cold, mid, warm.
export const DEFAULT_SEA: SeaConfig = {
  handover: HANDOVER,
  zones: SEA_ZONES,
  biomes: [
    seagrassMeadow('aerial_beach_01'),
    kelpForest('aerial_beach_01', 'aerial_rocks_01', KELP_WATER.name),
    coralReef('aerial_beach_01', 'aerial_rocks_01'),
    sandFlats('aerial_beach_01'),
    openOcean('aerial_beach_01'),
    lakeBed('aerial_rocks_01'),
    rockPools(
      'aerial_beach_01',
      'aerial_rocks_01',
      { large: 'river_granite_01', medium: 'river_granite_02' },
      'granite_pebble_01',
      true,
      ROCK_POOL_ALGAE.name,
      SEA_SCUM.name
    ),
    strand('aerial_beach_01'),
  ],
  tints: [ROCK_POOL_ALGAE, KELP_WATER],
  // shallows, shelf, slope, open, lake, rock pools, strand
  cells: [
    [0, 1, 3, 4, 5, 6, 7],
    [0, 1, 3, 4, 5, 6, 7],
    [0, 2, 3, 4, 5, 6, 7],
  ],
};

// A warm sea throughout: coral on every shelf.
export const ARID_SEA: SeaConfig = {
  handover: HANDOVER,
  zones: SEA_ZONES,
  biomes: [
    seagrassMeadow('aerial_beach_02'),
    coralReef('aerial_beach_01', 'tiger_rock_1k'),
    sandFlats('aerial_beach_02'),
    openOcean('aerial_beach_02'),
    lakeBed('sand_01', 'tiger_rock_1k'),
    rockPools(
      'aerial_beach_02',
      'tiger_rock_1k',
      { large: 'river_tan_01', medium: 'river_tan_02' },
      'sandstone_cobbles_01',
      true,
      ROCK_POOL_SAND.name,
      SEA_SCUM.name
    ),
    strand('aerial_beach_02'),
  ],
  tints: [ROCK_POOL_SAND],
  cells: [
    [0, 1, 2, 3, 4, 5, 6],
    [0, 1, 2, 3, 4, 5, 6],
    [0, 1, 2, 3, 4, 5, 6],
  ],
};
