import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import {
  BODY_HARVESTS,
  SCATTER_HARVESTS,
  SCATTER_LAYERS,
  ScatterPicks,
} from './Harvest';
import { ITEMS } from './Items';

type Provider = (cx: number, cy: number) => Promise<Set<number> | null>;

// The part of the terrain the picks use: its reader, pluck and restore.
function fakeTerrain(saved: Provider | null = null) {
  const plucked = new Set<string>();
  const terrain = {
    scatterKillProvider: saved,
    pluckScatter: jest.fn((cx: number, cy: number, key: number) => {
      plucked.add(`${cx},${cy},${key}`);
      return new Set([key]);
    }),
    restoreScatter: jest.fn((cx: number, cy: number, key: number) => {
      plucked.delete(`${cx},${cy},${key}`);
      return new Set<number>();
    }),
  };
  return {
    terrain,
    plucked,
    asTerrain: terrain as unknown as TerrainRenderer,
    read: (cx: number, cy: number) =>
      (terrain.scatterKillProvider as Provider)(cx, cy),
  };
}

describe('harvest tables', () => {
  it('give only items that exist', () => {
    for (const harvest of [
      ...SCATTER_HARVESTS.values(),
      ...BODY_HARVESTS.values(),
    ])
      expect(ITEMS.has(harvest.item)).toBe(true);
  });

  it('list the layers the player can take from', () => {
    expect(SCATTER_LAYERS.has('cardinal_flower_01')).toBe(true);
  });
});

describe('ScatterPicks', () => {
  it('adds the picks to what a chunk reads back', async () => {
    const saved: Provider = async () => new Set([7]);
    const { asTerrain, read } = fakeTerrain(saved);
    const picks = new ScatterPicks();
    picks.attach(asTerrain);
    expect(picks.pick(1, 2, 42)).toBe(true);
    expect(await read(1, 2)).toEqual(new Set([7, 42]));
    expect(await read(0, 0)).toEqual(new Set([7]));
  });

  it('works with no saved picks', async () => {
    const { asTerrain, read } = fakeTerrain();
    const picks = new ScatterPicks();
    picks.attach(asTerrain);
    picks.pick(0, 0, 5);
    expect(await read(0, 0)).toEqual(new Set([5]));
    expect(await read(3, 3)).toBeNull();
  });

  it('wraps a reader a level load sets again', async () => {
    const { terrain, asTerrain, read } = fakeTerrain();
    const picks = new ScatterPicks();
    picks.attach(asTerrain);
    picks.pick(0, 0, 5);
    terrain.scatterKillProvider = async () => new Set([9]);
    picks.attach(asTerrain);
    expect(await read(0, 0)).toEqual(new Set([9, 5]));
  });

  it('gives nothing when the chunk is not ready', () => {
    const { terrain, asTerrain } = fakeTerrain();
    terrain.pluckScatter.mockReturnValueOnce(null as unknown as Set<number>);
    const picks = new ScatterPicks();
    picks.attach(asTerrain);
    expect(picks.pick(0, 0, 5)).toBe(false);
  });

  it('grows every pick back on clear', async () => {
    const { asTerrain, plucked, read } = fakeTerrain();
    const picks = new ScatterPicks();
    picks.attach(asTerrain);
    picks.pick(0, 0, 5);
    picks.pick(1, 0, 6);
    picks.clear();
    expect(plucked.size).toBe(0);
    expect(await read(0, 0)).toBeNull();
  });
});
