import { Vector3, smoothstep } from 'rewild-common';
import { SwimSettings } from './CreaturePresets';
import { CreatureWorld, Habitat, HeightRange } from './Habitat';
import { HerdHome } from './HerdHome';
import { wrapAngle } from './MovementSystem';
import { FlockPull } from './Flocking';
import { SchoolSteering } from './SchoolFishPresets';
import { BODY_SWIM, GAIT_BURST, GAIT_COAST, SwimGaits } from './SwimGaits';
import { ThreatSample, createThreatSample } from './Threats';

/** Grid cells a school's neighbour grid may use; past this its cells grow. */
export const MAX_GRID_CELLS = 4096;
/** Members a member checks for spacing, at most, nearest cells first. */
export const MAX_SCANNED = 64;
/** Places tried inside the habitat for each member as the school spawns. */
const PLACE_ATTEMPTS = 6;
/** Part of the spread the school spawns over vertically. */
const VERTICAL_SPREAD = 0.3;
/** Metres from the player within which a school steers at the near rate. */
export const NEAR_STEER_DISTANCE = 15;
/** Metres from the player past which a school steers at the far rate, and
 *  moves as one point while out of view. */
export const STEER_LOD_DISTANCE = 40;
/** Seconds between one member's steering updates, near the player. */
export const NEAR_STEER_INTERVAL = 1 / 30;
/** Seconds between one member's steering updates, far away or out of view. */
export const FAR_STEER_INTERVAL = 0.1;
/** Metres a member keeps inside the top and bottom of its swim band, at most. */
const BAND_PAD = 0.5;
/** The longest steering pull, in units of `acceleration`. */
const MAX_PULL = 3;
/** Seconds the speed takes to settle on its target. */
const SPEED_SMOOTHING = 0.4;
/** Part of its speed a member keeps while it coasts, and gains in a burst. */
const COAST_SPEED = 0.85;
const BURST_SPEED = 1.15;
/** Half the diagonal of a unit cube: a cell's centre to its corner. */
const HALF_DIAGONAL = Math.sqrt(3) / 2;
/** Seconds a member takes to catch a whole fear from a neighbour, or lose it. */
const FEAR_CATCH = 0.1;
/** Caught fear below this is none. */
const FEAR_FLOOR = 0.05;
/** Radians a member's own wander turns per square root of a second, at most. */
const WANDER_TURN = 1.5;
/** Part of the rate it builds at that a bait ball's pressure fades at. */
const PRESSURE_FADE = 0.5;
/** Seconds the player's measured speed takes to settle. */
const PLAYER_SPEED_SMOOTHING = 0.2;

/** No water with room to swim. */
const COLUMN_DRY = 0;
/** Water to swim in, outside the habitat. */
const COLUMN_PASS = 1;
/** Inside the habitat. */
const COLUMN_IN = 2;

const TWO_PI = Math.PI * 2;

/** Seconds between one member's steering updates, for a school `distance`
 *  metres from the player. */
export function steerInterval(distance: number): number {
  const t =
    (distance - NEAR_STEER_DISTANCE) /
    (STEER_LOD_DISTANCE - NEAR_STEER_DISTANCE);
  if (t <= 0) return NEAR_STEER_INTERVAL;
  if (t >= 1) return FAR_STEER_INTERVAL;
  return NEAR_STEER_INTERVAL + (FAR_STEER_INTERVAL - NEAR_STEER_INTERVAL) * t;
}

/** Cell offsets round a member's cell as x, y, z triples, its own first. */
const NEIGHBOUR_CELLS = (() => {
  const offsets: number[][] = [];
  for (let z = -1; z <= 1; z++)
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) offsets.push([x, y, z]);
  const steps = (o: number[]) =>
    Math.abs(o[0]) + Math.abs(o[1]) + Math.abs(o[2]);
  offsets.sort((a, b) => steps(a) - steps(b));
  return new Int8Array(offsets.flat());
})();

export type SchoolState = 'waiting' | 'cruise' | 'evade';

/**
 * Many fish moving as one. Members are indices into flat arrays of world
 * position, velocity and swim wave, not objects. Each step a grid over the
 * members finds neighbours, and each member steers by separation, alignment,
 * cohesion, the pull of the school's home, the habitat and the threats near
 * it. Members spawn around the home once the water under it is loaded.
 *
 * Each member steers once every `steerInterval` seconds, longer with distance
 * from the player, and the members due are spread over the frames between,
 * so the cost per frame stays even. The grid is rebuilt once per sweep.
 *
 * A school far from the player and out of view moves as one point: members
 * stay where they are and the home's travel builds up in `offsetX/Y/Z`, which
 * `settle` adds to every member once it is near or seen again.
 */
