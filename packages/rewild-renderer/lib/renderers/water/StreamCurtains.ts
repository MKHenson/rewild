import { STREAM_SURFACE_SINK } from '../terrain/StreamMap';
import { PouredStream } from '../terrain/WaterPours';

/** Metres a second² the water falls at. */
const GRAVITY = 9.8;
/** Least metres a curtain falls. Water that falls less stays in the ribbon. */
export const MIN_CURTAIN_DROP = 0.5;
/** Metres the ribbon runs on under each end of a curtain. */
export const CURTAIN_OVERLAP = 0.5;
/** Metres each side a stream draws past its width (DRAWN_MARGIN in
 *  stream.wgsl and curtain.wgsl), and the metres from a run's ends over which
 *  that grows from none. */
export const STREAM_DRAWN_MARGIN = 3.5;
export const STREAM_MARGIN_TAPER = 8;

/** Share of STREAM_DRAWN_MARGIN drawn `here` metres along a run `length`
 *  metres long: none at its ends. */
export function drawnMarginShare(here: number, length: number): number {
  const m = Math.min(
    Math.max(Math.min(here, length - here), 0) / STREAM_MARGIN_TAPER,
    1
  );
  return m * m * (3 - 2 * m);
}
/** Drop per metre from which the water slides down the ground as a curtain,
 *  about 40 degrees, and below which it eases back into the ribbon. */
export const CLING_SLOPE = 0.85;
const EASE_SLOPE = 0.6;
// Metres of eased ground that end a curtain: a shorter ledge it crosses.
const EASE_RUN = 1.5;
// Metres the sheet lies above the stream's surface where it clings.
const CLING_LIFT = 0.08;
// Share of its speed² sliding water loses per metre, so it stops speeding
// up at a few tens of metres a second.
const CLING_DRAG = 0.05;
// Metres between the places tried for a lip, and the metres ahead that must
// fall CLING_SLOPE per metre before one is tried.
const LIP_STEP = 0.25;
const LIP_LOOK = 1;
// Most seconds a curtain falls, and the most metres the water moves in one
// step of its fall.
const MAX_FALL_SECONDS = 12;
const STEP_METRES = 0.05;
// Metres along the sheet between the samples of its middle line.
const LINE_STEP = 0.1;
// Most metres between the sheet's rows down its arc and its columns across,
// and the most columns.
const ROW_STEP = 0.5;
const ACROSS_STEP = 0.5;
const MAX_COLUMNS = 24;
// Least metres across a curtain is drawn (MIN_DRAWN_WIDTH in stream.rs), and
// the share it widens by from its lip to its foot (SPREAD in curtain.wgsl).
const MIN_DRAWN_WIDTH = 2;
/** Share a curtain widens by from its lip to its foot. */
export const CURTAIN_SPREAD = 0.25;
const SPREAD = CURTAIN_SPREAD;

/** Where a stream's water leaves the ribbon as a curtain, and where it lands. */
export interface StreamFall {
  /** The run's first point in the stream's points. */
  start: number;
  /** The run's end in the stream's points, past its last point. */
  end: number;
  /** Cubic metres a second it carries. */
  flow: number;
  /** Metres across the water at its lip, without the drawn margin. */
  width: number;
  /** Share of the stream's flow at the lip. */
  share: number;
  /** Share of STREAM_DRAWN_MARGIN the ribbon draws at the lip. */
  margin: number;
  /** Metres a second the water leaves the lip at, over the ground. */
  speed: number;
  /** Metres from the lip down to the foot. */
  drop: number;
  /** Metres over the ground along the run to the lip, and to the foot. */
  lipAlong: number;
  footAlong: number;
  /** Seconds the water takes from the lip to the foot. */
  seconds: number;
  /** World position of the lip. */
  x: number;
  y: number;
  z: number;
  /** World position of the foot, where the sheet meets the stream. */
  footX: number;
  footY: number;
  footZ: number;
  /** The sheet's middle line: per sample, metres along the run over the
   *  ground, world height, and seconds since the water left the lip. */
  line: Float32Array;
}

/** A curtain's sheet, in the layout CurtainPass draws. */
export interface CurtainSheet {
  vertices: Float32Array;
  /** (metres across from the middle, seconds since the water left the lip). */
  uvs: Float32Array;
  /** (metres down the sheet to its foot, metres fallen). */
  falls: Float32Array;
  /** The direction the water moves in, per vertex. */
  normals: Float32Array;
  indices: Uint32Array;
}

