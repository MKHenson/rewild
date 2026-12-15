import { Vector2 } from 'rewild-common';
import { ClimateConfig, DEFAULT_CLIMATE, DEFAULT_CONTINENT } from './Biomes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { generateBiomeBlendedHeightMap } from './Noise';
import {
  STREAM_BANK_CLEAR,
  STREAM_CARVE,
  STREAM_CUT_MOST,
  STREAM_SURFACE_SINK,
  StreamMap,
  StreamSample,
  buildStreamMap,
  carveStreams,
  sampleStreamMap,
  streamCarve,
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
    const heights = generateBiomeBlendedHeightMap(
      SIZE,
      SIZE,
      SEED,
      offset,
      INLAND,
      0
    );
    const map = buildStreamMap(SIZE, SEED, offset, INLAND, 0, heights, [lake]);
    expect(map).not.toBeNull();

    const out: StreamSample = { coverage: 0, surface: 0, flowX: 0, flowZ: 0 };
    const fx = ((x - cx * SPAN) / SPAN + 0.5) * (SIZE - 1);
    const fy = ((cy * SPAN - z) / SPAN + 0.5) * (SIZE - 1);
    // The stream's fall per metre around the point. A texel a few metres off
    // the point sits that much higher or lower on the stream.
    const [before, after] = [p - 3, p + 3];
    const slope =
      Math.abs(stream.points[after + 2] - stream.points[before + 2]) /
      Math.hypot(
        stream.points[after] - stream.points[before],
        stream.points[after + 1] - stream.points[before + 1]
      );
    let best = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const tx = Math.round(fx) + dx;
        const ty = Math.round(fy) + dy;
        if (!sampleStreamMap(map!, tx, ty, out)) continue;
        if (out.coverage <= best) continue;
        best = out.coverage;
        const offPoint = Math.hypot(
          (tx - fx) * TERRAIN_METERS_PER_SAMPLE,
          (ty - fy) * TERRAIN_METERS_PER_SAMPLE
        );
        expect(Math.abs(out.surface - stream.points[p + 2])).toBeLessThan(
          slope * offPoint + 0.25
        );
        expect(Math.hypot(out.flowX, out.flowZ)).toBeGreaterThan(0.5);
      }
    expect(best).toBeGreaterThan(0.3);
  });

  it('leave chunks they do not reach without a stream map', () => {
    const far = new Vector2(1000 * (SIZE - 1), 0);
    const heights = generateBiomeBlendedHeightMap(
      SIZE,
      SIZE,
      SEED,
      far,
      INLAND,
      0
    );
    expect(
      buildStreamMap(SIZE, SEED, far, INLAND, 0, heights, [lake])
    ).toBeNull();
  });
});

describe('the stream channel', () => {
  // A 3² chunk, 5² with its apron, with a stream down its middle column,
  // its water above the ground at 10, so only the channel sinks it.
  const column = (x: number) =>
    new Uint8Array(25).map((_, i) => (i % 5 === x ? 255 : 0));
  const coverage = column(2);
  const surface = new Float32Array(25).fill(10.5);
  const map: StreamMap = {
    size: 3,
    coverage: new Uint8Array([0, 255, 0, 0, 255, 0, 0, 255, 0]),
    surface: new Float32Array(9).fill(10.5),
    flow: new Int8Array(18),
    wet: new Uint8Array(9),
    apronCoverage: coverage,
    apronSurface: surface,
  };
  const level = new Float32Array(9).fill(10);

  it('sinks a copy of the mesh heights under the stream, inside the apron', () => {
    const heights = new Float32Array(25).fill(10);
    const carved = carveStreams(heights, 5, 1, 3, coverage, surface);
    expect(carved[2 + 1 * 5]).toBeCloseTo(10 - STREAM_CARVE);
    expect(carved[1 + 1 * 5]).toBe(10);
    expect(carved[2 + 0 * 5]).toBe(10);
    expect(heights.every((h) => h === 10)).toBe(true);
  });

  it('cuts a bank standing above the water below it, out to past the edge', () => {
    const below = 10 - STREAM_SURFACE_SINK - STREAM_BANK_CLEAR;
    // Coverage 0.5 is the drawn edge; 0.35 lies a little past it.
    for (const c of [128, 90])
      expect(10.6 - streamCarve(c, 10.6, 10)).toBeCloseTo(below, 5);
    expect(streamCarve(4, 10.6, 10)).toBeLessThan(0.001);
    expect(streamCarve(0, 10.6, 10)).toBe(0);
    // Ground already below the water sinks by the channel alone.
    expect(streamCarve(128, 9, 10)).toBeCloseTo(STREAM_CARVE / 2);
  });

  it('cuts a high bank by no more than its most, leaving a shore', () => {
    expect(streamCarve(255, 15, 10)).toBeCloseTo(STREAM_CUT_MOST);
    const heights = new Float32Array(25).fill(15);
    const water = new Float32Array(25).fill(10);
    const carved = carveStreams(heights, 5, 1, 3, coverage, water);
    expect(carved[2 + 1 * 5]).toBeCloseTo(15 - STREAM_CUT_MOST);
    expect(carved[1 + 1 * 5]).toBeCloseTo(15 - STREAM_CUT_MOST);
  });

  it('brings a bank beside the cut down to the water', () => {
    const heights = new Float32Array(25).fill(10.6);
    const water = new Float32Array(25).fill(10);
    const carved = carveStreams(heights, 5, 1, 3, coverage, water);
    expect(carved[2 + 1 * 5]).toBeCloseTo(
      10 - STREAM_SURFACE_SINK - STREAM_BANK_CLEAR
    );
    expect(carved[1 + 1 * 5]).toBeCloseTo(10 - STREAM_SURFACE_SINK);
    expect(carved[0 + 0 * 5]).toBeCloseTo(10.6);
  });

  it('brings an edge sample down to a stream across the chunk edge', () => {
    const heights = new Float32Array(25).fill(10.6);
    const water = new Float32Array(25).fill(10);
    const carved = carveStreams(heights, 5, 1, 3, column(4), water);
    expect(carved[3 + 2 * 5]).toBeCloseTo(10 - STREAM_SURFACE_SINK);
    expect(carved[2 + 2 * 5]).toBeCloseTo(10.6);
  });

  it('sinks the ground between samples as the mesh lies', () => {
    expect(streamCarveAt(map, level, 1, 1)).toBeCloseTo(STREAM_CARVE);
    expect(streamCarveAt(map, level, 0.5, 1)).toBeCloseTo(STREAM_CARVE / 2);
    expect(streamCarveAt(map, level, 0, 2)).toBe(0);
  });
});