export class School {
  readonly capacity: number;
  count = 0;
  state: SchoolState = 'waiting';
  /** Members that felt a threat when they last steered. */
  threatened = 0;
  /** Balled up against a hunt. */
  balled = false;
  /** Seconds of evading built up toward a bait ball. */
  pressure = 0;
  /** Its template name, so it fears only the threats that hunt its kind. Null
   *  fears every threat. */
  kind: string | null = null;
  /** It was past STEER_LOD_DISTANCE from the player in the last update. */
  far = false;
  /** It moved as one point in the last update. */
  asPoint = false;
  /** Seconds between one member's steering updates, in the last update. */
  interval = NEAR_STEER_INTERVAL;
  /** Members steered in the last update. */
  steered = 0;
  /** Metres the home has travelled since the members last moved. */
  offsetX = 0;
  offsetY = 0;
  offsetZ = 0;
  /** Its home follows (chaseX, chaseZ) and holds at chaseY, in place of its
   *  drift, calm members swim at `chaseSpeed`, and each is drawn straight at
   *  its aim, or the chase point without one, by `chasePull`, however near. */
  chase = false;
  chaseX = 0;
  chaseY = 0;
  chaseZ = 0;
  chaseSpeed = 0;
  chasePull = 0;

  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  /** Radians about Y. 0 faces +Z. */
  readonly heading: Float32Array;
  /** Radians nose up. */
  readonly pitch: Float32Array;
  /** Each member's body wave. */
  readonly gaits: SwimGaits;
  /** 1 for a member that chases a point of its own, (aimX, aimY, aimZ),
   *  in place of the chase point. */
  readonly aim: Uint8Array;
  readonly aimX: Float64Array;
  readonly aimY: Float64Array;
  readonly aimZ: Float64Array;

  readonly home: HerdHome;
  /** The middle of the swim band at the home. */
  homeY = 0;

  private readonly ax: Float32Array;
  private readonly ay: Float32Array;
  private readonly az: Float32Array;
  private readonly fear: Float32Array;
  private readonly nextFear: Float32Array;
  /** 1 for a member that felt a threat when it last steered. */
  private readonly felt: Uint8Array;
  /** Fear each member caught from its neighbours. */
  private readonly caught: Float32Array;
  /** Each member's speed as a part of the school's. */
  private readonly pace: Float32Array;
  /** Radians about Y each member's own wander heads. */
  private readonly wanderAngle: Float32Array;
  private readonly lastHeading: Float32Array;
  private readonly cellOf: Int32Array;
  private readonly next: Int32Array;
  private readonly head = new Int32Array(MAX_GRID_CELLS);
  private readonly columnStamp = new Int32Array(MAX_GRID_CELLS);
  private readonly columnCode = new Uint8Array(MAX_GRID_CELLS);
  private readonly columnMin = new Float32Array(MAX_GRID_CELLS);
  private readonly columnMax = new Float32Array(MAX_GRID_CELLS);
  private readonly threatStamp = new Int32Array(MAX_GRID_CELLS);
  private readonly threatFound = new Uint8Array(MAX_GRID_CELLS);
  private readonly threatX = new Float64Array(MAX_GRID_CELLS);
  /** Where the last threat a member fled from was, across the water. */
  private fledX = 0;
  private fledY = 0;
  private fledZ = 0;
  /** Seconds since a member last felt a threat while balled. */
  private calm = 0;
  private readonly threatY = new Float64Array(MAX_GRID_CELLS);
  private readonly threatZ = new Float64Array(MAX_GRID_CELLS);
  private readonly threatFright = new Float32Array(MAX_GRID_CELLS);
  private stamp = 0;
  private gridX = 0;
  private gridY = 0;
  private gridZ = 0;
  private cell = 1;
  private nx = 0;
  private ny = 0;
  private nz = 0;
  /** The next member to steer in the sweep. */
  private cursor = 0;
  /** Members due to steer, carried between updates. */
  private due = 0;
  private meanX = 0;
  private meanY = 0;
  private meanZ = 0;
  /** Bounds of the members when the grid was last built. */
  private minX = -Infinity;
  private minY = -Infinity;
  private minZ = -Infinity;
  private maxX = Infinity;
  private maxY = Infinity;
  private maxZ = Infinity;
  private readonly range: HeightRange = { min: 0, max: 0 };
  private readonly player = new Vector3();
  private readonly lastPlayer = new Vector3();
  private playerSeen = false;
  /** m/s the player has been moving at, smoothed. */
  playerSpeed = 0;
  private readonly threat: ThreatSample = createThreatSample();
  private readonly predator: ThreatSample = createThreatSample();
  private readonly pull: FlockPull;
  private readonly ballPull: FlockPull | null;
  /** The band of the last column read, when it has one. */
  private bandMin = 0;
  private bandMax = 0;

