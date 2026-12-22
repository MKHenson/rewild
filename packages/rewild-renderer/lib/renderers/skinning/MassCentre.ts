import { Matrix4 } from 'rewild-common';
import { GltfSkeleton } from '../../core/GltfSkeleton';
import { Geometry } from '../../geometry/Geometry';

/** The middle of a skin's mass in bind space, and the joint it moves with. */
export interface MassCentre {
  x: number;
  y: number;
  z: number;
  /** The joint nearest it in bind space; its skin matrix poses the centre. */
  joint: number;
}

const _bind = new Matrix4();

/**
 * The middle of the volume the skin's triangles enclose, in the bind space its
 * vertices are in. A mesh that encloses none falls back to the middle of its
 * surface, then of its vertices.
 */
export function buildMassCentre(
  skeleton: GltfSkeleton,
  geometries: readonly Geometry[]
): MassCentre {
  let volume = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  let area = 0;
  let ax = 0;
  let ay = 0;
  let az = 0;
  let points = 0;
  let px = 0;
  let py = 0;
  let pz = 0;
  for (const { vertices, indices } of geometries) {
    const n = vertices.length / 3;
    for (let i = 0; i < n; i++) {
      px += vertices[i * 3];
      py += vertices[i * 3 + 1];
      pz += vertices[i * 3 + 2];
    }
    points += n;
    const corners = indices ? indices.length : n;
    for (let t = 0; t + 2 < corners; t += 3) {
      const a = (indices ? indices[t] : t) * 3;
      const b = (indices ? indices[t + 1] : t + 1) * 3;
      const c = (indices ? indices[t + 2] : t + 2) * 3;
      const x0 = vertices[a];
      const y0 = vertices[a + 1];
      const z0 = vertices[a + 2];
      const x1 = vertices[b];
      const y1 = vertices[b + 1];
      const z1 = vertices[b + 2];
      const x2 = vertices[c];
      const y2 = vertices[c + 1];
      const z2 = vertices[c + 2];
      const tet =
        (x0 * (y1 * z2 - z1 * y2) -
          y0 * (x1 * z2 - z1 * x2) +
          z0 * (x1 * y2 - y1 * x2)) /
        6;
      volume += tet;
      vx += (tet * (x0 + x1 + x2)) / 4;
      vy += (tet * (y0 + y1 + y2)) / 4;
      vz += (tet * (z0 + z1 + z2)) / 4;
      const ux = x1 - x0;
      const uy = y1 - y0;
      const uz = z1 - z0;
      const wx = x2 - x0;
      const wy = y2 - y0;
      const wz = z2 - z0;
      const face =
        Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
      area += face;
      ax += (face * (x0 + x1 + x2)) / 3;
      ay += (face * (y0 + y1 + y2)) / 3;
      az += (face * (z0 + z1 + z2)) / 3;
    }
  }

  const out: MassCentre = { x: 0, y: 0, z: 0, joint: 0 };
  // Inward-facing triangles give the same middle from a negative volume.
  if (Math.abs(volume) > 1e-12) {
    out.x = vx / volume;
    out.y = vy / volume;
    out.z = vz / volume;
  } else if (area > 0) {
    out.x = ax / area;
    out.y = ay / area;
    out.z = az / area;
  } else if (points > 0) {
    out.x = px / points;
    out.y = py / points;
    out.z = pz / points;
  }

  let best = Infinity;
  for (let j = 0; j < skeleton.names.length; j++) {
    _bind.fromArray(skeleton.inverseBindMatrices, j * 16).invert();
    const e = _bind.elements;
    const d = Math.hypot(e[12] - out.x, e[13] - out.y, e[14] - out.z);
    if (d >= best) continue;
    best = d;
    out.joint = j;
  }
  return out;
}
