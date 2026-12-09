import { DEFAULT_CLIMATE } from './Biomes';
import {
  KnownHeights,
  PourOrigin,
  PouredStream,
  PourResult,
  PouredLake,
  WaterPourHost,
  WaterPours,
  pourCovers,
  pourKey,
  pourReaches,
  pourTouches,
} from './WaterPours';

function lake(origin: PourOrigin, chunks: number[]): PouredLake {
  return {
    origin,
    key: pourKey(origin),
    bodyId: 1,
    level: 10,
    limit: 'outlet',
    pinI: 0,
    pinJ: 0,
    outlet: null,
    samples: 1,
    bounds: null,
    chunkSize: 9,
    step: 4,
    chunks: new Int32Array(chunks),
    coverage: new Uint8Array((chunks.length / 2) * 9),
    stream: null,
    ponds: [],
  };
}

// A stream along world z = 0 from x = 0 to x = `to`, reaching `chunks`.
function stream(to: number, chunks: number[]): PouredStream {
  return {
    width: 2,
    depth: 0.2,
    flow: 1,
    points: new Float32Array([0, 0, 10, to / 2, 0, 9, to, 0, 8]),
    shares: new Float32Array([1, 1, 1]),
    runs: new Uint32Array([0, 3]),
    chunks: new Int32Array(chunks),
    end: 'sea',
  };
}

const cell = (cellX: number): PourOrigin => ({ kind: 'lake', cellX, cellY: 0 });

// A host whose pours read chunks (0, 0) and (1, 0), of which (1, 0) is
// sculpted, with ground below sea level.
function host(calls: [PourOrigin, KnownHeights[]][]): WaterPourHost {
  return {
    chunkSize: 9,
    step: 4,
    seed: 1,
    climate: DEFAULT_CLIMATE,
    seaLevel: 0,
    pour: async (origin, known): Promise<PourResult> => {
      calls.push([origin, [...known]]);
      return {
        lake: lake(origin, [0, 0]),
        read: new Int32Array([0, 0, 1, 0]),
      };
    },
    sculptedHeights: async (cx, cy) =>
      cx === 1 && cy === 0 ? new Float32Array(81).fill(-1) : null,
  };
}

