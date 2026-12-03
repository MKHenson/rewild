import { Matrix4, Vector3 } from 'rewild-common';
import { GltfSkeleton } from '../../core/GltfSkeleton';
import { Geometry } from '../../geometry/Geometry';

/** Floats per capsule: its start and end in bind space, and its radius. */
export const CAPSULE_STRIDE = 7;

const _bind = new Matrix4();
const _a = new Vector3();
const _b = new Vector3();
const _p = new Vector3();

/**
 * A capsule per joint round the vertices it drives most, in the bind space
 * the skin's vertices are in. A joint's capsule runs from the joint to the
 * middle of its children, or is a sphere at a joint with none. A joint that
 * drives no vertex gets radius 0. Posed by a joint's skin matrix, it bounds
 * that part of the body.
 */
export function buildHitCapsules(
  skeleton: GltfSkeleton,
  geometries: readonly Geometry[]
): Float32Array {
  const count = skeleton.names.length;
  const out = new Float32Array(count * CAPSULE_STRIDE);
  const at = new Float32Array(count * 3);
  for (let j = 0; j < count; j++) {
    _bind.fromArray(skeleton.inverseBindMatrices, j * 16).invert();
    const e = _bind.elements;
    at[j * 3] = e[12];
    at[j * 3 + 1] = e[13];
    at[j * 3 + 2] = e[14];
  }

  const children = new Uint16Array(count);
  for (let j = 0; j < count; j++) {
    const c = j * CAPSULE_STRIDE;
    out[c] = out[c + 3] = at[j * 3];
    out[c + 1] = out[c + 4] = at[j * 3 + 1];
    out[c + 2] = out[c + 5] = at[j * 3 + 2];
  }
  for (let j = 0; j < count; j++) {
    const parent = skeleton.parents[j];
    if (parent < 0) continue;
    const c = parent * CAPSULE_STRIDE;
    const n = ++children[parent];
    for (let k = 0; k < 3; k++)
      out[c + 3 + k] += (at[j * 3 + k] - out[c + 3 + k]) / n;
  }

  for (const geometry of geometries) {
    const { vertices, joints, weights } = geometry;
    if (!joints || !weights) continue;
    const n = vertices.length / 3;
    for (let v = 0; v < n; v++) {
      let joint = joints[v * 4];
      let weight = weights[v * 4];
      for (let k = 1; k < 4; k++)
        if (weights[v * 4 + k] > weight) {
          weight = weights[v * 4 + k];
          joint = joints[v * 4 + k];
        }
      if (joint >= count) continue;
      const c = joint * CAPSULE_STRIDE;
      _a.set(out[c], out[c + 1], out[c + 2]);
      _b.set(out[c + 3], out[c + 4], out[c + 5]);
      _p.set(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]);
      const d = Math.sqrt(segmentPointDistanceSq(_a, _b, _p));
      if (d > out[c + 6]) out[c + 6] = d;
    }
  }
  return out;
}

/** Squared distance from `p` to the segment from `a` to `b`. */
export function segmentPointDistanceSq(
  a: Vector3,
  b: Vector3,
  p: Vector3
): number {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const px = p.x;
  const py = p.y;
  const pz = p.z;
  const dx = b.x - ax;
  const dy = b.y - ay;
  const dz = b.z - az;
  const lengthSq = dx * dx + dy * dy + dz * dz;
  let t =
    lengthSq > 0
      ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / lengthSq
      : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t - px;
  const y = ay + dy * t - py;
  const z = az + dz * t - pz;
  return x * x + y * y + z * z;
}

/** The closest pair `segmentsClosest` found. */
export const closest = { s: 0, distanceSq: 0 };

/**
 * The closest points of segments p0–p1 and q0–q1: `closest.s` is how far
 * along p, 0 to 1, and `closest.distanceSq` the squared distance between them.
 */
export function segmentsClosest(
  p0: Vector3,
  p1: Vector3,
  q0: Vector3,
  q1: Vector3
): void {
  const p0x = p0.x;
  const p0y = p0.y;
  const p0z = p0.z;
  const q0x = q0.x;
  const q0y = q0.y;
  const q0z = q0.z;
  const d1x = p1.x - p0x;
  const d1y = p1.y - p0y;
  const d1z = p1.z - p0z;
  const d2x = q1.x - q0x;
  const d2y = q1.y - q0y;
  const d2z = q1.z - q0z;
  const rx = p0x - q0x;
  const ry = p0y - q0y;
  const rz = p0z - q0z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) {
    s = t = 0;
  } else if (a <= 1e-12) {
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  const x = p0x + d1x * s - (q0x + d2x * t);
  const y = p0y + d1y * s - (q0y + d2y * t);
  const z = p0z + d1z * s - (q0z + d2z * t);
  closest.s = s;
  closest.distanceSq = x * x + y * y + z * z;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
