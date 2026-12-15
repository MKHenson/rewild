import { Mesh } from '../../core/Mesh';
import { Transform } from '../../core/Transform';
import { Geometry } from '../../geometry/Geometry';
import { CurtainPass } from '../../materials/CurtainPass';
import { StreamPass } from '../../materials/StreamPass';
import { PouredLake, PouredStream, pouredWaters } from '../terrain/WaterPours';
import { WATER_INTERACTION_LAYER } from './ChunkWater';
import {
  CURTAIN_OVERLAP,
  STREAM_DRAWN_MARGIN,
  StreamFall,
  buildCurtain,
  drawnMarginShare,
  streamFalls,
} from './StreamCurtains';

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
  /** (share of the stream's flow, share of DRAWN_MARGIN drawn: none at a
   *  run's ends, opacity: none where it runs under a curtain's ends). */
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
const WIDEST_SWELL = 1;
// Metres each side the shader draws it past its width. It grows from none
// over the metres from a run's ends, so it does not reach past where the
// stream meets a lake.
const DRAWN_MARGIN = STREAM_DRAWN_MARGIN;
const MIN_DRAWN_WIDTH = 2;

/**
 * A ribbon `stream.width` across along each run of `stream`, at its surface:
 * a grid of rows at most `alongStep` metres apart down each run, each of
 * columns at most `acrossStep` metres apart. Rows lie across the direction
 * over half the drawn width either side, so on a tight bend they do not
 * cross. Normals hold the direction
 * downstream in x and z, and in y the drop per metre along it. Where the
 * stream carries less of its flow it moves slower, so the distance
 * downstream in its uvs stretches by the stream's speed over the speed there:
 * ripples moving at the stream's speed in those units keep pace with it.
 * Run r leaves out the rows within each of `gaps[r]`, metres over the
 * ground from its first point, but CURTAIN_OVERLAP at each end: a curtain
 * draws the water there. Over each overlap it fades out under the curtain.
 */
