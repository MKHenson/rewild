import { STREAM_SURFACE_SINK } from '../terrain/StreamMap';
import { PouredStream } from '../terrain/WaterPours';
import {
  CURTAIN_OVERLAP,
  MIN_CURTAIN_DROP,
  STREAM_DRAWN_MARGIN,
  buildCurtain,
  curtainHalfWidth,
  streamFalls,
} from './StreamCurtains';
import { buildStreamRibbon } from './StreamRibbons';

function stream(points: number[], runs?: number[], depth = 0.5): PouredStream {
  return {
    width: 4,
    depth,
    flow: 2,
    points: new Float32Array(points),
    shares: new Float32Array(points.length / 3).fill(1),
    runs: new Uint32Array(runs ?? [0, points.length / 3]),
    chunks: new Int32Array(0),
    end: 'sea',
  };
}

/** (x, z, surface) points down +x through (x, surface) pairs, every 0.5 m. */
function profile(...pairs: [number, number][]): number[] {
  const points: number[] = [];
  for (let k = 0; k + 1 < pairs.length; k++) {
    const [x0, y0] = pairs[k];
    const [x1, y1] = pairs[k + 1];
    const n = Math.max(1, Math.round((x1 - x0) / 0.5));
    for (let i = 0; i < n; i++)
      points.push(x0 + ((x1 - x0) * i) / n, 0, y0 + ((y1 - y0) * i) / n);
  }
  const [x, y] = pairs[pairs.length - 1];
  points.push(x, 0, y);
  return points;
}

/** The ribbon's surface `x` metres along a profile. */
function surfaceAt(pairs: [number, number][], x: number): number {
  for (let k = 0; k + 1 < pairs.length; k++)
    if (x <= pairs[k + 1][0]) {
      const [x0, y0] = pairs[k];
      const [x1, y1] = pairs[k + 1];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) - STREAM_SURFACE_SINK;
    }
  return pairs[pairs.length - 1][1] - STREAM_SURFACE_SINK;
}

// Level for 2 m, over a 15 m cliff, then gently on.
const cliffShape: [number, number][] = [
  [0, 20],
  [2, 20],
  [2.5, 5],
  [30, 4],
];
const cliff = stream(profile(...cliffShape));
// Down a 20 m face at 70 degrees, then gently on: steep, but not sheer.
const faceShape: [number, number][] = [
  [0, 30],
  [3, 30],
  [10.3, 10],
  [40, 9],
];
const face = stream(profile(...faceShape));
// Two cliffs with level ground between.
const stepsShape: [number, number][] = [
  [0, 40],
  [30, 39],
  [30.5, 30],
  [50, 29],
  [50.5, 20],
  [70, 19],
];
const steps = stream(profile(...stepsShape));

describe('streamFalls', () => {
  it('finds none where the ground falls gently', () => {
    expect(streamFalls(stream(profile([0, 10], [20, 8])), 1)).toHaveLength(0);
    expect(streamFalls(stream(profile([0, 20], [20, 10])), 1)).toHaveLength(0);
  });

  it('leaves the ground at the edge of a cliff and lands at its foot', () => {
    const [fall] = streamFalls(cliff, 1);
    expect(fall.lipAlong).toBeGreaterThan(1);
    expect(fall.lipAlong).toBeLessThanOrEqual(2);
    expect(fall.x).toBeCloseTo(fall.lipAlong);
    expect(fall.y).toBeCloseTo(surfaceAt(cliffShape, fall.lipAlong));
    expect(fall.drop).toBeGreaterThan(14);
    expect(fall.drop).toBeGreaterThan(MIN_CURTAIN_DROP);
    // 15 m down at about 2.2 m a second throws the water about 3.9 m out.
    expect(fall.footAlong).toBeGreaterThan(5);
    expect(fall.footAlong).toBeLessThan(7);
    expect(fall.footY).toBeCloseTo(surfaceAt(cliffShape, fall.footAlong), 1);
    expect(fall.footY).toBeCloseTo(fall.y - fall.drop);
    expect(fall.footX).toBeCloseTo(fall.footAlong);
  });

  it('slides down a steep face to its foot, not where it first lands', () => {
    const falls = streamFalls(face, 1);
    expect(falls).toHaveLength(1);
    const [fall] = falls;
    expect(fall.lipAlong).toBeLessThanOrEqual(3);
    expect(fall.footAlong).toBeGreaterThan(10);
    expect(fall.footAlong).toBeLessThan(12);
    expect(fall.drop).toBeGreaterThan(19);
  });

  it('keeps the sheet on or above the face, its time rising', () => {
    const [fall] = streamFalls(face, 1);
    const { line } = fall;
    for (let i = 0; i < line.length; i += 3)
      expect(line[i + 1]).toBeGreaterThanOrEqual(
        surfaceAt(faceShape, line[i]) - 0.05
      );
    for (let i = 3; i < line.length; i += 3)
      expect(line[i + 2]).toBeGreaterThanOrEqual(line[i - 1]);
  });

  it('throws the water further when it leaves faster', () => {
    const [slow] = streamFalls(cliff, 1);
    const [fast] = streamFalls(cliff, 3);
    expect(fast.speed).toBe(3);
    expect(fast.footAlong - fast.lipAlong).toBeGreaterThan(
      slow.footAlong - slow.lipAlong
    );
  });

  it('finds each steep stretch of a run, however far down it', () => {
    const falls = streamFalls(steps, 1);
    expect(falls).toHaveLength(2);
    expect(falls[0].lipAlong).toBeGreaterThan(28);
    expect(falls[1].lipAlong).toBeGreaterThan(falls[0].footAlong);
    expect(falls[1].lipAlong).toBeGreaterThan(48);
  });

  it('falls straight down past the end of its run', () => {
    const [fall] = streamFalls(stream(profile([0, 20], [2, 20], [2.5, 5])), 1);
    expect(fall.footAlong).toBeCloseTo(2.5);
    expect(fall.footY).toBeCloseTo(5 - STREAM_SURFACE_SINK, 1);
  });

  it('gives each fall the run it is on', () => {
    const first = profile([0, 10], [10, 9]);
    const points = [...first, ...profile(...cliffShape)];
    const n = first.length / 3;
    const falls = streamFalls(stream(points, [0, n, points.length / 3]), 1);
    expect(falls).toHaveLength(1);
    expect(falls[0].start).toBe(n);
  });
});

