import type { ClimateConfig } from './Biomes';
import type { NoiseSelector, Selector } from './biomes/BiomeTypes';

// The water palette — what each kind of water looks like and how it moves.
//
// A climate lists its water types the way it lists its biomes. The water map
// stores one weight per palette entry, so a blend such as a lagoon is a plain
// weight blend of two entries. Game content, designed in code: a world stores
// only its climate preset id.

export type Rgb = [number, number, number];

export interface WaterType {
  // Which role the entry plays: generation looks entries up by these names.
  name: typeof OCEAN_WATER | typeof LAKE_WATER | typeof STREAM_WATER;
  // Linear colour of light scattered back out of deep water.
  scatter: Rgb;
  // Linear colour the water glows with seen from inside it, lit by the sun and
  // the sky: the share of the light it scatters, counting the many bounces
  // that `scatter`, seen from above, leaves to the reflection. The fog under
  // water (water-fog.wgsl) takes it.
  inScatter: Rgb;
  // Beer-Lambert absorption per metre, per channel. Tints the bed with depth.
  absorption: Rgb;
  // Extinction per metre from suspended sediment, the same on every channel.
  // Hides the bed without tinting it.
  turbidity: number;
  // 0..1: scale on the ocean's waves on this water.
  waveResponse: number;
  // Metres: this water takes every ocean cascade up to 8 × this long, fading
  // out by 16 × (cascadeWeight), so long swells or only short ripples.
  waveScale: number;
  // 0..1: how much crest foam the wind raises.
  foam: number;
  // Water depth in metres over which shore foam shows.
  shoreFoamWidth: number;
  // 0..1: how strongly the wind's chop laps at this water's shore, where no
  // shore waves reach it (ShoreWaves' lapping). The ocean's swash comes from
  // its shore waves instead.
  lapping: number;
  // 0..1: strength of the detail normal maps.
  normalStrength: number;
}

// A tint a sea biome gives its water: optics that take the place of the water
// type's where the tint has weight. Generation places it per water map texel
// (crates/terrain/src/sea.rs), by the biome's weight, `depth` and `noise`.
export interface WaterTint {
  // What SeaBiomeParams.tint names.
  name: string;
  // As WaterType's.
  scatter: Rgb;
  inScatter: Rgb;
  absorption: Rgb;
  turbidity: number;
  // Metres of water from the bed to the surface. Without it, any depth.
  depth?: Selector;
  // Patches of tinted water, with clear water between them.
  noise?: NoiseSelector;
  // A ragged edge where the tint fades out, in place of the smooth ramp of
  // its biome's weight and `depth`.
  edge?: EdgeNoise;
}

// Moves an edge off a smooth ramp onto a noise field: the ramp covers fully
// where it passes the field's threshold there, and not at all below it. A
// full ramp still covers everywhere and an empty one nowhere.
export interface EdgeNoise {
  // Size of the edge's wiggles, in sample units.
  scale: number;
  seedSalt: number;
  // 0..1: how much of the ramp each step of the edge blends over. Small is
  // a crisp edge.
  width: number;
}

// The water map holds tint weights in one RGBA8 texel.
export const MAX_WATER_TINTS = 4;

export const OCEAN_WATER = 'ocean';
export const LAKE_WATER = 'lake';
export const STREAM_WATER = 'stream';

// The water map holds type weights in one RGBA8 texel.
export const MAX_WATER_TYPES = 4;

// Clear, deep blue sea. Red is gone within a few metres; blue carries. Dark,
// so the sky's reflection carries the waves.
export const OCEAN: WaterType = {
  name: OCEAN_WATER,
  scatter: [0.003, 0.018, 0.04],
  inScatter: [0.01, 0.06, 0.13],
  absorption: [0.45, 0.07, 0.03],
  turbidity: 0.04,
  waveResponse: 1,
  waveScale: 100,
  foam: 1,
  shoreFoamWidth: 1.5,
  lapping: 0,
  normalStrength: 1,
};