  constructor(
    readonly steering: SchoolSteering,
    readonly swim: SwimSettings,
    /** Metres from nose to tail of one member. */
    readonly length: number,
    readonly habitat: Habitat,
    readonly world: CreatureWorld,
    home: HerdHome,
    readonly size: number,
    readonly spread: number,
    private readonly random: () => number = Math.random
  ) {
    this.capacity = size;
    this.home = home;
    this.pull = new FlockPull(steering);
    const { ball } = steering;
    this.ballPull = ball
      ? new FlockPull({
          ...steering,
          spacing: steering.spacing * ball.spacing,
          home: ball.home,
        })
      : null;
    const n = Math.max(1, size);
    this.px = new Float64Array(n);
    this.py = new Float64Array(n);
    this.pz = new Float64Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.heading = new Float32Array(n);
    this.pitch = new Float32Array(n);
    this.gaits = new SwimGaits(swim, n, random);
    this.aim = new Uint8Array(n);
    this.aimX = new Float64Array(n);
    this.aimY = new Float64Array(n);
    this.aimZ = new Float64Array(n);
    this.ax = new Float32Array(n);
    this.ay = new Float32Array(n);
    this.az = new Float32Array(n);
    this.fear = new Float32Array(n);
    this.nextFear = new Float32Array(n);
    this.felt = new Uint8Array(n);
    this.caught = new Float32Array(n);
    this.pace = new Float32Array(n).fill(1);
    this.wanderAngle = new Float32Array(n);
    this.lastHeading = new Float32Array(n);
    this.cellOf = new Int32Array(n);
    this.next = new Int32Array(n);
  }

  /**
   * Waits until the water at the home is loaded, then spawns every member.
   * `seen` is whether the school is in view, which keeps a far school
   * moving member by member.
   */
  update(dt: number, seen = true): void {
    if (dt <= 0) return;
    if (this.state === 'waiting' && !this.place()) return;
    if (this.count === 0) return;

    const { home } = this;
    const fromX = home.x;
    const fromY = this.homeY;
    const fromZ = home.z;
    this.updateBall(dt);
    if (this.chase) home.follow(this.chaseX, this.chaseZ, dt);
    else if (!this.balled) home.update(dt);
    const { range } = this;
    if (this.habitat.heightRange?.(home.x, home.z, range)) {
      const rise = this.balled ? this.steering.ball!.rise : 0;
      this.homeY = this.chase
        ? Math.max(range.min, Math.min(range.max, this.chaseY))
        : (range.min + range.max) / 2 + ((range.max - range.min) / 2) * rise;
    }

    let distance = Infinity;
    if (this.world.playerPosition(this.player)) {
      const dx = home.x - this.player.x;
      const dz = home.z - this.player.z;
      distance = Math.sqrt(dx * dx + dz * dz);
      this.trackPlayer(dt);
    } else this.playerSeen = false;
    const far = distance > STEER_LOD_DISTANCE;
    this.far = far;
    this.asPoint = far && !seen;
    this.steered = 0;
    if (this.asPoint) {
      this.offsetX += home.x - fromX;
      this.offsetY += this.homeY - fromY;
      this.offsetZ += home.z - fromZ;
      return;
    }
    this.settle();

    this.interval = seen ? steerInterval(distance) : FAR_STEER_INTERVAL;
    const calm = this.state !== 'evade';
    this.steerDue(dt);
    if (
      calm &&
      this.state === 'evade' &&
      !this.balled &&
      this.steering.spookGroup !== false
    )
      home.disturb(
        this.fledX,
        this.fledZ,
        this.steering.threatRadius + this.steering.homeRadius
      );
    this.integrate(dt);
  }

  /**
   * Steers the members whose turn has come, so each steers once every
   * `interval` seconds. A sweep that reaches the last member starts again from
   * the first on a fresh grid.
   */
  private steerDue(dt: number): void {
    const { count, interval } = this;
    this.due += (count * dt) / interval;
    let n = Math.floor(this.due);
    if (n <= 0) return;
    if (n >= count || dt >= interval) {
      n = count;
      this.due = 0;
      this.cursor = 0;
    } else this.due -= n;
    const memberDt = Math.max(dt, interval);
    this.steered = n;
    while (n > 0) {
      if (this.cursor >= this.count) this.cursor = 0;
      if (this.cursor === 0) this.buildGrid();
      const end = Math.min(this.count, this.cursor + n);
      this.steer(this.cursor, end, memberDt);
      n -= end - this.cursor;
      this.cursor = end;
    }
    this.state = this.threatened > 0 ? 'evade' : 'cruise';
  }

