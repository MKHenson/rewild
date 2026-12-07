import {
  LOOK_ALIGNED,
  LOOK_NORMALS,
  PARTICLE_FLOATS,
  ParticleEffect,
  ParticlePool,
  particleAt,
} from './ParticlePool';

const EFFECT: ParticleEffect = {
  texture: 'test',
  count: [4, 4],
  lifetime: [5, 5],
  size: [1, 3],
  spread: 0.5,
  speed: [1, 1],
  drag: 1,
  lift: -0.1,
  color: [0.3, 0.02, 0.02],
  opacity: 0.6,
  glow: 0.5,
  spin: 0,
};

describe('ParticlePool', () => {
  it('throws its count times the scale, within its spread', () => {
    const pool = new ParticlePool(16);
    pool.burst(EFFECT, 10, -5, 2, 2, 3);
    expect(pool.dirtyFirst).toBe(0);
    expect(pool.dirtyEnd).toBe(8);
    for (let i = 0; i < 8; i++) {
      const o = i * PARTICLE_FLOATS;
      const d = pool.data;
      const out = Math.hypot(d[o] - 10, d[o + 1] + 5, d[o + 2] - 2);
      expect(out).toBeLessThanOrEqual(EFFECT.spread * 2 + 1e-5);
      expect(Math.hypot(d[o + 4], d[o + 5], d[o + 6])).toBeCloseTo(2, 4);
      expect(d[o + 3]).toBe(3);
      expect(d[o + 8]).toBe(2);
      expect(d[o + 9]).toBe(6);
    }
    expect(pool.until).toBe(8);
  });

  it('takes the oldest slots once full', () => {
    const pool = new ParticlePool(6);
    pool.burst(EFFECT, 0, 0, 0, 1, 0);
    pool.clean();
    pool.burst(EFFECT, 0, 0, 0, 1, 1);
    expect(pool.data[4 * PARTICLE_FLOATS + 3]).toBe(1);
    expect(pool.data[0 * PARTICLE_FLOATS + 3]).toBe(1);
    expect(pool.data[2 * PARTICLE_FLOATS + 3]).toBe(0);
    expect(pool.dirtyFirst).toBe(0);
    expect(pool.dirtyEnd).toBe(6);
  });

  it('sets off within its cone from straight up', () => {
    const pool = new ParticlePool(64);
    pool.burst({ ...EFFECT, count: [64, 64], cone: 0.5 }, 0, 0, 0, 1, 0);
    for (let i = 0; i < 64; i++) {
      const o = i * PARTICLE_FLOATS;
      const d = pool.data;
      const up = d[o + 5] / Math.hypot(d[o + 4], d[o + 5], d[o + 6]);
      expect(up).toBeGreaterThanOrEqual(Math.cos(0.5) - 1e-5);
    }
  });

  it('keeps its grid, stretch and look flags', () => {
    const pool = new ParticlePool(4);
    pool.burst(EFFECT, 0, 0, 0, 1, 0);
    expect(Array.from(pool.data.slice(20, 24))).toEqual([1, 1, 0, 0]);
    pool.burst(
      { ...EFFECT, grid: [4, 2], stretch: 0.05, normals: 'test-normal' },
      0,
      0,
      0,
      1,
      0
    );
    const d = pool.data;
    expect(d[20]).toBe(4);
    expect(d[21]).toBe(2);
    expect(d[22]).toBeCloseTo(0.05, 6);
    expect(d[23]).toBe(LOOK_ALIGNED | LOOK_NORMALS);
    pool.burst({ ...EFFECT, shading: 0.25 }, 0, 0, 0, 1, 0);
    expect(pool.data[2 * PARTICLE_FLOATS + 25]).toBeCloseTo(0.25, 6);
  });

  it('pours a burst out over its stagger and keeps its share of the wind', () => {
    const pool = new ParticlePool(32);
    pool.burst(
      { ...EFFECT, count: [32, 32], stagger: 0.5, wind: 0.8 },
      0,
      0,
      0,
      1,
      10
    );
    let latest = 10;
    for (let i = 0; i < 32; i++) {
      const o = i * PARTICLE_FLOATS;
      const born = pool.data[o + 3];
      expect(born).toBeGreaterThanOrEqual(10);
      expect(born).toBeLessThanOrEqual(10.5);
      expect(pool.data[o + 24]).toBeCloseTo(0.8, 6);
      expect(pool.data[o + 25]).toBe(1);
      latest = Math.max(latest, born);
    }
    expect(pool.until).toBeCloseTo(latest + 5, 5);
  });

  it('adds the carry to every particle it throws', () => {
    const seeded = () => {
      let seed = 7;
      return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    };
    const still = new ParticlePool(4, seeded());
    const carried = new ParticlePool(4, seeded());
    still.burst(EFFECT, 0, 0, 0, 1, 0);
    carried.burst(EFFECT, 0, 0, 0, 1, 0, 3, -2);
    for (let i = 0; i < 4; i++) {
      const o = i * PARTICLE_FLOATS;
      expect(carried.data[o + 4] - still.data[o + 4]).toBeCloseTo(3, 5);
      expect(carried.data[o + 5]).toBeCloseTo(still.data[o + 5], 5);
      expect(carried.data[o + 6] - still.data[o + 6]).toBeCloseTo(-2, 5);
    }
  });

  it('throws at least one particle however small', () => {
    const pool = new ParticlePool(6);
    pool.burst(EFFECT, 0, 0, 0, 0.01, 0);
    expect(pool.dirtyEnd).toBe(1);
  });
});

describe('particleAt', () => {
  it('slows to a stop under drag and drifts at its lift over drag', () => {
    const at = { x: 0, y: 0, z: 0 };
    particleAt(0, 0, 0, 2, 0, 0, 1, -0.1, 50, at);
    expect(at.x).toBeCloseTo(2, 3);
    const before = at.y;
    particleAt(0, 0, 0, 2, 0, 0, 1, -0.1, 51, at);
    expect(at.y - before).toBeCloseTo(-0.1, 3);
  });
});
