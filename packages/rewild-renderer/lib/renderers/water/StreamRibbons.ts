import { Mesh } from '../../core/Mesh';
import { Transform } from '../../core/Transform';
import { Geometry } from '../../geometry/Geometry';
import { StreamPass } from '../../materials/StreamPass';
import { PouredLake, PouredStream, pouredWaters } from '../terrain/WaterPours';
import { WATER_INTERACTION_LAYER } from './ChunkWater';

// Manning's roughness of a natural channel, and the slowest and fastest a
// stream's surface moves, in metres a second.
const CHANNEL_ROUGHNESS = 0.035;
const MIN_SPEED = 0.2;
const MAX_SPEED = 4;
// Manning's speed goes as depth^(2/3), and depth as flow^0.4.
const SPEED_PER_SHARE_EXPONENT = (2 / 3) * 0.4;

export interface StreamRibbon {
  vertices: Float32Array;
  /** (metres across from the centre line at full flow, metres the water
   *  would run downstream at the stream's speed in the time it takes). */
  uvs: Float32Array;
  /** (share of the stream's flow, 0). */
  shares: Float32Array;
  /** The direction downstream, per vertex. */
  normals: Float32Array;
  indices: Uint32Array;
}

// Most metres between the ribbon's rows along a run and between its columns
// across, so its width swells and pinches smoothly and its bumps rise and
// fall between vertices (BUMP_SPACING in stream.wgsl), and the most columns. The columns span
// the widest the shader swells it to (SWELL_MOST in stream.wgsl), at least
// MIN_DRAWN_WIDTH across.
const ALONG_STEP = 0.5;
const ACROSS_STEP = 0.5;
const MAX_COLUMNS = 24;
const WIDEST_SWELL = 1.3;
const MIN_DRAWN_WIDTH = 2;

/**
 * A ribbon `stream.width` across along each run of `stream`, at its surface:
 * a grid of rows at most `alongStep` metres apart down each run, each of
 * columns at most `acrossStep` metres apart. Normals hold the direction
 * downstream in x and z, and in y the drop per metre along it. Where the
 * stream carries less of its flow it moves slower, so the distance
 * downstream in its uvs stretches by the stream's speed over the speed there:
 * ripples moving at the stream's speed in those units keep pace with it.
 */
