import { Geometry } from '../../geometry/Geometry';
import { GltfSkeleton } from '../../core/GltfSkeleton';
import { buildMassCentre } from './MassCentre';

// Two joints along +Y: a root at 0 and a child at 1.
function skeleton(): GltfSkeleton {
  const inverse = new Float32Array(32);
  for (let j = 0; j < 2; j++) {
    const m = j * 16;
    inverse[m] = inverse[m + 5] = inverse[m + 10] = inverse[m + 15] = 1;
  }
  inverse[16 + 13] = -1;
  return {
    names: ['root', 'end'],
    parents: new Int32Array([-1, 0]),
    translations: new Float32Array([0, 0, 0, 0, 1, 0]),
    rotations: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
    scales: new Float32Array([1, 1, 1, 1, 1, 1]),
    inverseBindMatrices: inverse,
    rootMatrix: new Float32Array([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ]),
  };
}

// A closed box from `min` to `max`, its faces wound outward.
function box(min: number[], max: number[], inward = false): Geometry {
  const geometry = new Geometry();
  const vertices: number[] = [];
  for (let i = 0; i < 8; i++)
    vertices.push(
      i & 1 ? max[0] : min[0],
      i & 2 ? max[1] : min[1],
      i & 4 ? max[2] : min[2]
    );
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const indices: number[] = [];
  for (const [a, b, c, d] of faces)
    if (inward) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  geometry.vertices = new Float32Array(vertices);
  geometry.indices = new Uint32Array(indices);
  return geometry;
}

describe('buildMassCentre', () => {
  it('finds the middle of the enclosed volume, with the nearest joint', () => {
    const centre = buildMassCentre(skeleton(), [
      box([-1, 0.5, 2], [1, 1.5, 4]),
    ]);
    expect(centre.x).toBeCloseTo(0);
    expect(centre.y).toBeCloseTo(1);
    expect(centre.z).toBeCloseTo(3);
    expect(centre.joint).toBe(1);
  });

  it('weighs by volume, not by vertices', () => {
    const big = box([0, 0, 0], [2, 2, 2]);
    const small = box([10, 0, 0], [10.2, 0.2, 0.2]);
    const centre = buildMassCentre(skeleton(), [big, small]);
    expect(centre.x).toBeLessThan(1.02);
  });

  it('gives the same middle for inward-facing triangles', () => {
    const centre = buildMassCentre(skeleton(), [
      box([-1, 0.5, 2], [1, 1.5, 4], true),
    ]);
    expect(centre.z).toBeCloseTo(3);
  });

  it('falls back to the middle of the surface when nothing is enclosed', () => {
    const geometry = new Geometry();
    geometry.vertices = new Float32Array([0, 0, 0, 3, 0, 0, 0, 0, 3]);
    geometry.indices = new Uint32Array([0, 1, 2]);
    const centre = buildMassCentre(skeleton(), [geometry]);
    expect(centre.x).toBeCloseTo(1);
    expect(centre.z).toBeCloseTo(1);
    expect(centre.joint).toBe(0);
  });
});
