import {
  MOST_EMITTED_BURSTS,
  ParticleEmitter,
  ParticleEmitters,
} from './ParticleEmitters';
import type { ParticleEffect } from './ParticlePool';

const effect = { texture: 'spray' } as ParticleEffect;

function emitter(over: Partial<ParticleEmitter> = {}): ParticleEmitter {
  return {
    effect,
    x: 0,
    y: 0,
    z: 0,
    spanX: 0,
    spanY: 0,
    spanZ: 0,
    rate: 10,
    scale: 1.5,
    carryX: 0.5,
    carryZ: -0.5,
    reach: 100,
    ...over,
  };
}

// Bursts thrown, as [x, y, z, scale, carryX, carryZ].
function recorder() {
  const bursts: number[][] = [];
  const target = {
    burst: (
      _e: ParticleEffect,
      x: number,
      y: number,
      z: number,
      scale = 1,
      carryX = 0,
      carryZ = 0
    ) => {
      bursts.push([x, y, z, scale, carryX, carryZ]);
    },
  };
  return { bursts, target };
}

describe('ParticleEmitters', () => {
  it('throws at its rate, with its scale and carry', () => {
    // Starts half a burst owed, so sums that round under a whole still count.
    const emitters = new ParticleEmitters(() => 0.5);
    emitters.add(emitter());
    const { bursts, target } = recorder();
    for (let f = 0; f < 100; f++) emitters.update(target, 0.01, 0, 0, 0);
    expect(bursts.length).toBe(10);
    expect(bursts[0].slice(3)).toEqual([1.5, 0.5, -0.5]);
  });

  it('spreads its bursts along its span', () => {
    let n = 0;
    const emitters = new ParticleEmitters(() => (n++ % 2 === 0 ? 0 : 1));
    emitters.add(emitter({ x: 10, spanX: 4, rate: 1000 }));
    const { bursts, target } = recorder();
    emitters.update(target, 0.01, 0, 0, 0);
    const xs = bursts.map((b) => b[0]);
    expect(Math.min(...xs)).toBe(6);
    expect(Math.max(...xs)).toBe(14);
  });

  it('throws nothing out of reach, and no backlog on coming back', () => {
    const emitters = new ParticleEmitters(() => 0);
    emitters.add(emitter({ reach: 50 }));
    const { bursts, target } = recorder();
    for (let f = 0; f < 100; f++) emitters.update(target, 0.1, 200, 0, 0);
    expect(bursts).toHaveLength(0);
    emitters.update(target, 0.1, 0, 0, 0);
    expect(bursts.length).toBeLessThanOrEqual(2);
  });

  it('throws no more than its budget a frame, across every emitter', () => {
    const emitters = new ParticleEmitters(() => 0);
    for (let i = 0; i < 10; i++) emitters.add(emitter({ rate: 100 }));
    const { bursts, target } = recorder();
    emitters.update(target, 1, 0, 0, 0);
    expect(bursts.length).toBe(MOST_EMITTED_BURSTS);
  });

  it('stops an emitter it removes', () => {
    const emitters = new ParticleEmitters(() => 0);
    const id = emitters.add(emitter());
    emitters.remove(id);
    expect(emitters.count).toBe(0);
    const { bursts, target } = recorder();
    emitters.update(target, 1, 0, 0, 0);
    expect(bursts).toHaveLength(0);
  });
});