export function buildStreamRibbon(
  stream: PouredStream,
  alongStep = ALONG_STEP,
  acrossStep = ACROSS_STEP
): StreamRibbon | null {
  const { points, runs, shares } = stream;
  const span = Math.max(stream.width, MIN_DRAWN_WIDTH) * WIDEST_SWELL;
  const columns = Math.min(
    MAX_COLUMNS,
    Math.max(1, Math.ceil(span / acrossStep))
  );
  const across = columns + 1;
  const segmentRows = (k: number) =>
    Math.max(
      1,
      Math.ceil(
        Math.hypot(
          points[(k + 1) * 3] - points[k * 3],
          points[(k + 1) * 3 + 1] - points[k * 3 + 1]
        ) / alongStep
      )
    );

  let rows = 0;
  let strips = 0;
  for (let r = 0; r + 1 < runs.length; r++) {
    const start = runs[r];
    const end = runs[r + 1];
    if (end - start < 2) continue;
    let n = 1;
    for (let k = start; k + 1 < end; k++) n += segmentRows(k);
    rows += n;
    strips += n - 1;
  }
  if (strips === 0) return null;

  const half = stream.width / 2;
  const speed = streamSpeed(stream);
  const count = rows * across;
  const vertices = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const shareUvs = new Float32Array(count * 2);
  const normals = new Float32Array(count * 3);
  const indices = new Uint32Array(strips * columns * 6);
  const tangents = new Float32Array(points.length);
  let v = 0;
  let q = 0;

  const row = (
    x: number,
    z: number,
    y: number,
    tx: number,
    tz: number,
    drop: number,
    share: number,
    along: number,
    last: boolean
  ) => {
    for (let c = 0; c < across; c++) {
      const s = -half + (2 * half * c) / columns;
      const o = v + c;
      vertices[o * 3] = x - tz * s;
      vertices[o * 3 + 1] = y;
      vertices[o * 3 + 2] = z + tx * s;
      uvs[o * 2] = s;
      uvs[o * 2 + 1] = along;
      shareUvs[o * 2] = share;
      normals[o * 3] = tx;
      normals[o * 3 + 1] = drop;
      normals[o * 3 + 2] = tz;
      if (!last && c < columns) {
        const a = o;
        const b = o + 1;
        const d = o + across;
        const e = o + across + 1;
        indices[q++] = a;
        indices[q++] = d;
        indices[q++] = b;
        indices[q++] = b;
        indices[q++] = d;
        indices[q++] = e;
      }
    }
    v += across;
  };

  for (let r = 0; r + 1 < runs.length; r++) {
    const start = runs[r];
    const end = runs[r + 1];
    if (end - start < 2) continue;
    for (let k = start; k < end; k++) {
      const prev = Math.max(k - 1, start);
      const next = Math.min(k + 1, end - 1);
      const tx = points[next * 3] - points[prev * 3];
      const tz = points[next * 3 + 1] - points[prev * 3 + 1];
      const length = Math.hypot(tx, tz) || 1;
      tangents[k * 3] = tx / length;
      tangents[k * 3 + 1] = tz / length;
      tangents[k * 3 + 2] =
        (points[prev * 3 + 2] - points[next * 3 + 2]) / length;
    }
    let along = 0;
    for (let k = start; k + 1 < end; k++) {
      const n = segmentRows(k);
      const length = Math.hypot(
        points[(k + 1) * 3] - points[k * 3],
        points[(k + 1) * 3 + 1] - points[k * 3 + 1]
      );
      const run =
        (length * speed) / speedAt((shares[k] + shares[k + 1]) / 2, speed);
      const lastSegment = k + 2 === end;
      for (let j = 0; j < n || (lastSegment && j === n); j++) {
        const t = j / n;
        const lerp = (a: number, b: number) => a + (b - a) * t;
        let tx = lerp(tangents[k * 3], tangents[(k + 1) * 3]);
        let tz = lerp(tangents[k * 3 + 1], tangents[(k + 1) * 3 + 1]);
        const turn = Math.hypot(tx, tz) || 1;
        tx /= turn;
        tz /= turn;
        row(
          lerp(points[k * 3], points[(k + 1) * 3]),
          lerp(points[k * 3 + 1], points[(k + 1) * 3 + 1]),
          lerp(points[k * 3 + 2], points[(k + 1) * 3 + 2]),
          tx,
          tz,
          lerp(tangents[k * 3 + 2], tangents[(k + 1) * 3 + 2]),
          lerp(shares[k], shares[k + 1]),
          along + run * t,
          lastSegment && j === n
        );
      }
      along += run;
    }
  }
  return { vertices, uvs, shares: shareUvs, normals, indices };
}

// Metres a second the surface moves where a stream moving at `speed` carries
// `share` of its flow.
function speedAt(share: number, speed: number): number {
  if (share >= 1) return speed;
  return Math.max(
    MIN_SPEED,
    speed * Math.pow(Math.max(share, 0), SPEED_PER_SHARE_EXPONENT)
  );
}

/** Metres a second `stream`'s surface moves: Manning's formula over its mean
 *  slope, with its depth as the hydraulic radius. */