describe('WaterPours', () => {
  it('pours again with the sculpted chunks a pour read', async () => {
    const calls: [PourOrigin, KnownHeights[]][] = [];
    const pours = new WaterPours(host(calls));
    const poured = await pours.pour(cell(3));
    expect(poured?.key).toBe('lake:3,0');
    expect(calls.length).toBe(2);
    expect(calls[0][1]).toEqual([]);
    expect(calls[1][1].map((k) => [k.cx, k.cy])).toEqual([[1, 0]]);
  });

  it('pours each origin once until cleared or poured again', async () => {
    const calls: [PourOrigin, KnownHeights[]][] = [];
    const pours = new WaterPours(host(calls));
    await Promise.all([pours.pour(cell(3)), pours.pour(cell(3))]);
    expect(calls.length).toBe(2);
    expect(pours.lakes.map((l) => l.key)).toEqual(['lake:3,0']);

    await pours.repour(cell(3));
    expect(calls.length).toBe(4);

    pours.clear();
    expect(pours.lakes).toEqual([]);
    await pours.pour(cell(3));
    expect(calls.length).toBe(6);
  });

  it('pours the sea only into sculpted chunks below sea level', async () => {
    const calls: [PourOrigin, KnownHeights[]][] = [];
    const pours = new WaterPours(host(calls));
    expect(await pours.pour({ kind: 'sea', cx: 0, cy: 0 })).toBeNull();
    expect(calls.length).toBe(0);
    const sea = await pours.pour({ kind: 'sea', cx: 1, cy: 0 });
    expect(sea?.key).toBe('sea:1,0');
    expect(calls[0][1].map((k) => [k.cx, k.cy])).toEqual([[1, 0]]);
  });

  it('keeps placed pins across a clear and forgets removed ones', async () => {
    const calls: [PourOrigin, KnownHeights[]][] = [];
    const pours = new WaterPours(host(calls));
    pours.setPins([{ id: 1, x: 0, z: 0, flow: 1 }]);
    const moved = await pours.setPin({ id: 1, x: 8, z: 0, flow: 1 });
    expect(moved?.origin).toEqual({
      kind: 'pin',
      pin: { id: 1, x: 8, z: 0, flow: 1 },
    });
    pours.clear();
    expect(pours.pins.map((p) => p.x)).toEqual([8]);

    await pours.setPin({ id: 2, x: 0, z: 0, flow: 1 });
    pours.removePin(1);
    expect(pours.pins.map((p) => p.id)).toEqual([2]);
    expect(pours.settledPour('pin:1')).toBeNull();
    expect(pours.settledPour('pin:2')).not.toBeNull();
  });

  it('gives a chunk the pins and sculpted sea pours around it', async () => {
    const pours = new WaterPours(host([]));
    pours.setPins([{ id: 1, x: 0, z: 0, flow: 1 }]);
    const around = await pours.around(0, 0);
    const keys = around.map((l) => l.key).filter((k) => !k.startsWith('lake:'));
    expect(keys.sort()).toEqual(['pin:1', 'sea:1,0']);
  });

  it('covers the texel nearest a sample in the chunk that holds it', () => {
    const poured = lake(cell(0), [0, 0, 1, -1]);
    poured.coverage[4] = 255;
    poured.coverage[9 + 4] = 255;
    expect(pourCovers(poured, 0, 0)).toBe(true);
    expect(pourCovers(poured, 1, -1)).toBe(true);
    expect(pourCovers(poured, 4, 0)).toBe(false);
    expect(pourCovers(poured, 8, 8)).toBe(true);
    expect(pourCovers(poured, 30, 30)).toBe(false);
  });

  it('reaches the chunks it covers and their neighbours', () => {
    const poured = lake(cell(0), [2, -1]);
    expect(pourReaches(poured, 2, -1)).toBe(true);
    expect(pourReaches(poured, 3, 0)).toBe(true);
    expect(pourReaches(poured, 4, -1)).toBe(false);
  });

  it('is touched by ground near its water, start or outlet', () => {
    const poured: PouredLake = {
      ...lake(cell(0), []),
      bounds: { i0: 10, j0: 10, i1: 20, j1: 20 },
      outlet: { i: 22, j: 15, height: 1, water: false, sea: false },
    };
    expect(pourTouches(poured, 23, 15, 30, 15, 0)).toBe(false);
    expect(pourTouches(poured, 22, 15, 30, 15, 0)).toBe(true);
    expect(pourTouches(poured, 25, 15, 30, 15, 4)).toBe(true);
    expect(pourTouches(poured, -10, -10, -1, -1, 0)).toBe(false);
    expect(pourTouches(poured, -10, -10, 0, 0, 0)).toBe(true);
  });

  it('reaches the chunks its stream and ponds reach', () => {
    const pond = lake(cell(0), [9, 9]);
    const poured: PouredLake = {
      ...lake(cell(0), [0, 0]),
      stream: stream(100, [0, 0, 5, 0]),
      ponds: [pond],
    };
    expect(pourReaches(poured, 6, 0)).toBe(true);
    expect(pourReaches(poured, 10, 9)).toBe(true);
    expect(pourReaches(poured, 3, 3)).toBe(false);
  });

  it('is touched by ground along its stream or under a pond', () => {
    const poured: PouredLake = {
      ...lake(cell(0), []),
      pinI: -100,
      pinJ: -100,
      stream: stream(200, []),
      ponds: [{ ...lake(cell(0), []), pinI: 500, pinJ: 500 }],
    };
    // The stream's points lie on j = 0 at i = 0, 50 and 100 (2 m samples).
    expect(pourTouches(poured, 45, -2, 55, 2, 0)).toBe(true);
    expect(pourTouches(poured, 45, 10, 55, 12, 0)).toBe(false);
    expect(pourTouches(poured, 45, 10, 55, 12, 10)).toBe(true);
    expect(pourTouches(poured, 499, 499, 501, 501, 0)).toBe(true);
  });

  it('hands a chunk the settled pours whose streams reach it', async () => {
    const settled: string[] = [];
    const base = host([]);
    const pours = new WaterPours({
      ...base,
      pour: async (origin) => ({
        lake: { ...lake(origin, [0, 0]), stream: stream(10, [0, 0, 8, 0]) },
        read: new Int32Array(0),
      }),
      settled: (_lake, key) => settled.push(key),
    });
    const version = pours.version;
    await pours.pour(cell(3));
    expect(settled).toEqual(['lake:3,0']);
    expect(pours.version).toBeGreaterThan(version);
    const around = await pours.around(8, 0);
    expect(around.map((l) => l.key)).toContain('lake:3,0');
  });
});
