import type { ParticleEffect } from '../particles/ParticlePool';
import { PouredStream } from '../terrain/WaterPours';
import { streamFalls } from './StreamCurtains';
import type { StreamWithFalls } from './StreamRibbons';
import {
  ParticleEmitter,
  ParticleEmitters,
} from '../particles/ParticleEmitters';
import {
  StreamSpray,
  StreamSprayEffects,
  fallSprayWidth,
  particleEmitters,
  sprayFlowGain,
  streamEmitters,
} from './StreamSpray';

function stream(points: number[], flow: number): PouredStream {
  return {
    width: 4,
    depth: 0.5,
    flow,
    points: new Float32Array(points),
    shares: new Float32Array(points.length / 3).fill(1),
    runs: new Uint32Array([0, points.length / 3]),
    chunks: new Int32Array(0),
    end: 'sea',
  };
}

function poured(s: PouredStream): StreamWithFalls[] {
  return [{ stream: s, falls: streamFalls(s, 1) }];
}

// (x, z, surface) down +x: level, over a 15 m cliff, then gently on.
const cliffPoints = [0, 0, 20, 2, 0, 20, 4, 0, 5, 6, 0, 4.9, 30, 0, 4];
// 60 m of steep water, a metre down every 2 m.
const rapidsPoints: number[] = [];
for (let x = 0; x <= 60; x += 2) rapidsPoints.push(x, 0, 30 - x / 2);
// Falling a metre each 100 m.
const flatPoints = [0, 0, 10, 100, 0, 9, 200, 0, 8];

describe('streamEmitters', () => {
  it('throws from the lip and the foot of a curtain', () => {
    const streams = poured(stream(cliffPoints, 1));
    const source = streams[0].falls[0];
    const emitters = streamEmitters(streams);
    const lip = emitters.find((e) => e.layers.includes('lipMist'))!;
    const foot = emitters.find((e) => e.layers.includes('footMist'))!;
    expect(lip.x).toBeCloseTo(source.x);
    expect(foot.x).toBeCloseTo(source.footX);
    expect(foot.y).toBeCloseTo(source.footY);
    expect(foot.carryX).toBeGreaterThan(0);
  });

  it('throws more from a larger flow', () => {
    const small = streamEmitters(poured(stream(cliffPoints, 0.05)));
    const large = streamEmitters(poured(stream(cliffPoints, 3)));
    const foot = (e: typeof small) =>
      e.find((x) => x.layers.includes('footMist'))!;
    expect(foot(large).strength).toBeGreaterThan(foot(small).strength);
  });

  it('spaces rapids closer together with more flow, and none on flat water', () => {
    const count = (flow: number) =>
      streamEmitters(poured(stream(rapidsPoints, flow))).filter((e) =>
        e.layers.includes('rapids')
      ).length;
    expect(count(3)).toBeGreaterThan(count(0.05));
    expect(count(0.05)).toBeGreaterThan(0);
    expect(streamEmitters(poured(stream(flatPoints, 3)))).toHaveLength(0);
  });

  it('places no rapids under a curtain', () => {
    const streams = poured(stream(cliffPoints, 3));
    const source = streams[0].falls[0];
    for (const e of streamEmitters(streams))
      if (e.layers.includes('rapids'))
        expect(e.x < source.lipAlong || e.x > source.footAlong).toBe(true);
  });

  it('throws from a trickle only at its curtain', () => {
    expect(sprayFlowGain(0.001)).toBe(0);
    const emitters = streamEmitters(poured(stream(cliffPoints, 0.001)));
    expect(emitters.length).toBeGreaterThan(0);
    for (const e of emitters) expect(e.layers).not.toContain('rapids');
  });
});

describe('StreamSpray', () => {
  const effect = (name: string) => ({ texture: name } as ParticleEffect);
  const effects: StreamSprayEffects = {
    footDroplets: effect('footDroplets'),
    footWhiteWater: effect('footWhiteWater'),
    footMist: effect('footMist'),
    lipDroplets: effect('lipDroplets'),
    lipWhiteWater: effect('lipWhiteWater'),
    lipMist: effect('lipMist'),
    rapids: effect('rapids'),
  };

  // A spray synced into its own emitters, and what they throw over `frames`
  // frames of `seconds` for an eye at (eyeX, 10, 0).
  function run(eyeX: number, seconds: number, frames: number) {
    const emitters = new ParticleEmitters();
    const particles = {
      addEmitter: (e: ParticleEmitter) => emitters.add(e),
      removeEmitter: (id: number) => emitters.remove(id),
    };
    const spray = new StreamSpray();
    spray.effects = effects;
    spray.sync(particles, poured(stream(cliffPoints, 3)), 1);
    const thrown: { texture: string; z: number }[] = [];
    const target = {
      burst: (e: ParticleEffect, _x: number, _y: number, z: number) => {
        thrown.push({ texture: e.texture, z });
      },
    };
    for (let f = 0; f < frames; f++)
      emitters.update(target, seconds, eyeX, 10, 0);
    return { thrown, emitters, spray, particles };
  }

  it('runs an emitter for each layer of each place', () => {
    const { emitters, spray } = run(5, 0, 0);
    const layers = spray.places.reduce((n, p) => n + p.layers.length, 0);
    expect(emitters.count).toBe(layers);
    expect(layers).toBeGreaterThan(0);
  });

  it('throws each layer near the eye, over time', () => {
    const textures = run(5, 0.1, 50).thrown.map((t) => t.texture);
    for (const layer of [
      'footDroplets',
      'footWhiteWater',
      'footMist',
      'lipWhiteWater',
      'lipMist',
    ])
      expect(textures).toContain(layer);
  });

  it('throws from across the whole width of a curtain', () => {
    const { thrown } = run(5, 0.05, 200);
    const fall = poured(stream(cliffPoints, 3))[0].falls[0];
    const half = (fallSprayWidth(fall) * 1.25) / 2;
    const zs = thrown
      .filter((t) => t.texture === 'footDroplets')
      .map((t) => t.z);
    expect(Math.min(...zs)).toBeLessThan(-half * 0.7);
    expect(Math.max(...zs)).toBeGreaterThan(half * 0.7);
    for (const z of zs) expect(Math.abs(z)).toBeLessThanOrEqual(half + 1e-4);
  });

  it('throws more from a wider curtain', () => {
    const at = (width: number) => {
      const s = { ...stream(cliffPoints, 3), width };
      const place = streamEmitters(poured(s)).find((x) =>
        x.layers.includes('footMist')
      )!;
      return particleEmitters(place, effects)[0].rate;
    };
    expect(at(12)).toBeGreaterThan(at(4));
  });

  it('replaces its emitters when the streams change, and clears them', () => {
    const { emitters, spray, particles } = run(5, 0, 0);
    const before = emitters.count;
    spray.sync(particles, [], 2);
    expect(emitters.count).toBe(0);
    spray.sync(particles, poured(stream(cliffPoints, 3)), 3);
    expect(emitters.count).toBe(before);
    spray.sync(particles, poured(stream(cliffPoints, 3)), 3);
    expect(emitters.count).toBe(before);
    spray.clear(particles);
    expect(emitters.count).toBe(0);
  });

  it('runs no emitters without effects', () => {
    const addEmitter = jest.fn();
    const spray = new StreamSpray();
    spray.sync(
      { addEmitter, removeEmitter: jest.fn() },
      poured(stream(cliffPoints, 3)),
      1
    );
    expect(addEmitter).not.toHaveBeenCalled();
  });
});