/** A point on a run's path: world x and z, the surface, and the direction
 *  over the ground. */
interface PathPoint {
  x: number;
  z: number;
  surface: number;
  tx: number;
  tz: number;
}

/** A run's points and the metres over the ground to each from its start. */
class RunPath {
  readonly along: Float64Array;
  // The segment last looked up: lookups mostly move a little down the run.
  private cursor = 0;

  constructor(
    readonly points: Float32Array,
    readonly start: number,
    readonly end: number
  ) {
    this.along = new Float64Array(end - start);
    for (let k = start + 1; k < end; k++)
      this.along[k - start] =
        this.along[k - start - 1] +
        Math.hypot(
          points[k * 3] - points[(k - 1) * 3],
          points[k * 3 + 1] - points[(k - 1) * 3 + 1]
        );
  }

  get length(): number {
    return this.along[this.along.length - 1];
  }

  /** The first point of the segment last looked up. */
  get point(): number {
    return this.start + this.cursor;
  }

  /** The point `s` metres along the run into `out`, held at its ends. Its
   *  direction is that of the segment it lies on. */
  at(s: number, out: PathPoint): void {
    const { points, along, start } = this;
    const clamped = Math.min(Math.max(s, 0), this.length);
    const last = along.length - 2;
    let low = Math.min(this.cursor, last);
    while (low > 0 && along[low] > clamped) low--;
    while (low < last && along[low + 1] <= clamped) low++;
    this.cursor = low;
    const high = low + 1;
    const k = start + low;
    const dx = points[(k + 1) * 3] - points[k * 3];
    const dz = points[(k + 1) * 3 + 1] - points[k * 3 + 1];
    const length = along[high] - along[low];
    const t = length > 0 ? (clamped - along[low]) / length : 0;
    if (length > 0) {
      out.tx = dx / length;
      out.tz = dz / length;
    }
    out.x = points[k * 3] + dx * t;
    out.z = points[k * 3 + 1] + dz * t;
    out.surface =
      points[k * 3 + 2] + (points[(k + 1) * 3 + 2] - points[k * 3 + 2]) * t;
  }

  /** Height of the ribbon's surface `s` metres along: level past the ends. */
  ground(s: number, at: PathPoint): number {
    this.at(s, at);
    return at.surface - STREAM_SURFACE_SINK;
  }
}

/** The water's path from a lip: its middle line, and where it ended. */
interface Flight {
  line: number[];
  foot: number;
  footY: number;
  seconds: number;
}

/**
 * Follows water leaving the ribbon `lip` metres along `path` at `speed` over
 * the ground. Where the ground falls away faster than it falls it flies,
 * under gravity. Where it lands on ground steeper than EASE_SLOPE it slides
 * down it, speeding up under gravity against drag. It ends at the first
 * EASE_RUN metres of gentler ground, or at the run's end, past which it falls
 * straight down.
 */