export function buildStreamRibbon(
  stream: PouredStream,
  alongStep = ALONG_STEP,
  acrossStep = ACROSS_STEP,
  gaps: readonly (readonly (readonly [number, number])[] | undefined)[] = []
): StreamRibbon | null {
  const { points, runs, shares } = stream;
  const span =
    (Math.max(stream.width, MIN_DRAWN_WIDTH) + 2 * DRAWN_MARGIN) * WIDEST_SWELL;
  const columns = Math.min(
    MAX_COLUMNS,
    Math.max(1, Math.ceil(span / acrossStep))
  );
  const across = columns + 1;
  const speed = streamSpeed(stream);
  const tangents = new Float32Array(points.length);
  // Per row: x, z, y, tx, tz, drop, share, along, margin, opacity.
  const rowData: number[] = [];
  const stripRows: number[] = [];

  for (let r = 0; r + 1 < runs.length; r++) {
    const start = runs[r];
    const end = runs[r + 1];
    if (end - start < 2) continue;
    const at = new Float64Array(end - start);
    for (let k = start + 1; k < end; k++)
      at[k - start] =
        at[k - start - 1] +
        Math.hypot(
          points[k * 3] - points[(k - 1) * 3],
          points[k * 3 + 1] - points[(k - 1) * 3 + 1]
        );
    let back = start;
    let ahead = start;
    for (let k = start; k < end; k++) {
      const prev = Math.max(k - 1, start);
      const next = Math.min(k + 1, end - 1);
      const here = at[k - start];
      while (here - at[back - start] > span / 2) back++;
      while (ahead + 1 < end && at[ahead - start] - here < span / 2) ahead++;
      const from = Math.min(back, prev);
      const to = Math.max(ahead, next);
      const tx = points[to * 3] - points[from * 3];
      const tz = points[to * 3 + 1] - points[from * 3 + 1];
      const turn = Math.hypot(tx, tz) || 1;
      const length =
        Math.hypot(
          points[next * 3] - points[prev * 3],
          points[next * 3 + 1] - points[prev * 3 + 1]
        ) || 1;
      tangents[k * 3] = tx / turn;
      tangents[k * 3 + 1] = tz / turn;
      tangents[k * 3 + 2] =
        (points[prev * 3 + 2] - points[next * 3 + 2]) / length;
    }
    const runGaps = gaps[r] ?? [];
    const inGap = (here: number) =>
      runGaps.some(
        ([from, to]) =>
          here > from + CURTAIN_OVERLAP && here < to - CURTAIN_OVERLAP
      );
    // The opacity `here`: none at the far end of each overlap.
    const opacityAt = (here: number): number => {
      let opacity = 1;
      for (const [from, to] of runGaps) {
        if (here > from && here <= from + CURTAIN_OVERLAP)
          opacity = Math.min(
            opacity,
            ease((from + CURTAIN_OVERLAP - here) / CURTAIN_OVERLAP)
          );
        if (here >= to - CURTAIN_OVERLAP && here < to)
          opacity = Math.min(
            opacity,
            ease((here - to + CURTAIN_OVERLAP) / CURTAIN_OVERLAP)
          );
      }
      return opacity;
    };
    let rows = 0;
    const endStrip = () => {
      if (rows < 2) rowData.length -= rows * ROW_FLOATS;
      else stripRows.push(rows);
      rows = 0;
    };
    let along = 0;
    let ground = 0;
    for (let k = start; k + 1 < end; k++) {
      const length = Math.hypot(
        points[(k + 1) * 3] - points[k * 3],
        points[(k + 1) * 3 + 1] - points[k * 3 + 1]
      );
      const n = Math.max(1, Math.ceil(length / alongStep));
      const run =
        (length * speed) / speedAt((shares[k] + shares[k + 1]) / 2, speed);
      const lastSegment = k + 2 === end;
      // The regular rows, and a row on each edge of a gap in this segment,
      // so the ribbon reaches the end of each overlap to fade out over it.
      const ts: number[] = [];
      for (let j = 0; j < n || (lastSegment && j === n); j++) ts.push(j / n);
      if (length > 0)
        for (const [from, to] of runGaps)
          for (const edge of [from + CURTAIN_OVERLAP, to - CURTAIN_OVERLAP]) {
            const t = (edge - ground) / length;
            if (t > 0 && t < 1 && ts.every((u) => Math.abs(u - t) > 1e-6))
              ts.push(t);
          }
      ts.sort((a, b) => a - b);
      for (const t of ts) {
        const here = ground + length * t;
        if (inGap(here)) {
          endStrip();
          continue;
        }
        const lerp = (a: number, b: number) => a + (b - a) * t;
        const opacity = opacityAt(here);
        let tx = lerp(tangents[k * 3], tangents[(k + 1) * 3]);
        let tz = lerp(tangents[k * 3 + 1], tangents[(k + 1) * 3 + 1]);
        const turn = Math.hypot(tx, tz) || 1;
        tx /= turn;
        tz /= turn;
        rowData.push(
          lerp(points[k * 3], points[(k + 1) * 3]),
          lerp(points[k * 3 + 1], points[(k + 1) * 3 + 1]),
          lerp(points[k * 3 + 2], points[(k + 1) * 3 + 2]),
          tx,
          tz,
          lerp(tangents[k * 3 + 2], tangents[(k + 1) * 3 + 2]),
          lerp(shares[k], shares[k + 1]),
          along + run * t,
          drawnMarginShare(here, at[end - 1 - start]),
          opacity
        );
        rows++;
      }
      along += run;
      ground += length;
    }
    endStrip();
  }

  const rows = rowData.length / ROW_FLOATS;
  const strips = rows - stripRows.length;
  if (strips <= 0) return null;

  const half = stream.width / 2;
  const count = rows * across;
  const vertices = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const shareUvs = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const indices = new Uint32Array(strips * columns * 6);
  let q = 0;
  let row = 0;
  for (const n of stripRows) {
    for (let i = 0; i < n; i++, row++) {
      const p = row * ROW_FLOATS;
      const [x, z, y, tx, tz, drop, share, along, margin, opacity] =
        rowData.slice(p, p + ROW_FLOATS);
      for (let c = 0; c < across; c++) {
        const s = -half + (2 * half * c) / columns;
        const o = row * across + c;
        vertices[o * 3] = x - tz * s;
        vertices[o * 3 + 1] = y;
        vertices[o * 3 + 2] = z + tx * s;
        uvs[o * 2] = s;
        uvs[o * 2 + 1] = along;
        shareUvs[o * 3] = share;
        shareUvs[o * 3 + 1] = margin;
        shareUvs[o * 3 + 2] = opacity;
        normals[o * 3] = tx;
        normals[o * 3 + 1] = drop;
        normals[o * 3 + 2] = tz;
        if (i + 1 < n && c < columns) {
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
    }
  }
  return { vertices, uvs, shares: shareUvs, normals, indices };
}

const ROW_FLOATS = 10;

// Smoothstep of `x` clamped to 0..1.
function ease(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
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

interface Curtain {
  mesh: Mesh;
  pass: CurtainPass;
}

interface Ribbon {
  lake: PouredLake;
  mesh: Mesh | null;
  pass: StreamPass | null;
  falls: StreamFall[];
  curtains: Curtain[];
}

/** A fall, with the stream it is part of. */
export interface PouredFall {
  stream: PouredStream;
  fall: StreamFall;
}

/** A stream, with its falls in order down each run. */
export interface StreamWithFalls {
  stream: PouredStream;
  falls: readonly StreamFall[];
}

/** The ribbons and curtains of every poured stream, kept in step with the
 *  pours. */
export class StreamRibbons {
  private ribbons = new Map<string, Ribbon>();
  private version = -1;
  private _falls: PouredFall[] = [];
  private _streams: StreamWithFalls[] = [];
  /** Counts the times the falls changed. */
  fallsVersion = 0;

  /** Every fall of every stream. */
  get falls(): readonly PouredFall[] {
    return this._falls;
  }

  /** Every stream drawn, with its falls. Changes with `fallsVersion`. */
  get streams(): readonly StreamWithFalls[] {
    return this._streams;
  }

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
      this.ribbons.set(key, this.build(lake));
    }

    this._falls = [];
    this._streams = [];
    for (const ribbon of this.ribbons.values()) {
      const stream = ribbon.lake.stream!;
      this._streams.push({ stream, falls: ribbon.falls });
      for (const fall of ribbon.falls) this._falls.push({ stream, fall });
    }
    this.fallsVersion++;
  }

  private build(lake: PouredLake): Ribbon {
    const stream = lake.stream!;
    const speed = streamSpeed(stream);
    const falls = streamFalls(stream, speed);
    const gaps: [number, number][][] = [];
    for (const fall of falls) {
      let r = 0;
      while (stream.runs[r] !== fall.start) r++;
      (gaps[r] ??= []).push([fall.lipAlong, fall.footAlong]);
    }
    const ribbon: Ribbon = {
      lake,
      mesh: null,
      pass: null,
      falls,
      curtains: [],
    };
    const built = buildStreamRibbon(stream, ALONG_STEP, ACROSS_STEP, gaps);
    if (built) {
      const pass = new StreamPass();
      pass.stream.halfWidth = stream.width / 2;
      pass.stream.speed = speed;
      ribbon.pass = pass;
      ribbon.mesh = this.add(
        built.vertices,
        built.uvs,
        built.shares,
        built.normals,
        built.indices,
        pass
      );
    }
    for (const fall of falls) {
      const sheet = buildCurtain(stream, fall);
      const pass = new CurtainPass();
      pass.curtain.halfWidth = stream.width / 2;
      pass.curtain.margin = fall.margin;
      pass.curtain.share = fall.share;
      pass.curtain.speed = fall.speed;
      pass.curtain.drop = fall.drop;
      const mesh = this.add(
        sheet.vertices,
        sheet.uvs,
        sheet.falls,
        sheet.normals,
        sheet.indices,
        pass
      );
      ribbon.curtains.push({ mesh, pass });
    }
    return ribbon;
  }

  private add(
    vertices: Float32Array,
    uvs: Float32Array,
    uvs1: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    pass: StreamPass | CurtainPass
  ): Mesh {
    const geometry = new Geometry();
    geometry.vertices = vertices;
    geometry.uvs = uvs;
    geometry.uvs1 = uvs1;
    geometry.normals = normals;
    geometry.indices = indices;
    geometry.autoComputeBVH = false;
    const mesh = new Mesh(geometry, pass);
    mesh.castShadow = false;
    mesh.transform.layers.set(WATER_INTERACTION_LAYER);
    this.parent.addChild(mesh.transform);
    return mesh;
  }

  private drop(ribbon: Ribbon): void {
    const meshes = ribbon.curtains.map((c) => c.mesh);
    if (ribbon.mesh) meshes.push(ribbon.mesh);
    for (const mesh of meshes) {
      mesh.transform.removeFromParent();
      mesh.geometry.dispose();
    }
    ribbon.pass?.dispose();
    for (const curtain of ribbon.curtains) curtain.pass.dispose();
  }

  dispose(): void {
    for (const ribbon of this.ribbons.values()) this.drop(ribbon);
    this.ribbons.clear();
    this._falls = [];
    this._streams = [];
    this.fallsVersion++;
    this.version = -1;
  }
}