describe('buildCurtain', () => {
  const [fall] = streamFalls(face, 1);
  const sheet = buildCurtain(face, fall);
  const across = (sheet.uvs.findIndex((v, i) => i % 2 === 1 && v > 0) - 1) / 2;
  const rows = sheet.vertices.length / 3 / across;

  it('hangs from the lip to the foot', () => {
    expect(sheet.vertices[0]).toBeCloseTo(fall.x);
    expect(sheet.vertices[1]).toBeCloseTo(fall.y);
    expect(sheet.uvs[1]).toBe(0);
    const last = (rows - 1) * across;
    expect(sheet.vertices[last * 3 + 1]).toBeCloseTo(fall.footY);
    expect(sheet.uvs[last * 2 + 1]).toBeCloseTo(fall.seconds);
    expect(sheet.falls[last * 2]).toBeCloseTo(0);
    expect(sheet.falls[0]).toBeGreaterThan(fall.drop);
    expect(sheet.falls[last * 2 + 1]).toBeCloseTo(fall.drop);
  });

  it('spaces its rows about half a metre down the sheet', () => {
    for (let row = 1; row < rows; row++) {
      const a = (row - 1) * across * 3;
      const b = row * across * 3;
      const gap = Math.hypot(
        sheet.vertices[b] - sheet.vertices[a],
        sheet.vertices[b + 1] - sheet.vertices[a + 1]
      );
      expect(gap).toBeLessThanOrEqual(0.65);
    }
    expect(sheet.indices.length).toBe((rows - 1) * (across - 1) * 6);
  });

  it('spans the margin the ribbon draws at its lip', () => {
    expect(fall.share).toBe(1);
    expect(fall.margin).toBeGreaterThan(0);
    expect(curtainHalfWidth(fall)).toBeCloseTo(
      fall.width / 2 + STREAM_DRAWN_MARGIN * fall.margin
    );
    expect(sheet.uvs[0]).toBeCloseTo(-curtainHalfWidth(fall));
  });

  it('points its normals the way the water moves', () => {
    expect(sheet.normals[0]).toBeGreaterThan(0);
    const mid = Math.floor(rows / 2) * across * 3;
    expect(sheet.normals[mid + 1]).toBeLessThan(-0.5);
  });
});

describe('buildStreamRibbon under curtains', () => {
  it('leaves out each fall but its overlaps', () => {
    const falls = streamFalls(steps, 1);
    const gaps = [
      falls.map((f) => [f.lipAlong, f.footAlong] as [number, number]),
    ];
    const ribbon = buildStreamRibbon(steps, 0.5, Infinity, gaps)!;
    const xs = new Set<number>();
    for (let v = 0; v < ribbon.vertices.length; v += 6)
      xs.add(ribbon.vertices[v]);
    for (const [from, to] of gaps[0])
      for (const x of xs)
        expect(
          x <= from + CURTAIN_OVERLAP + 1e-4 || x >= to - CURTAIN_OVERLAP - 1e-4
        ).toBe(true);
    const strips = ribbon.vertices.length / 6 - ribbon.indices.length / 6;
    expect(strips).toBe(3);
  });

  it('fades out under the ends of each fall', () => {
    const falls = streamFalls(steps, 1);
    const gaps = [
      falls.map((f) => [f.lipAlong, f.footAlong] as [number, number]),
    ];
    const ribbon = buildStreamRibbon(steps, 0.5, Infinity, gaps)!;
    const [from, to] = gaps[0][0];
    const opacityAt = (x: number) => {
      let best = 0;
      for (let v = 0; v < ribbon.vertices.length / 3; v++)
        if (
          Math.abs(ribbon.vertices[v * 3] - x) <
          Math.abs(ribbon.vertices[best * 3] - x)
        )
          best = v;
      return ribbon.shares[best * 3 + 2];
    };
    expect(opacityAt(0)).toBe(1);
    expect(opacityAt(from)).toBeGreaterThan(0.95);
    expect(opacityAt(from + CURTAIN_OVERLAP)).toBe(0);
    expect(opacityAt(to - CURTAIN_OVERLAP)).toBe(0);
    expect(opacityAt(to)).toBeGreaterThan(0.95);
  });

  it('draws the whole run where nothing is left out', () => {
    const ribbon = buildStreamRibbon(cliff, 0.5, Infinity)!;
    expect(ribbon.vertices[0]).toBe(0);
  });
});
