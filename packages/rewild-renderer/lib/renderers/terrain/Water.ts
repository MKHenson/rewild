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

// One image a water cover can tile, and its optional normal map.
export interface WaterCoverTexture {
  // sRGB RGBA: the colour is the film's, and the alpha how much of the water
  // it hides at that texel, so duckweed's fronds are opaque and the gaps
  // between them clear.
  url: string;
  // A tangent-space normal map of the same size, laid the same way.
  normalUrl?: string;
  // Which way the normal map's green channel points, as for terrain
  // materials. Without it, 'opengl'.
  //   'opengl'  green = +Y, up the image   (Poly Haven, Blender, Substance-GL)
  //   'directx' green = -Y, down the image (Unreal, 3ds Max)
  normalConvention?: 'opengl' | 'directx';
}

// The images water covers can tile, by name. All of them, and their normal
// maps, load into one linear texture array (WaterCoverTextures.ts): the
// colour images first, in this order, then the normal maps. So every image
// must have the same size. Each must tile seamlessly.
export const WATER_COVER_TEXTURES: Record<string, WaterCoverTexture> = {
  duckweed: {
    url: 'nature/water/duckweed.webp',
    normalUrl: 'nature/water/duckweed-normal.webp',
    normalConvention: 'opengl',
  },
  'sea-scum': {
    url: 'nature/water/sea-scum.webp',
    normalUrl: 'nature/water/sea-scum-normal.webp',
    normalConvention: 'opengl',
  },
};

/** The texture array layer of cover texture `name`. */
export function getWaterCoverLayer(name: string): number {
  const layer = Object.keys(WATER_COVER_TEXTURES).indexOf(name);
  if (layer < 0)
    throw new Error(
      `Water cover texture '${name}' is not in WATER_COVER_TEXTURES.`
    );
  return layer;
}

/** The texture array layer of cover texture `name`'s normal map, -1 with
 *  none, and the sign its green channel takes: 1 for 'directx', -1 for
 *  'opengl'. */
export function getWaterCoverNormal(name: string): {
  layer: number;
  ySign: number;
} {
  getWaterCoverLayer(name);
  const entries = Object.entries(WATER_COVER_TEXTURES);
  const withNormals = entries.filter(([, t]) => t.normalUrl !== undefined);
  const index = withNormals.findIndex(([key]) => key === name);
  if (index < 0) return { layer: -1, ySign: 1 };
  const convention = withNormals[index][1].normalConvention ?? 'opengl';
  return {
    layer: entries.length + index,
    ySign: convention === 'directx' ? 1 : -1,
  };
}

/** Every layer of the cover texture array, in layer order: the colour images,
 *  then the normal maps. */
export function waterCoverArrayUrls(): string[] {
  const textures = Object.values(WATER_COVER_TEXTURES);
  return [
    ...textures.map((t) => t.url),
    ...textures.flatMap((t) => (t.normalUrl ? [t.normalUrl] : [])),
  ];
}

// A film on the water's surface, such as scum, algae or duckweed. It hides the
// water beneath it and takes the place of the water's colour and sheen. Land
// and sea biomes lay it with WaterCoverRules; generation bakes how much of the
// surface it covers per water map texel (crates/terrain/src/sea.rs), and
// water.wgsl lays it in patches of a noise pattern of its own, so its edges
// break up finer than the map. Within a patch it shows its texture.
export interface WaterCover {
  // What WaterCoverRule.cover names.
  name: string;
  // A WATER_COVER_TEXTURES entry the film tiles, one tile every
  // `patternScale` metres. Its alpha sets how much of the water it hides.
  texture: string;
  // How strongly the texture's normal map tilts the film's surface: 1 as
  // authored, 0 flat. Without it, 1. Ignored without a normal map.
  normalStrength?: number;
  // 0..1: perceptual roughness of the film. Water is 0.06.
  roughness: number;
  // Metres across the pattern's patches: small for duckweed's specks, large
  // for scum's slicks. With a texture, also the metres one tile spans.
  patternScale: number;
  // 0..1 of the noise: how soft the patches' edges are. Small is crisp.
  softness: number;
  // 0..1: how far the patches stretch into streaks along the shore, as drift
  // lines. Without it, 0: round patches.
  streak?: number;
  // 0..1: how much of the water the film hides where its texture is opaque,
  // so a thin scum lets the bed show through. Without it, 1.
  opacity?: number;
}

// How much of the water's surface a biome lays one cover over. Rules add up
// over the biomes there, by their weights. Where the covers would take more
// than the whole surface, they share it.
export interface WaterCoverRule {
  // The ClimateConfig.waterCovers entry it lays.
  cover: string;
  // 0..1: how much of the surface it covers where every selector holds. Low
  // is scattered patches; 1 a film from bank to bank.
  amount: number;
  // Only on water of this type. Without it, any water.
  waterType?: WaterType['name'];
  // Metres of water from the bed to the surface.
  depth?: Selector;
  // Metres to dry ground, up to SHORE_CAP.
  shore?: Selector;
  noise?: NoiseSelector;
}

// The water map holds cover weights in one RGBA8 texel.
export const MAX_WATER_COVERS = 4;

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

// Duckweed: a mat of tiny, waxy fronds, with open water showing between them.
export const DUCKWEED: WaterCover = {
  name: 'duckweed',
  texture: 'duckweed',
  normalStrength: 2,
  roughness: 0.3,
  patternScale: 1.5,
  softness: 0.12,
};

// Scum afloat in rock pools: strands of weed and algae with foam caught
// among them.
export const SEA_SCUM: WaterCover = {
  name: 'sea-scum',
  texture: 'sea-scum',
  normalStrength: 2,
  roughness: 0.45,
  patternScale: 2,
  softness: 0.15,
  streak: 0.8,
  opacity: 0.6,
};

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

  // Generation checks the covers' names, count and rules; their looks are
  // only read here.
  for (const cover of climate.waterCovers ?? []) {
    const unit = [
      cover.roughness,
      cover.softness,
      cover.streak ?? 0,
      cover.opacity ?? 1,
    ];
    if (unit.some((v) => !(v >= 0 && v <= 1)) || !(cover.patternScale > 0))
      throw new Error(
        `Water cover '${cover.name}' needs a roughness, softness, streak and opacity within 0..1, and a pattern scale above 0.`
      );
    getWaterCoverLayer(cover.texture);
    if (cover.normalStrength !== undefined && !(cover.normalStrength >= 0))
      throw new Error(
        `Water cover '${cover.name}' normalStrength must not be negative.`
      );
  }

  if (climate.continent && !seen.has(OCEAN_WATER))
    throw new Error(
      `Climate has a continent but no '${OCEAN_WATER}' water type to fill it.`
    );
}