function fly(path: RunPath, lip: number, speed: number, at: PathPoint): Flight {
  const length = path.length;
  let s = lip;
  let y = path.ground(lip, at);
  let vh = speed;
  let vy = 0;
  let airborne = false;
  let seconds = 0;
  let easedFrom = -1;
  let easedY = y;
  let easedT = 0;
  const line = [s, y, 0];
  let sinceSample = 0;

  while (seconds < MAX_FALL_SECONDS) {
    const v = Math.sqrt(vh * vh + vy * vy);
    const dt = STEP_METRES / Math.max(v, 1);
    const past = s >= length;
    if (airborne) {
      const ns = past ? s : Math.min(s + vh * dt, length);
      const nvy = vy - GRAVITY * dt;
      const ny = y + ((vy + nvy) / 2) * dt;
      const ground = path.ground(ns, at);
      sinceSample += Math.sqrt((ns - s) * (ns - s) + (ny - y) * (ny - y));
      seconds += dt;
      if (ny <= ground) {
        // Lands: keeps its speed, turned along the ground.
        const run = Math.max(ns - s, 1e-4);
        const slope = Math.max(
          (path.ground(ns, at) - path.ground(ns + run, at)) / run,
          0
        );
        const along = Math.sqrt(vh * vh + nvy * nvy);
        vh = along / Math.sqrt(1 + slope * slope);
        vy = -vh * slope;
        s = ns;
        y = ground;
        airborne = false;
      } else {
        s = ns;
        y = ny;
        vy = nvy;
      }
    } else {
      if (past) break;
      const ds = Math.min(vh * dt, length - s);
      const ns = s + ds;
      const ground = path.ground(ns, at);
      const falls = y - ground;
      // Leaves the ground where it falls away faster than the water would.
      if (falls > -vy * dt + (GRAVITY * dt * dt) / 2) {
        airborne = true;
        continue;
      }
      const slope = falls / Math.max(ds, 1e-6);
      if (slope < EASE_SLOPE) {
        if (easedFrom < 0) {
          easedFrom = s;
          easedY = y;
          easedT = seconds;
        }
        if (ns - easedFrom >= EASE_RUN) {
          return finish(line, easedFrom, easedY, easedT);
        }
      } else easedFrom = -1;
      const sin = slope / Math.sqrt(1 + slope * slope);
      const along = Math.sqrt(vh * vh + vy * vy);
      const step = Math.sqrt(ds * ds + falls * falls);
      const v2 = Math.max(
        along * along +
          2 * GRAVITY * Math.max(falls, 0) -
          CLING_DRAG * along * along * step,
        speed * speed
      );
      const next = Math.sqrt(v2);
      vh = next * Math.sqrt(1 - sin * sin);
      vy = -next * sin;
      sinceSample += step;
      seconds += step / Math.max((along + next) / 2, 1e-3);
      s = ns;
      y = ground;
    }
    if (sinceSample >= LINE_STEP) {
      sinceSample = 0;
      line.push(s, airborne ? y : y + CLING_LIFT, seconds);
    }
  }
  if (easedFrom >= 0) return finish(line, easedFrom, easedY, easedT);
  return finish(line, s, y, seconds);
}

// Cuts `line` at `foot` metres along, ending it there at height `y`.
function finish(
  line: number[],
  foot: number,
  y: number,
  seconds: number
): Flight {
  let n = line.length;
  while (n > 3 && line[n - 3] > foot + 1e-6) n -= 3;
  while (n > 3 && line[n - 1] >= seconds) n -= 3;
  line.length = n;
  line.push(foot, y, seconds);
  return { line, foot, footY: y, seconds };
}

/**
 * The falls of each run of `stream` with two points or more, in order down
 * each run. Water leaves the ribbon at the first place, past the last fall's
 * foot, where it falls MIN_CURTAIN_DROP or more before it settles again: off
 * an edge the ground falls away from, or down ground steeper than
 * CLING_SLOPE. It leaves at the speed its depth gives, or `speed` if faster.
 */
export function streamFalls(stream: PouredStream, speed: number): StreamFall[] {
  const { points, runs, shares } = stream;
  const falls: StreamFall[] = [];
  const at: PathPoint = { x: 0, z: 0, surface: 0, tx: 1, tz: 0 };
  const leave = Math.max(Math.sqrt(GRAVITY * stream.depth), speed);
  for (let r = 0; r + 1 < runs.length; r++) {
    const start = runs[r];
    const end = runs[r + 1];
    if (end - start < 2) continue;
    const path = new RunPath(points, start, end);
    const length = path.length;
    let lip = 0;
    while (lip < length) {
      const here = path.ground(lip, at);
      const ahead = path.ground(lip + LIP_LOOK, at);
      if (here - ahead < CLING_SLOPE * Math.min(LIP_LOOK, length - lip)) {
        lip += LIP_STEP;
        continue;
      }
      const flight = fly(path, lip, leave, at);
      const drop = here - flight.footY;
      if (drop < MIN_CURTAIN_DROP) {
        lip += LIP_STEP;
        continue;
      }
      path.at(lip, at);
      const k = path.point;
      const fall: StreamFall = {
        start,
        end,
        flow: stream.flow * shares[k],
        width: Math.max(stream.width, MIN_DRAWN_WIDTH),
        share: shares[k],
        margin: drawnMarginShare(lip, length),
        speed: leave,
        drop,
        lipAlong: lip,
        footAlong: flight.foot,
        seconds: flight.seconds,
        x: at.x,
        y: here,
        z: at.z,
        footX: 0,
        footY: flight.footY,
        footZ: 0,
        line: new Float32Array(flight.line),
      };
      path.at(flight.foot, at);
      fall.footX = at.x;
      fall.footZ = at.z;
      falls.push(fall);
      lip = Math.max(flight.foot, lip + LIP_STEP);
    }
  }
  return falls;
}

