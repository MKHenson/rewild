import { PouredLake, PouredStream } from '../terrain/WaterPours';
import {
  StreamPoint,
  buildStreamRibbon,
  nearestStreamPoint,
  streamSpeed,
} from './StreamRibbons';

function stream(
  points: number[],
  runs: number[],
  depth = 0.5,
  shares = new Array(points.length / 3).fill(1)
): PouredStream {
  return {
    width: 4,
    depth,
    flow: 2,
    points: new Float32Array(points),
    shares: new Float32Array(shares),
    runs: new Uint32Array(runs),
    chunks: new Int32Array(0),
    end: 'sea',
  };
}

// Three points down +x, the surface falling a metre each 10 m.
const straight = stream([0, 0, 10, 10, 0, 9, 20, 0, 8], [0, 3]);

describe('buildStreamRibbon', () => {
  // One row per point and one column across, as the grid is at its coarsest.
  const coarse = (s: PouredStream) => buildStreamRibbon(s, Infinity, Infinity);

  it('grids the ribbon into rows and columns', () => {
    const ribbon = buildStreamRibbon(straight, 0.5, 0.5)!;
    // 4 m across and 3.5 m drawn past each bank, in 0.5 m columns; 20 m in
    // 0.5 m rows.
    const across = Math.ceil((4 + 7) / 0.5) + 1;
    const rows = 20 / 0.5 + 1;
    expect(ribbon.vertices.length).toBe(rows * across * 3);
    expect(ribbon.indices.length).toBe((rows - 1) * (across - 1) * 6);
    expect(ribbon.uvs[0]).toBe(-2);
    expect(ribbon.uvs[(across - 1) * 2]).toBe(2);
    expect(ribbon.vertices[(rows - 1) * across * 3]).toBeCloseTo(20);
    expect(ribbon.vertices[(rows - 1) * across * 3 + 1]).toBeCloseTo(8);
    expect(ribbon.uvs[(rows - 1) * across * 2 + 1]).toBeCloseTo(20);
  });

  it('turns its rows gently through a sharp corner, so they do not cross', () => {
    const points: number[] = [];
    for (let i = 0; i <= 10; i++) points.push(i * 2, 0, 10);
    for (let i = 1; i <= 10; i++) points.push(20, i * 2, 10);
    const ribbon = coarse(stream(points, [0, points.length / 3]))!;
    const rows = ribbon.normals.length / 6;
    for (let r = 1; r < rows; r++) {
      const a = Math.atan2(ribbon.normals[r * 6 + 2], ribbon.normals[r * 6]);
      const b = Math.atan2(
        ribbon.normals[(r - 1) * 6 + 2],
        ribbon.normals[(r - 1) * 6]
      );
      expect(Math.abs(a - b)).toBeLessThan(Math.PI / 4);
    }
  });

  it('draws no margin past its banks at the ends of a run', () => {
    const ribbon = coarse(straight)!;
    expect(ribbon.shares[1]).toBe(0);
    expect(ribbon.shares[2 * 2 + 1]).toBe(1);
    expect(ribbon.shares[4 * 2 + 1]).toBe(0);
  });

  it('lays two vertices across each point at its surface', () => {
    const ribbon = coarse(straight)!;
    expect(ribbon.vertices.length).toBe(6 * 3);
    expect(ribbon.indices.length).toBe(2 * 6);
    expect(Array.from(ribbon.vertices.subarray(0, 6))).toEqual([
      0, 10, -2, 0, 10, 2,
    ]);
    expect(ribbon.vertices[3 * 2 + 1]).toBe(9);
  });

  it('measures across and downstream in its uvs, and points downstream', () => {
    const ribbon = coarse(straight)!;
    expect(Array.from(ribbon.uvs)).toEqual([-2, 0, 2, 0, -2, 10, 2, 10, -2, 20, 2, 20]);
    expect(ribbon.normals[0]).toBe(1);
    expect(ribbon.normals[2]).toBe(0);
  });

  it('carries the share of flow, and stretches downstream where it is slower', () => {
    const steep = [0, 0, 10, 10, 0, 9, 20, 0, 8];
    const full = coarse(stream(steep, [0, 3]))!;
    const ebbing = coarse(stream(steep, [0, 3], 0.5, [1, 0.5, 0]))!;
    expect(Array.from(ebbing.shares).filter((_, i) => i % 2 === 0)).toEqual([
      1, 1, 0.5, 0.5, 0, 0,
    ]);
    expect(ebbing.uvs[5]).toBeGreaterThan(full.uvs[5]);
    expect(ebbing.uvs[9] - ebbing.uvs[5]).toBeGreaterThan(ebbing.uvs[5]);
  });

  it('holds the drop per metre downstream in its normals', () => {
    const ribbon = coarse(straight)!;
    expect(ribbon.normals[1]).toBeCloseTo(0.1);
    expect(ribbon.normals[2 * 3 * 2 + 1]).toBeCloseTo(0.1);
  });

  it('leaves out runs of a single point', () => {
    const ribbon = coarse(
      stream([0, 0, 1, 5, 5, 1, 6, 5, 0], [0, 1, 3])
    )!;
    expect(ribbon.vertices.length).toBe(4 * 3);
    expect(coarse(stream([0, 0, 1], [0, 1]))).toBeNull();
  });
});

describe('streamSpeed', () => {
  it('runs faster down a steeper bed, within its limits', () => {
    const gentle = stream([0, 0, 10, 100, 0, 9.9], [0, 2]);
    const steep = stream([0, 0, 10, 100, 0, 5], [0, 2]);
    expect(streamSpeed(steep)).toBeGreaterThan(streamSpeed(gentle));
    expect(streamSpeed(stream([0, 0, 10, 100, 0, 10], [0, 2]))).toBe(0.2);
    expect(streamSpeed(stream([0, 0, 100, 1, 0, 0], [0, 2], 3))).toBe(4);
  });
});

describe('nearestStreamPoint', () => {
  it('finds the nearest point of any stream or pond within reach', () => {
    const lake = { stream: straight, ponds: [] } as unknown as PouredLake;
    const out: StreamPoint = { x: 0, y: 0, z: 0, distance: 0, flow: 0 };
    expect(nearestStreamPoint([lake], 11, 3, 10, out)).toBe(true);
    expect(out.x).toBe(10);
    expect(out.y).toBe(9);
    expect(out.distance).toBeCloseTo(Math.hypot(1, 3));
    expect(out.flow).toBe(2);
    expect(nearestStreamPoint([lake], 11, 30, 10, out)).toBe(false);
  });

  it('gives the flow the stream carries at that point', () => {
    const ebbing = stream([0, 0, 10, 10, 0, 9, 20, 0, 8], [0, 3], 0.5, [1, 0.5, 0]);
    const lake = { stream: ebbing, ponds: [] } as unknown as PouredLake;
    const out: StreamPoint = { x: 0, y: 0, z: 0, distance: 0, flow: 0 };
    nearestStreamPoint([lake], 10, 0, 1, out);
    expect(out.flow).toBe(1);
  });
});
