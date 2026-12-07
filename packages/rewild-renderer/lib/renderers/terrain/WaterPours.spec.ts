import { DEFAULT_CLIMATE } from './Biomes';
import {
  KnownHeights,
  PourResult,
  PouredLake,
  WaterPourHost,
  WaterPours,
  pourReaches,
} from './WaterPours';

function lake(cellX: number, chunks: number[]): PouredLake {
  return {
    cellX,
    cellY: 0,
    bodyId: cellX,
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
  };
}

// A host whose pours read chunks (0, 0) and (1, 0), of which (1, 0) is
// sculpted.
function host(calls: KnownHeights[][]): WaterPourHost {
  return {
    chunkSize: 9,
    step: 4,
    seed: 1,
    climate: DEFAULT_CLIMATE,
    seaLevel: 0,
    pour: async (cellX, _cellY, known): Promise<PourResult> => {
      calls.push([...known]);
      return {
        lake: lake(cellX, [0, 0]),
        read: new Int32Array([0, 0, 1, 0]),
      };
    },
    sculptedHeights: async (cx) => (cx === 1 ? new Float32Array(81) : null),
  };
}

describe('WaterPours', () => {
  it('pours again with the sculpted chunks a pour read', async () => {
    const calls: KnownHeights[][] = [];
    const pours = new WaterPours(host(calls));
    const poured = await pours.pour(3, 0);
    expect(poured?.cellX).toBe(3);
    expect(calls.length).toBe(2);
    expect(calls[0]).toEqual([]);
    expect(calls[1].map((k) => [k.cx, k.cy])).toEqual([[1, 0]]);
  });

  it('pours each lake once until cleared or poured again', async () => {
    const calls: KnownHeights[][] = [];
    const pours = new WaterPours(host(calls));
    await Promise.all([pours.pour(3, 0), pours.pour(3, 0)]);
    expect(calls.length).toBe(2);
    expect(pours.lakes.map((l) => l.cellX)).toEqual([3]);

    await pours.repour(3, 0);
    expect(calls.length).toBe(4);

    pours.clear();
    expect(pours.lakes).toEqual([]);
    await pours.pour(3, 0);
    expect(calls.length).toBe(6);
  });

  it('reaches the chunks it covers and their neighbours', () => {
    const poured = lake(0, [2, -1]);
    expect(pourReaches(poured, 2, -1)).toBe(true);
    expect(pourReaches(poured, 3, 0)).toBe(true);
    expect(pourReaches(poured, 4, -1)).toBe(false);
  });
});