export function streamSpeed(stream: PouredStream): number {
  const { points } = stream;
  let length = 0;
  let drop = 0;
  const { runs } = stream;
  for (let r = 0; r + 1 < runs.length; r++) {
    const start = runs[r];
    const end = runs[r + 1];
    if (end - start < 2) continue;
    drop += points[start * 3 + 2] - points[(end - 1) * 3 + 2];
    for (let k = start + 1; k < end; k++)
      length += Math.hypot(
        points[k * 3] - points[(k - 1) * 3],
        points[k * 3 + 1] - points[(k - 1) * 3 + 1]
      );
  }
  if (length <= 0) return MIN_SPEED;
  const slope = Math.max(drop, 0) / length;
  const speed =
    (Math.pow(stream.depth, 2 / 3) * Math.sqrt(slope)) / CHANNEL_ROUGHNESS;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

/** The nearest point on a stream, as nearestStreamPoint finds it. */
export interface StreamPoint {
  x: number;
  y: number;
  z: number;
  /** Metres from the point searched around, across the ground. */
  distance: number;
  /** Cubic metres a second the stream carries there. */
  flow: number;
}

/**
 * The point of the streams of `lakes` nearest world (`x`, `z`), within
 * `reach` metres, into `out`. False when none is that close.
 */
export function nearestStreamPoint(
  lakes: Iterable<PouredLake>,
  x: number,
  z: number,
  reach: number,
  out: StreamPoint
): boolean {
  let best = reach * reach;
  let found = false;
  for (const lake of pouredWaters(lakes)) {
    const stream = lake.stream;
    if (!stream) continue;
    const { points } = stream;
    for (let p = 0; p < points.length; p += 3) {
      const dx = points[p] - x;
      const dz = points[p + 1] - z;
      const d = dx * dx + dz * dz;
      if (d >= best) continue;
      best = d;
      found = true;
      out.x = points[p];
      out.y = points[p + 2];
      out.z = points[p + 1];
      out.flow = stream.flow * stream.shares[p / 3];
    }
  }
  if (found) out.distance = Math.sqrt(best);
  return found;
}

interface Ribbon {
  lake: PouredLake;
  mesh: Mesh;
  pass: StreamPass;
}

/** The ribbons of every poured stream, kept in step with the pours. */
export class StreamRibbons {
  private ribbons = new Map<string, Ribbon>();
  private version = -1;

  constructor(private readonly parent: Transform) {}

  /** Builds the ribbons of new streams and drops those of streams gone or
   *  poured again, once per `version` of the pours. */
  sync(lakes: readonly PouredLake[], version: number): void {
    if (version === this.version) return;
    this.version = version;
    const wanted = new Map<string, PouredLake>();
    for (const lake of pouredWaters(lakes))
      if (lake.stream) wanted.set(lake.key, lake);

    for (const [key, ribbon] of this.ribbons)
      if (wanted.get(key) !== ribbon.lake) {
        this.drop(ribbon);
        this.ribbons.delete(key);
      }

    for (const [key, lake] of wanted) {
      if (this.ribbons.has(key)) continue;
      const ribbon = this.build(lake);
      if (ribbon) this.ribbons.set(key, ribbon);
    }
  }

  private build(lake: PouredLake): Ribbon | null {
    const stream = lake.stream!;
    const built = buildStreamRibbon(stream);
    if (!built) return null;
    const geometry = new Geometry();
    geometry.vertices = built.vertices;
    geometry.uvs = built.uvs;
    geometry.uvs1 = built.shares;
    geometry.normals = built.normals;
    geometry.indices = built.indices;
    geometry.autoComputeBVH = false;
    const pass = new StreamPass();
    pass.stream.halfWidth = stream.width / 2;
    pass.stream.speed = streamSpeed(stream);
    const mesh = new Mesh(geometry, pass);
    mesh.castShadow = false;
    mesh.transform.layers.set(WATER_INTERACTION_LAYER);
    this.parent.addChild(mesh.transform);
    return { lake, mesh, pass };
  }

  private drop(ribbon: Ribbon): void {
    ribbon.mesh.transform.removeFromParent();
    ribbon.mesh.geometry.dispose();
    ribbon.pass.dispose();
  }

  dispose(): void {
    for (const ribbon of this.ribbons.values()) this.drop(ribbon);
    this.ribbons.clear();
    this.version = -1;
  }
}
