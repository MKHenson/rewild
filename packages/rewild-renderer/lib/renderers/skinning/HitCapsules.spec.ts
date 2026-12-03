import { Vector3 } from 'rewild-common';
import { Geometry } from '../../geometry/Geometry';
import { GltfSkeleton } from '../../core/GltfSkeleton';
import { buildHitCapsules, closest, segmentsClosest } from './HitCapsules';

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

describe('buildHitCapsules', () => {
  it('runs each capsule from its joint to its child, round the vertices it drives most', () => {
    const geometry = new Geometry();
    geometry.vertices = new Float32Array([0.2, 0.5, 0, 0.1, 1.2, 0]);
    geometry.joints = new Uint16Array([0, 1, 0, 0, 1, 0, 0, 0]);
    geometry.weights = new Float32Array([0.8, 0.2, 0, 0, 1, 0, 0, 0]);
    const capsules = buildHitCapsules(skeleton(), [geometry]);
    expect(Array.from(capsules.slice(0, 6))).toEqual([0, 0, 0, 0, 1, 0]);
    expect(capsules[6]).toBeCloseTo(0.2);
    expect(Array.from(capsules.slice(7, 13))).toEqual([0, 1, 0, 0, 1, 0]);
    expect(capsules[13]).toBeCloseTo(Math.hypot(0.1, 0.2));
  });
});

describe('segmentsClosest', () => {
  it('finds where along the first segment the two pass closest', () => {
    segmentsClosest(
      new Vector3(-1, 0.5, 0),
      new Vector3(1, 0.5, 0),
      new Vector3(0, 0, -1),
      new Vector3(0, 0, 1)
    );
    expect(closest.s).toBeCloseTo(0.5);
    expect(closest.distanceSq).toBeCloseTo(0.25);
  });

  it('clamps to the ends', () => {
    segmentsClosest(
      new Vector3(2, 0, 0),
      new Vector3(3, 0, 0),
      new Vector3(0, 0, 0),
      new Vector3(0, 1, 0)
    );
    expect(closest.s).toBe(0);
    expect(closest.distanceSq).toBeCloseTo(4);
  });
});
