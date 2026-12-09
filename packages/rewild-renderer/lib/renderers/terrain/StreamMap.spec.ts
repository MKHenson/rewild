import { Vector2 } from 'rewild-common';
import { ClimateConfig, DEFAULT_CLIMATE, DEFAULT_CONTINENT } from './Biomes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { generateBiomeBlendedHeightMap } from './Noise';
import {
  STREAM_CARVE,
  StreamMap,
  StreamSample,
  buildStreamMap,
  carveStreams,
  sampleStreamMap,
  streamCarveAt,
} from './StreamMap';
import { WATER_MAP_STEP } from './WaterMap';
import { PouredLake, pourWater } from './WaterPours';

// The stream rules are tested in Rust (crates/terrain/src/tests.rs). These
// pin a generated world's streams through the WASM boundary.

const SEED = 9001;
const SIZE = 129;
const SPAN = (SIZE - 1) * TERRAIN_METERS_PER_SAMPLE;

const INLAND: ClimateConfig = {
  ...DEFAULT_CLIMATE,
  continent: { ...DEFAULT_CONTINENT, coast: -1 },
  lakes: undefined,
};

const FLOW = 0.5;

// The first pin on a grid over the hills whose water runs out as a stream.
function pinWithStream(): PouredLake {
  for (let z = 0; z < 2000; z += 250)
    for (let x = 0; x < 2000; x += 250) {
      const pin = { id: 1, x, z, flow: FLOW };
      const { lake } = pourWater(
        SEED,
        INLAND,
        0,
        SIZE,
        WATER_MAP_STEP,
        { kind: 'pin', pin },
        []
      );
      if (lake?.stream && lake.stream.points.length >= 30) return lake;
    }
  throw new Error('No pin on the grid makes a stream.');
}

describe('streams', () => {
  const lake = pinWithStream();
  const stream = lake.stream!;

  it('run downhill from the outlet, as wide as the flow gives', () => {
    expect(lake.limit).toBe('outlet');
    expect(stream.width).toBeCloseTo(4 * Math.sqrt(FLOW), 5);
    const { points, runs } = stream;
    for (let r = 0; r + 1 < runs.length; r++)
      for (let k = runs[r] + 1; k < runs[r + 1]; k++)
        expect(points[k * 3 + 2]).toBeLessThanOrEqual(points[(k - 1) * 3 + 2]);
    expect(stream.chunks.length).toBeGreaterThan(0);
  });

  it('draw into the stream map of a chunk they cross', () => {
    const p = Math.floor(stream.points.length / 6) * 3;
    const x = stream.points[p];
    const z = stream.points[p + 1];
    const cx = Math.round(x / SPAN);
    const cy = Math.round(z / SPAN);
    const offset = new Vector2(cx * (SIZE - 1), cy * (SIZE - 1));
    const heights = generateBiomeBlendedHeightMap(SIZE, SIZE, SEED, offset, INLAND, 0);
    const map = buildStreamMap(SIZE, SEED, offset, INLAND, 0, heights, [lake]);
    expect(map).not.toBeNull();

    const out: StreamSample = { coverage: 0, surface: 0, flowX: 0, flowZ: 0 };
    const fx = ((x - cx * SPAN) / SPAN + 0.5) * (SIZE - 1);
    const fy = ((cy * SPAN - z) / SPAN + 0.5) * (SIZE - 1);
    let best = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!sampleStreamMap(map!, Math.round(fx) + dx, Math.round(fy) + dy, out))
          continue;
        if (out.coverage <= best) continue;
        best = out.coverage;
        expect(out.surface).toBeCloseTo(stream.points[p + 2], 0);
        expect(Math.hypot(out.flowX, out.flowZ)).toBeGreaterThan(0.5);
      }
    expect(best).toBeGreaterThan(0.3);
  });

  it('leave chunks they do not reach without a stream map', () => {
    const far = new Vector2(1000 * (SIZE - 1), 0);
    const heights = generateBiomeBlendedHeightMap(SIZE, SIZE, SEED, far, INLAND, 0);
    expect(buildStreamMap(SIZE, SEED, far, INLAND, 0, heights, [lake])).toBeNull();
  });
});

describe('the stream channel', () => {
  // A 3² chunk with a stream down its middle column.
  const coverage = new Uint8Array([0, 255, 0, 0, 255, 0, 0, 255, 0]);
  const map: StreamMap = {
    size: 3,
    coverage,
    surface: new Float32Array(9),
    flow: new Int8Array(18),
    wet: new Uint8Array(9),
  };

  it('sinks a copy of the mesh heights under the stream, inside the apron', () => {
    const heights = new Float32Array(25).fill(10);
    const carved = carveStreams(heights, 5, 1, 3, coverage);
    expect(carved[2 + 1 * 5]).toBeCloseTo(10 - STREAM_CARVE);
    expect(carved[1 + 1 * 5]).toBe(10);
    expect(carved[2 + 0 * 5]).toBe(10);
    expect(heights.every((h) => h === 10)).toBe(true);
  });

  it('sinks the ground between samples as the mesh lies', () => {
    expect(streamCarveAt(map, 1, 1)).toBeCloseTo(STREAM_CARVE);
    expect(streamCarveAt(map, 0.5, 1)).toBeCloseTo(STREAM_CARVE / 2);
    expect(streamCarveAt(map, 0, 2)).toBe(0);
  });
});