// Peaty inland water: blue is absorbed first, so the bed goes brown-green, and
// silt hides it within a couple of metres. It takes every wave but the ocean's
// longest swell, a little over half as high, so a gale raises a short, choppy
// sea with whitecaps.
export const LAKE: WaterType = {
  name: LAKE_WATER,
  scatter: [0.02, 0.03, 0.015],
  inScatter: [0.05, 0.07, 0.03],
  absorption: [0.35, 0.25, 0.5],
  turbidity: 0.4,
  waveResponse: 0.6,
  waveScale: 25,
  foam: 0.5,
  shoreFoamWidth: 0.3,
  lapping: 1,
  normalStrength: 0.6,
};

// Streams look like the climate's lake water but are their own type, so lake
// biomes and creatures stay out of them.
export const STREAM: WaterType = { ...LAKE, name: STREAM_WATER };

// Shallow sea over white sand: turquoise where the bed shows, which the
// absorption tints, and a clear, deep blue past it.
export const TROPICAL_OCEAN: WaterType = {
  ...OCEAN,
  scatter: [0.004, 0.03, 0.06],
  inScatter: [0.02, 0.12, 0.18],
  absorption: [0.4, 0.05, 0.04],
  turbidity: 0.02,
};

// Oasis water, clouded by fine sand.
export const SILTY_LAKE: WaterType = {
  ...LAKE,
  scatter: [0.05, 0.045, 0.03],
  inScatter: [0.12, 0.11, 0.07],
  absorption: [0.3, 0.3, 0.4],
  turbidity: 0.9,
};

export const SILTY_STREAM: WaterType = { ...SILTY_LAKE, name: STREAM_WATER };

/** Index of the named type in the climate's water palette, or -1. */
export function getWaterTypeIndex(
  climate: ClimateConfig,
  name: WaterType['name']
): number {
  const water = climate.water;
  if (!water) return -1;
  for (let i = 0; i < water.length; i++) if (water[i].name === name) return i;
  return -1;
}

function inUnitRange(value: number): boolean {
  return value >= 0 && value <= 1;
}

// Run by validateClimateLayers, so a bad palette surfaces at world load.
export function validateWaterPalette(climate: ClimateConfig): void {
  const water = climate.water ?? [];

  if (water.length > MAX_WATER_TYPES)
    throw new Error(
      `Climate has ${water.length} water types but the water map holds ${MAX_WATER_TYPES}.`
    );

  const seen = new Set<string>();
  for (const type of water) {
    if (seen.has(type.name))
      throw new Error(`Climate names water type '${type.name}' twice.`);
    seen.add(type.name);

    const colours = [...type.scatter, ...type.inScatter, ...type.absorption];
    if (colours.some((c) => !(c >= 0)))
      throw new Error(
        `Water type '${type.name}' scatter, in-scatter and absorption must not be negative.`
      );
    if (!(type.turbidity >= 0))
      throw new Error(
        `Water type '${type.name}' turbidity must not be negative.`
      );
    if (!(type.waveScale > 0) || !(type.shoreFoamWidth > 0))
      throw new Error(
        `Water type '${type.name}' waveScale and shoreFoamWidth must be positive numbers.`
      );
    if (
      !inUnitRange(type.waveResponse) ||
      !inUnitRange(type.foam) ||
      !inUnitRange(type.lapping) ||
      !inUnitRange(type.normalStrength)
    )
      throw new Error(
        `Water type '${type.name}' waveResponse, foam, lapping and normalStrength must be within 0..1.`
      );
  }

  // Generation checks the tints' names and count; their colours are only
  // read here.
  for (const tint of climate.sea?.tints ?? []) {
    const colours = [...tint.scatter, ...tint.inScatter, ...tint.absorption];
    if (colours.some((c) => !(c >= 0)) || !(tint.turbidity >= 0))
      throw new Error(
        `Water tint '${tint.name}' scatter, in-scatter, absorption and turbidity must not be negative.`
      );
  }

  if (climate.continent && !seen.has(OCEAN_WATER))
    throw new Error(
      `Climate has a continent but no '${OCEAN_WATER}' water type to fill it.`
    );
}
