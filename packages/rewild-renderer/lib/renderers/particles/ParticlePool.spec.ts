import {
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