/** Metres from the middle of `fall`'s sheet to its edge at the lip, the
 *  widest the stream ribbon draws there: before the shader's swell and the
 *  narrowing with the flow's share, which only make it narrower. */
export function curtainHalfWidth(fall: StreamFall): number {
  return fall.width / 2 + STREAM_DRAWN_MARGIN * fall.margin;
}

/**
 * The sheet of `fall` over `stream`'s run: rows at most ROW_STEP metres apart
 * down its middle line, each of columns at most ACROSS_STEP metres apart
 * across it, curtainHalfWidth either side at the lip. It widens by SPREAD
 * toward its foot.
 */
export function buildCurtain(
  stream: PouredStream,
  fall: StreamFall
): CurtainSheet {
  const path = new RunPath(stream.points, fall.start, fall.end);
  const { line } = fall;
  const samples = line.length / 3;
  const lipHalf = curtainHalfWidth(fall);
  const columns = Math.min(
    MAX_COLUMNS,
    Math.max(1, Math.ceil((2 * lipHalf * (1 + SPREAD)) / ACROSS_STEP))
  );
  const across = columns + 1;

  // Metres along the sheet to each sample, and the samples that become rows.
  const arc = new Float64Array(samples);
  for (let i = 1; i < samples; i++)
    arc[i] =
      arc[i - 1] +
      Math.hypot(
        line[i * 3] - line[(i - 1) * 3],
        line[i * 3 + 1] - line[(i - 1) * 3 + 1]
      );
  const total = arc[samples - 1];
  const picked: number[] = [0];
  for (let i = 1; i < samples - 1; i++)
    if (arc[i] - arc[picked[picked.length - 1]] >= ROW_STEP) picked.push(i);
  if (samples > 1) picked.push(samples - 1);
  const rows = picked.length;

  const vertices = new Float32Array(rows * across * 3);
  const uvs = new Float32Array(rows * across * 2);
  const falls = new Float32Array(rows * across * 2);
  const normals = new Float32Array(rows * across * 3);
  const indices = new Uint32Array(Math.max(rows - 1, 0) * columns * 6);
  const at: PathPoint = { x: 0, z: 0, surface: 0, tx: 1, tz: 0 };
  let q = 0;
  for (let row = 0; row < rows; row++) {
    const i = picked[row];
    const a = Math.max(i - 1, 0);
    const b = Math.min(i + 1, samples - 1);
    const ds = line[b * 3] - line[a * 3];
    const dy = line[b * 3 + 1] - line[a * 3 + 1];
    const step = Math.hypot(ds, dy) || 1;
    // Keeps a little of the heading where the water falls straight down.
    const heading = Math.max(ds / step, 0.01);
    path.at(line[i * 3], at);
    const y = line[i * 3 + 1];
    const fallen = fall.y - y;
    const half =
      lipHalf * (1 + SPREAD * Math.min(Math.max(fallen / fall.drop, 0), 1));
    for (let c = 0; c < across; c++) {
      const s = -half + (2 * half * c) / columns;
      const o = row * across + c;
      vertices[o * 3] = at.x - at.tz * s;
      vertices[o * 3 + 1] = y;
      vertices[o * 3 + 2] = at.z + at.tx * s;
      uvs[o * 2] = s;
      uvs[o * 2 + 1] = line[i * 3 + 2];
      falls[o * 2] = total - arc[i];
      falls[o * 2 + 1] = Math.max(fallen, 0);
      normals[o * 3] = at.tx * heading;
      normals[o * 3 + 1] = dy / step;
      normals[o * 3 + 2] = at.tz * heading;
      if (row + 1 < rows && c < columns) {
        const p = o;
        const e = o + 1;
        const d = o + across;
        const f = o + across + 1;
        indices[q++] = p;
        indices[q++] = d;
        indices[q++] = e;
        indices[q++] = e;
        indices[q++] = d;
        indices[q++] = f;
      }
    }
  }
  return { vertices, uvs, falls, normals, indices };
}
