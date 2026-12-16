import { LAKE_WATER, STREAM_WATER } from '../Water';
import type { BiomeCreatures, BiomeScatter } from './BiomeTypes';

// Reed beds along lake shores, from just above the waterline into the shallows.
export const REEDS: BiomeScatter = {
  layer: 'reed_01',
  waterType: LAKE_WATER,
  density: 0.2,
  slope: { from: 20, to: 6 },
  waterDepth: [
    { from: -2.5, to: -2.0 },
    { from: 0.5, to: 0.2 },
  ],
  underwater: true,
  noise: { scale: 10, seedSalt: 131, band: { from: 0.35, to: 0.6 } },
};

// Round stones in a stream's bed, gathered in runs along it. A round stone
// does not stay on a steep stretch, so they thin out where the bed drops. The
// stones keep a footprint apart (jitter.position in the library), so a dense
// rule still leaves room between them.
export function streamStones(layers: string[]): BiomeScatter[] {
  return layers.map((layer) => ({
    layer,
    waterType: STREAM_WATER,
    density: 1,
    slope: { from: 28, to: 14 },
    underwater: true,
    noise: { scale: 40, seedSalt: 181, band: { from: 0.15, to: 0.35 } },
  }));
}

// Round stones in clusters from a lake's shore out into the water: the
// shallow ones stand out far enough to climb onto, the deeper ones lie on
// the bed. The stones keep a footprint apart (jitter.position in the
// library), so a dense rule still leaves room between them.
export function lakeStones(layers: string[]): BiomeScatter[] {
  return layers.map((layer) => ({
    layer,
    waterType: LAKE_WATER,
    density: 0.6,
    slope: { from: 28, to: 12 },
    waterDepth: [
      { from: -2, to: -1 },
      { from: 2.5, to: 1.5 },
    ],
    underwater: true,
    noise: { scale: 30, seedSalt: 191, band: { from: 0.4, to: 0.6 } },
  }));
}

export const GRANITE_STREAM_STONES = streamStones([
  'river_granite_01',
  'river_granite_02',
]);
export const TAN_STREAM_STONES = streamStones(['river_tan_03', 'river_tan_04']);
export const TAN_LAKE_STONES = lakeStones(['river_tan_01', 'river_tan_02']);

// Crows circle over one patch for a while, then fly on to the next.
export const CROWS: BiomeCreatures = {
  creature: 'crow',
  density: 0.1,
  drift: 2,
  settle: [15, 30],
  travel: [60, 100],
};