  /**
   * Builds pressure while the school evades and lets it fade while calm. Past
   * the ball's pressure the school balls up where it is, its home holding
   * there, and spreads out again after `hold` seconds with no threat.
   */
  private updateBall(dt: number): void {
    const { ball } = this.steering;
    if (!ball) return;
    const evading = this.state === 'evade';
    this.pressure = evading
      ? this.pressure + dt
      : Math.max(0, this.pressure - dt * PRESSURE_FADE);
    if (!this.balled) {
      if (this.pressure < ball.pressure) return;
      this.balled = true;
      this.calm = 0;
      let x = 0;
      let z = 0;
      for (let i = 0; i < this.count; i++) {
        x += this.px[i];
        z += this.pz[i];
      }
      x /= this.count;
      z /= this.count;
      if (this.habitat.canBe(x, z)) {
        this.home.x = x;
        this.home.z = z;
      }
      return;
    }
    this.calm = evading ? 0 : this.calm + dt;
    if (this.calm < ball.hold) return;
    this.balled = false;
    this.pressure = 0;
  }

  /** Moves every member by the travel built up while it moved as a point. */
  settle(): void {
    const { offsetX, offsetY, offsetZ } = this;
    if (offsetX === 0 && offsetY === 0 && offsetZ === 0) return;
    for (let i = 0; i < this.count; i++) {
      this.px[i] += offsetX;
      this.py[i] += offsetY;
      this.pz[i] += offsetZ;
    }
    this.offsetX = this.offsetY = this.offsetZ = 0;
  }

  /** Takes member `i` out of the school. The last member takes its index. */
  kill(i: number): void {
    if (i < 0 || i >= this.count) return;
    this.threatened -= this.felt[i];
    const last = --this.count;
    if (i === last) return;
    this.px[i] = this.px[last];
    this.py[i] = this.py[last];
    this.pz[i] = this.pz[last];
    this.vx[i] = this.vx[last];
    this.vy[i] = this.vy[last];
    this.vz[i] = this.vz[last];
    this.heading[i] = this.heading[last];
    this.pitch[i] = this.pitch[last];
    this.ax[i] = this.ax[last];
    this.ay[i] = this.ay[last];
    this.az[i] = this.az[last];
    this.fear[i] = this.fear[last];
    this.nextFear[i] = this.nextFear[last];
    this.felt[i] = this.felt[last];
    this.cellOf[i] = this.cellOf[last];
    this.caught[i] = this.caught[last];
    this.pace[i] = this.pace[last];
    this.wanderAngle[i] = this.wanderAngle[last];
    this.lastHeading[i] = this.lastHeading[last];
    this.aim[i] = this.aim[last];
    this.aimX[i] = this.aimX[last];
    this.aimY[i] = this.aimY[last];
    this.aimZ[i] = this.aimZ[last];
    this.gaits.move(last, i);
  }

