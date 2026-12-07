/** What a burst of particles looks like and how it moves (particles.wgsl). */
export interface ParticleEffect {
  /** Name of the texture each particle shows, in the texture manager. */
  texture: string;
  /** Particles a burst at scale 1 throws, min and max. Scale multiplies it. */
  count: [number, number];
  /** Seconds a particle lives, min and max. */
  lifetime: [number, number];
  /** Metres a particle spans at birth and at death, at scale 1. */
  size: [number, number];
  /** Metres from the burst's centre a particle starts, at most, at scale 1. */
  spread: number;
  /** Metres a second a particle sets off outward, min and max, at scale 1. */
  speed: [number, number];
  /** Share of its speed a particle loses each second, as e^-drag. */
  drag: number;
  /** Metres a second² it is pushed up; negative sinks it. */
  lift: number;
  /** Linear rgb it reflects. */
  color: [number, number, number];
  /** 0..1. */
  opacity: number;
  /** 0..1: share of its light that reaches it as at the surface, however
   *  deep it is, so its colour still reads in deep water. */
  glow: number;
  /** Radians a second it turns, at most, either way. */
  spin: number;
  /** Kept under the sea's rest level, as blood in the water is. */
  underSea?: boolean;
  /** Images across and down `texture`, in an even grid. Each particle shows
   *  one at random. [1, 1] when absent. */
  grid?: [number, number];
  /** Name of a tangent-space normal map in the same grid as `texture`,
   *  green up. Without one a particle is lit as a ball. */
  normals?: string;
  /** Turns the top of a particle's image along its motion on screen instead
   *  of spinning it, and stretches it by the metres it moves in this many
   *  seconds. Absent: it faces the camera and spins. */
  stretch?: number;
  /** Radians from straight up a particle sets off at most. PI, the default,
   *  is any direction. */
  cone?: number;
  /** Share of the wind's drift (PARTICLE_WIND_DRIFT) a particle is carried
   *  downwind at. 0 when absent. */
  wind?: number;
  /** Seconds over which a burst's particles leave, so it pours out instead
   *  of going off at once. 0 when absent. */
  stagger?: number;
  /** 0..1: share of its image's painted shading a particle keeps. 0 draws it
   *  white, lit as the effect's colour. 1 when absent. */
  shading?: number;
}

/** The mist atlas the splash, blow and sea spray share, and its grid. */
export const MIST_TEXTURE = 'water-mist';
export const MIST_GRID: [number, number] = [2, 2];

/** Metres a second a particle with `wind` 1 drifts downwind in full wind. */
export const PARTICLE_WIND_DRIFT = 2;

/** Floats a particle takes: Particle in particles.wgsl. */
export const PARTICLE_FLOATS = 28;
/** Bits of a particle's look flags: LOOK_ in particles.wgsl. */
export const LOOK_ALIGNED = 1;
export const LOOK_NORMALS = 2;

/**
 * A ring of particles on the CPU, mirrored to the GPU by ParticleSystem. A
 * burst takes the oldest slots. A particle keeps only where and when it was
 * born and how it set off, so the draw works out the rest from its age.
 */
export class ParticlePool {
  readonly data: Float32Array<ArrayBuffer>;
  /** The next slot a particle takes. */
  private head = 0;
  /** Slots written since the last upload: [first, end), or first >= end. */
  dirtyFirst = Infinity;
  dirtyEnd = 0;
  /** Seconds on the clock its last particle dies at. */
  until = -Infinity;

  constructor(
    readonly capacity: number,
    private readonly random: () => number = Math.random
  ) {
    this.data = new Float32Array(capacity * PARTICLE_FLOATS);
  }

  /** Throws a burst of `effect` from (x, y, z) at `scale`, born at `time`
   *  on the system's clock. Each particle also sets off at (carryX, carryZ)
   *  m/s over the ground, as the water that threw it moves. */
  burst(
    effect: ParticleEffect,
    x: number,
    y: number,
    z: number,
    scale: number,
    time: number,
    carryX = 0,
    carryZ = 0
  ): void {
    const { random } = this;
    const count = Math.max(1, Math.round(pick(effect.count, random()) * scale));
    for (let n = 0; n < count; n++) {
      const slot = this.head;
      this.head = (this.head + 1) % this.capacity;
      this.dirtyFirst = Math.min(this.dirtyFirst, slot);
      this.dirtyEnd = Math.max(this.dirtyEnd, slot + 1);

      // A random direction, evenly over the cap `cone` from straight up.
      const up = 1 - random() * (1 - Math.cos(effect.cone ?? Math.PI));
      const around = random() * Math.PI * 2;
      const flat = Math.sqrt(1 - up * up);
      const dx = flat * Math.cos(around);
      const dz = flat * Math.sin(around);
      const out = Math.cbrt(random()) * effect.spread * scale;
      const speed = pick(effect.speed, random()) * scale;

      const d = this.data;
      const i = slot * PARTICLE_FLOATS;
      d[i] = x + dx * out;
      d[i + 1] = y + up * out;
      d[i + 2] = z + dz * out;
      d[i + 3] = time + random() * (effect.stagger ?? 0);
      d[i + 4] = dx * speed + carryX;
      d[i + 5] = up * speed;
      d[i + 6] = dz * speed + carryZ;
      d[i + 7] = pick(effect.lifetime, random());
      this.until = Math.max(this.until, d[i + 3] + d[i + 7]);
      d[i + 8] = effect.size[0] * scale;
      d[i + 9] = effect.size[1] * scale;
      d[i + 10] = effect.drag;
      d[i + 11] = effect.lift;
      d[i + 12] = effect.color[0];
      d[i + 13] = effect.color[1];
      d[i + 14] = effect.color[2];
      d[i + 15] = effect.opacity;
      d[i + 16] = effect.glow;
      d[i + 17] = random();
      d[i + 18] = (random() * 2 - 1) * effect.spin;
      d[i + 19] = effect.underSea ? 1 : 0;
      d[i + 20] = effect.grid?.[0] ?? 1;
      d[i + 21] = effect.grid?.[1] ?? 1;
      d[i + 22] = effect.stretch ?? 0;
      d[i + 23] =
        (effect.stretch !== undefined ? LOOK_ALIGNED : 0) |
        (effect.normals ? LOOK_NORMALS : 0);
      d[i + 24] = effect.wind ?? 0;
      d[i + 25] = effect.shading ?? 1;
      d[i + 26] = 0;
      d[i + 27] = 0;
    }
  }

  /** Marks everything uploaded. */
  clean(): void {
    this.dirtyFirst = Infinity;
    this.dirtyEnd = 0;
  }
}

function pick([min, max]: [number, number], t: number): number {
  return min + (max - min) * t;
}

/** Where a particle born at `x, y, z` moving at `vx, vy, vz` with `drag`
 *  and `lift` is after `age` seconds, as particles.wgsl places it. */
export function particleAt(
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  drag: number,
  lift: number,
  age: number,
  out: { x: number; y: number; z: number }
): void {
  const k = Math.max(drag, 1e-3);
  const spent = (1 - Math.exp(-k * age)) / k;
  out.x = x + vx * spent;
  out.y = y + vy * spent + (lift / k) * (age - spent);
  out.z = z + vz * spent;
}