  /** The middle of its members into `out`, as of the last steering sweep
   *  once it has steered; false with none. */
  middle(out: Vector3): boolean {
    const { count, px, py, pz } = this;
    if (count === 0) return false;
    if (this.stamp > 0) {
      out.set(
        this.meanX + this.offsetX,
        this.meanY + this.offsetY,
        this.meanZ + this.offsetZ
      );
      return true;
    }
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < count; i++) {
      x += px[i];
      y += py[i];
      z += pz[i];
    }
    out.set(
      x / count + this.offsetX,
      y / count + this.offsetY,
      z / count + this.offsetZ
    );
    return true;
  }

  /**
   * The member nearest (x, y, z) within `reach` metres, its place into `out`,
   * or -1. A point far outside the members' bounds is turned away unscanned.
   */
  nearestMember(
    x: number,
    y: number,
    z: number,
    reach: number,
    out: Vector3
  ): number {
    const { count, px, py, pz, offsetX, offsetY, offsetZ } = this;
    if (count === 0) return -1;
    const slack = reach + this.steering.fleeSpeed * FAR_STEER_INTERVAL;
    if (
      x < this.minX + offsetX - slack ||
      x > this.maxX + offsetX + slack ||
      y < this.minY + offsetY - slack ||
      y > this.maxY + offsetY + slack ||
      z < this.minZ + offsetZ - slack ||
      z > this.maxZ + offsetZ + slack
    )
      return -1;
    let best = reach * reach;
    let found = -1;
    for (let i = 0; i < count; i++) {
      const dx = px[i] + offsetX - x;
      const dy = py[i] + offsetY - y;
      const dz = pz[i] + offsetZ - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d >= best) continue;
      best = d;
      found = i;
    }
    if (found >= 0)
      out.set(px[found] + offsetX, py[found] + offsetY, pz[found] + offsetZ);
    return found;
  }

  /** Spawns the members around the home. False while the water is not loaded. */
  place(): boolean {
    const { home, habitat, world, steering, range } = this;
    if (world.sampleHeight(home.x, home.z) === null) return false;
    if (!habitat.heightRange?.(home.x, home.z, range)) {
      this.count = 0;
      this.state = 'cruise';
      return true;
    }
    this.homeY = (range.min + range.max) / 2;

    const vertical = this.spread * VERTICAL_SPREAD;
    const sin = Math.sin(home.heading);
    const cos = Math.cos(home.heading);
    for (let i = 0; i < this.size; i++) {
      let x = home.x;
      let z = home.z;
      for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
        const angle = this.random() * TWO_PI;
        const distance = this.spread * Math.sqrt(this.random());
        const tx = home.x + Math.sin(angle) * distance;
        const tz = home.z + Math.cos(angle) * distance;
        if (!habitat.canBe(tx, tz)) continue;
        x = tx;
        z = tz;
        break;
      }
      let y = this.homeY + (this.random() * 2 - 1) * vertical;
      if (habitat.heightRange!(x, z, range))
        y = Math.max(range.min, Math.min(range.max, y));
      const speed = steering.cruiseSpeed * (0.9 + this.random() * 0.2);
      this.px[i] = x;
      this.py[i] = y;
      this.pz[i] = z;
      this.vx[i] = sin * speed;
      this.vy[i] = 0;
      this.vz[i] = cos * speed;
      this.heading[i] = this.lastHeading[i] = home.heading;
      this.pitch[i] = 0;
      this.gaits.reset(i);
      this.gaits.amplitude[i] = this.swim.amplitude;
      this.ax[i] = this.ay[i] = this.az[i] = 0;
      this.fear[i] = 0;
      this.felt[i] = 0;
      this.caught[i] = 0;
      this.aim[i] = 0;
      const pace = steering.pace ?? 0;
      this.pace[i] = 1 + (this.random() * 2 - 1) * pace;
      if (steering.wander) this.wanderAngle[i] = this.random() * TWO_PI;
    }
    this.count = this.size;
    this.threatened = 0;
    this.cursor = 0;
    this.due = 0;
    this.state = 'cruise';
    return true;
  }

  /** Buckets every member into a grid of cells at least a neighbour radius wide. */
  private buildGrid(): void {
    const { count, px, py, pz } = this;
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let i = 0; i < count; i++) {
      sumX += px[i];
      sumY += py[i];
      sumZ += pz[i];
      if (px[i] < x0) x0 = px[i];
      if (py[i] < y0) y0 = py[i];
      if (pz[i] < z0) z0 = pz[i];
      if (px[i] > x1) x1 = px[i];
      if (py[i] > y1) y1 = py[i];
      if (pz[i] > z1) z1 = pz[i];
    }

    this.meanX = sumX / (count || 1);
    this.meanY = sumY / (count || 1);
    this.meanZ = sumZ / (count || 1);
    this.minX = x0;
    this.minY = y0;
    this.minZ = z0;
    this.maxX = x1;
    this.maxY = y1;
    this.maxZ = z1;

    // Room for the look-ahead and the sweep's travel, so their columns cache.
    const { lookAhead, fleeSpeed } = this.steering;
    const pad = fleeSpeed * (lookAhead + FAR_STEER_INTERVAL);
    x0 -= pad;
    z0 -= pad;
    x1 += pad;
    z1 += pad;

    let cell = this.steering.neighbourRadius;
    let nx = Math.floor((x1 - x0) / cell) + 1;
    let ny = Math.floor((y1 - y0) / cell) + 1;
    let nz = Math.floor((z1 - z0) / cell) + 1;
    while (nx * ny * nz > MAX_GRID_CELLS) {
      cell *= Math.max(1.1, Math.cbrt((nx * ny * nz) / MAX_GRID_CELLS));
      nx = Math.floor((x1 - x0) / cell) + 1;
      ny = Math.floor((y1 - y0) / cell) + 1;
      nz = Math.floor((z1 - z0) / cell) + 1;
    }
    this.cell = cell;
    this.gridX = x0;
    this.gridY = y0;
    this.gridZ = z0;
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.head.fill(-1, 0, nx * ny * nz);
    this.stamp++;

    for (let i = 0; i < count; i++) {
      const cx = Math.floor((px[i] - x0) / cell);
      const cy = Math.floor((py[i] - y0) / cell);
      const cz = Math.floor((pz[i] - z0) / cell);
      const c = (cz * ny + cy) * nx + cx;
      this.cellOf[i] = c;
      this.next[i] = this.head[c];
      this.head[c] = i;
    }
  }

  /** Sets the acceleration of members `from` to `end`; `dt` is the seconds
   *  since each last steered. */
  private steer(from: number, end: number, dt: number): void {
    const { steering, count, px, py, pz, vx, vy, vz, head, next } = this;
    const { nx, ny, nz, fear, caught, nextFear, home } = this;
    const pull = this.balled ? this.ballPull! : this.pull;
    const limit = steering.acceleration * MAX_PULL;
    const radiusSq = steering.neighbourRadius * steering.neighbourRadius;
    const wave = this.balled ? 0 : steering.fearWave ?? 0;
    const threat = this.balled
      ? steering.threat * steering.ball!.threat
      : steering.threat;
    const catchStep = dt / FEAR_CATCH;
    const { meanX, meanY, meanZ, felt } = this;
    const wander = steering.wander ?? 0;
    const wanderStep = WANDER_TURN * Math.sqrt(dt);
    const regroup =
      (this.balled ? steering.ball!.regroup : steering.regroup ?? 0) /
      steering.homeRadius;

    for (let i = from; i < end; i++) {
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      const c = this.cellOf[i];
      const cx = c % nx;
      const cy = Math.floor(c / nx) % ny;
      const cz = Math.floor(c / (nx * ny));

      pull.begin();
      let scanned = 0;
      let nearFear = 0;

      for (
        let o = 0;
        o < NEIGHBOUR_CELLS.length && scanned < MAX_SCANNED;
        o += 3
      ) {
        const gx = cx + NEIGHBOUR_CELLS[o];
        const gy = cy + NEIGHBOUR_CELLS[o + 1];
        const gz = cz + NEIGHBOUR_CELLS[o + 2];
        if (gx < 0 || gx >= nx || gy < 0 || gy >= ny || gz < 0 || gz >= nz)
          continue;
        let j = head[(gz * ny + gy) * nx + gx];
        while (j >= 0 && scanned < MAX_SCANNED) {
          if (j !== i && j < count) {
            scanned++;
            const ox = px[j] - x;
            const oy = py[j] - y;
            const oz = pz[j] - z;
            pull.neighbour(ox, oy, oz, vx[j], vy[j], vz[j]);
            if (fear[j] > nearFear && ox * ox + oy * oy + oz * oz < radiusSq)
              nearFear = fear[j];
          }
          j = next[j];
        }
      }

      pull.gather(vx[i], vy[i], vz[i]);
      const gx = pull.x;
      const gy = pull.y;
      const gz = pull.z;
      const hx = home.x - x;
      const hy = this.homeY - y;
      const hz = home.z - z;
      pull.home(hx, hy, hz);
      pull.x += (meanX - x) * regroup;
      pull.y += (meanY - y) * regroup;
      pull.z += (meanZ - z) * regroup;
      const holdX = pull.x - gx;
      const holdY = pull.y - gy;
      const holdZ = pull.z - gz;
      const homeDistance = Math.sqrt(hx * hx + hz * hz);
      let fx = pull.x;
      let fy = pull.y;
      let fz = pull.z;

      if (this.chase) {
        const aimed = this.aim[i] === 1;
        const cx = (aimed ? this.aimX[i] : this.chaseX) - x;
        const cy = (aimed ? this.aimY[i] : this.chaseY) - y;
        const cz = (aimed ? this.aimZ[i] : this.chaseZ) - z;
        const d = Math.sqrt(cx * cx + cy * cy + cz * cz);
        if (d > 1e-6) {
          const pull = this.chasePull / d;
          fx += cx * pull;
          fy += cy * pull;
          fz += cz * pull;
        }
      }

      if (wander > 0) {
        const angle =
          this.wanderAngle[i] + (this.random() * 2 - 1) * wanderStep;
        this.wanderAngle[i] = angle;
        fx += Math.sin(angle) * wander;
        fz += Math.cos(angle) * wander;
      }

      const toHomeX = homeDistance > 1e-6 ? hx / homeDistance : 0;
      const toHomeZ = homeDistance > 1e-6 ? hz / homeDistance : 0;
      // A frightened or chasing member goes through any water it can swim
      // in, inside its habitat or not; a calm one keeps to the habitat.
      const keep = fear[i] > 0 || this.chase ? COLUMN_PASS : COLUMN_IN;
      const code = this.column(x, z);
      if (code !== COLUMN_DRY) {
        const pad = Math.min(BAND_PAD, (this.bandMax - this.bandMin) / 4);
        if (pad > 0) {
          if (y < this.bandMin + pad)
            fy += (steering.habitat * (this.bandMin + pad - y)) / pad;
          else if (y > this.bandMax - pad)
            fy -= (steering.habitat * (y - this.bandMax + pad)) / pad;
        }
      }
      if (code < keep) {
        fx += toHomeX * steering.habitat;
        fz += toHomeZ * steering.habitat;
      } else {
        const ahead = steering.lookAhead;
        if (this.column(x + vx[i] * ahead, z + vz[i] * ahead) < keep) {
          fx += toHomeX * steering.habitat;
          fz += toHomeZ * steering.habitat;
        }
      }

      this.threatened -= felt[i];
      felt[i] = 0;
      let feared = 0;
      let fromX = 0;
      let fromZ = 0;
      if (this.cellThreat(c)) {
        const ox = this.threatX[c] - x;
        const oy = this.threatY[c] - y;
        const oz = this.threatZ[c] - z;
        pull.x = pull.y = pull.z = 0;
        feared = pull.flee(
          ox,
          oy,
          oz,
          steering.threatRadius * this.threatFright[c],
          threat
        );
        if (feared > 0) {
          this.fledX = fromX = this.threatX[c];
          this.fledY = this.threatY[c];
          this.fledZ = fromZ = this.threatZ[c];
          fx += pull.x;
          fy += pull.y;
          fz += pull.z;
          felt[i] = 1;
          this.threatened++;
        }
      }

      if (wave > 0) {
        let caughtFear = caught[i];
        caughtFear += Math.max(
          -catchStep,
          Math.min(catchStep, nearFear * wave - caughtFear)
        );
        if (caughtFear < FEAR_FLOOR) caughtFear = 0;
        caught[i] = caughtFear;
        if (caughtFear > feared) {
          const ax = x - this.fledX;
          const ay = y - this.fledY;
          const az = z - this.fledZ;
          const d = Math.sqrt(ax * ax + ay * ay + az * az);
          if (d > 1e-6) {
            const push = (steering.threat * (caughtFear - feared)) / d;
            fx += ax * push;
            fy += ay * push * 0.5;
            fz += az * push;
          }
          if (feared === 0) {
            fromX = this.fledX;
            fromZ = this.fledZ;
          }
          feared = caughtFear;
        }
      }
      // A frightened member of a ball lets go of it to dodge, opening a hole
      // round the threat while the rest hold.
      if (this.balled && feared > 0) {
        const loosen = Math.min(1, feared * 2);
        fx -= holdX * loosen;
        fy -= holdY * loosen;
        fz -= holdZ * loosen;
      }
      if (feared > 0 && fear[i] === 0)
        this.gaits.escape(
          i,
          wrapAngle(Math.atan2(x - fromX, z - fromZ) - this.heading[i])
        );
      nextFear[i] = feared;

      const acc = steering.acceleration;
      fx *= acc;
      fy *= acc;
      fz *= acc;
      const length = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (length > limit) {
        const s = limit / length;
        fx *= s;
        fy *= s;
        fz *= s;
      }
      this.ax[i] = fx;
      this.ay[i] = fy;
      this.az[i] = fz;
    }
    for (let i = from; i < end; i++) fear[i] = nextFear[i];
  }

  private integrate(dt: number): void {
    const { steering, count, px, py, pz, vx, vy, vz, gaits } = this;
    const maxPitch = Math.tan(steering.pitch);
    const speedEase = 1 - Math.exp(-dt / SPEED_SMOOTHING);
    const calm = this.chase
      ? this.chaseSpeed
      : this.home.resting && !this.balled
      ? steering.restSpeed ?? steering.cruiseSpeed
      : steering.cruiseSpeed;

    for (let i = 0; i < count; i++) {
      let ux = vx[i] + this.ax[i] * dt;
      let uy = vy[i] + this.ay[i] * dt;
      let uz = vz[i] + this.az[i] * dt;

      let flat = Math.sqrt(ux * ux + uz * uz);
      const gait = gaits.gait[i];
      const target =
        (calm + (steering.fleeSpeed - calm) * this.fear[i]) *
        this.pace[i] *
        (gait === GAIT_COAST
          ? COAST_SPEED
          : gait === GAIT_BURST
          ? BURST_SPEED
          : 1);
      if (flat < 1e-4) {
        ux = Math.sin(this.heading[i]) * 1e-4;
        uz = Math.cos(this.heading[i]) * 1e-4;
        flat = 1e-4;
      }
      const speed = flat + (target - flat) * speedEase;
      ux *= speed / flat;
      uz *= speed / flat;
      const climb = speed * maxPitch;
      if (uy > climb) uy = climb;
      else if (uy < -climb) uy = -climb;

      let x = px[i] + ux * dt;
      let y = py[i] + uy * dt;
      let z = pz[i] + uz * dt;
      if (this.column(x, z) === COLUMN_DRY) {
        x = px[i];
        z = pz[i];
        ux = -ux;
        uz = -uz;
        if (this.column(x, z) === COLUMN_DRY) {
          // Stranded where there is no water: head straight for home.
          const hx = this.home.x - x;
          const hz = this.home.z - z;
          const away = Math.sqrt(hx * hx + hz * hz) || 1;
          px[i] = x + (hx / away) * speed * dt;
          pz[i] = z + (hz / away) * speed * dt;
          vx[i] = (hx / away) * speed;
          vy[i] = 0;
          vz[i] = (hz / away) * speed;
          continue;
        }
      }
      if (y < this.bandMin) {
        y = this.bandMin;
        if (uy < 0) uy = 0;
      } else if (y > this.bandMax) {
        y = this.bandMax;
        if (uy > 0) uy = 0;
      }

      px[i] = x;
      py[i] = y;
      pz[i] = z;
      vx[i] = ux;
      vy[i] = uy;
      vz[i] = uz;

      const heading = Math.atan2(ux, uz);
      let turn = heading - this.lastHeading[i];
      if (turn > Math.PI) turn -= TWO_PI;
      else if (turn < -Math.PI) turn += TWO_PI;
      turn /= dt;
      this.lastHeading[i] = heading;
      this.heading[i] = heading;
      this.pitch[i] = Math.atan2(uy, speed);
      gaits.step(
        i,
        dt,
        Math.sqrt(speed * speed + uy * uy),
        turn,
        this.length,
        BODY_SWIM
      );
    }
  }

  /** Eases `playerSpeed` toward how fast the player moved since the last
   *  update. */
  private trackPlayer(dt: number): void {
    const { player, lastPlayer } = this;
    if (this.playerSeen) {
      const moved = player.distanceTo(lastPlayer) / dt;
      this.playerSpeed +=
        (moved - this.playerSpeed) *
        (1 - Math.exp(-dt / PLAYER_SPEED_SMOOTHING));
    }
    lastPlayer.copy(player);
    this.playerSeen = true;
  }

  /** Part of its fright the player frightens with at `speed` m/s, by the
   *  steering's `startle`. */
  playerFright(speed: number): number {
    const { startle } = this.steering;
    if (!startle) return 1;
    return (
      startle.still + (1 - startle.still) * smoothstep(speed, 0, startle.speed)
    );
  }

  /**
   * Whether a threat is near grid cell `c`, read once a steering step from
   * the cell's centre, wide enough to cover its corners. The player's fright
   * is scaled by its speed; the nearest predator counts in its place where
   * it frightens more.
   */
  private cellThreat(c: number): boolean {
    if (this.threatStamp[c] === this.stamp) return this.threatFound[c] === 1;
    this.threatStamp[c] = this.stamp;
    const { nx, ny, cell } = this;
    const x = this.gridX + ((c % nx) + 0.5) * cell;
    const y = this.gridY + ((Math.floor(c / nx) % ny) + 0.5) * cell;
    const z = this.gridZ + (Math.floor(c / (nx * ny)) + 0.5) * cell;
    const sample = this.threat;
    const corner = cell * HALF_DIAGONAL;
    const { threatRadius } = this.steering;
    let found = this.world.nearestThreat(
      x,
      y,
      z,
      threatRadius + corner,
      sample,
      null,
      this.kind
    );
    let best = sample;
    let fright = sample.fright;
    if (found && (sample.threat === null || sample.threat.player)) {
      const jolt = sample.threat?.jolt ?? 0;
      fright *= this.playerFright(this.playerSpeed + jolt);
      found = sample.distance < threatRadius * fright + corner;
      const predator = this.predator;
      if (
        this.world.nearestThreat(
          x,
          y,
          z,
          threatRadius + corner,
          predator,
          null,
          this.kind,
          true
        ) &&
        (!found ||
          predator.distance / predator.fright < sample.distance / fright)
      ) {
        best = predator;
        fright = predator.fright;
        found = true;
      }
    }
    this.threatFound[c] = found ? 1 : 0;
    if (found) {
      this.threatX[c] = best.x;
      this.threatY[c] = best.y;
      this.threatZ[c] = best.z;
      this.threatFright[c] = fright;
    }
    return found;
  }

  /**
   * Whether the habitat holds the column at (x, z), with its swim band in
   * `bandMin` and `bandMax`. Columns inside the grid are read once a steering
   * step.
   */
  private column(x: number, z: number): number {
    const cx = Math.floor((x - this.gridX) / this.cell);
    const cz = Math.floor((z - this.gridZ) / this.cell);
    const cached = cx >= 0 && cx < this.nx && cz >= 0 && cz < this.nz;
    const c = cz * this.nx + cx;
    if (cached && this.columnStamp[c] === this.stamp) {
      this.bandMin = this.columnMin[c];
      this.bandMax = this.columnMax[c];
      return this.columnCode[c];
    }

    // The centre of a cached column stands for all of it.
    const sx = cached ? this.gridX + (cx + 0.5) * this.cell : x;
    const sz = cached ? this.gridZ + (cz + 0.5) * this.cell : z;
    const { habitat, range } = this;
    let code = COLUMN_DRY;
    if (habitat.heightRange?.(sx, sz, range)) {
      code = habitat.canBe(sx, sz) ? COLUMN_IN : COLUMN_PASS;
      this.bandMin = range.min;
      this.bandMax = range.max;
    }
    if (cached) {
      this.columnStamp[c] = this.stamp;
      this.columnCode[c] = code;
      this.columnMin[c] = this.bandMin;
      this.columnMax[c] = this.bandMax;
    }
    return code;
  }
}
