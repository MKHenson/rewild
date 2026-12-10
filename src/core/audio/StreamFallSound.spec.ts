import { Vector3 } from 'rewild-common';
import { AudioEngine } from 'rewild-audio';
import {
  FakeAudioBufferSourceNode,
  FakeAudioContext,
  FakePannerNode,
  installFakeAudioContext,
} from 'rewild-audio/lib/testing/FakeAudioContext';
import type { PouredFall } from 'rewild-renderer/lib/renderers/water/StreamRibbons';
import type { StreamFall } from 'rewild-renderer/lib/renderers/water/StreamCurtains';
import type { PouredStream } from 'rewild-renderer/lib/renderers/terrain/WaterPours';
import { FallWater, StreamFallSound } from './StreamFallSound';
import {
  FALL_FADE_TO,
  FALL_LEAST_DROP,
  fallDistanceGain,
  fallLevel,
  streamDistanceGain,
} from './streamMapping';

const LENGTHS: Record<string, number> = { 'stream-fall': 1200 };

const manifest = {
  sounds: Object.keys(LENGTHS).map((name) => ({
    name,
    files: [name],
    loop: true,
    source: 'test',
    license: 'own',
  })),
};

/** A curtain whose foot is at (x, 2, 0), falling `drop` metres from a lip
 *  `run` metres back along x. */
function fall(x: number, drop: number, flow = 1, run = 0): PouredFall {
  const source = {
    flow,
    drop,
    x: x - run,
    y: 2 + drop,
    z: 0,
    footX: x,
    footY: 2,
    footZ: 0,
  } as StreamFall;
  return { stream: {} as PouredStream, fall: source };
}

function water(...falls: PouredFall[]): FallWater {
  return { streamFalls: falls };
}

let restore: () => void;
let engine: AudioEngine;
let sound: StreamFallSound;

function sources(): FakeAudioBufferSourceNode[] {
  const ctx = engine.context as unknown as FakeAudioContext;
  return ctx.sources.filter((s) => s.buffer?.length === LENGTHS['stream-fall']);
}

function stand(x: number) {
  engine.setListener(
    new Vector3(x, 0, 0),
    new Vector3(0, 0, -1),
    new Vector3(0, 1, 0)
  );
}

function step(w: FallWater | null, seconds = 0.25) {
  sound.update(w, seconds);
  engine.update();
}

beforeEach(async () => {
  restore = installFakeAudioContext();
  engine = new AudioEngine(
    undefined,
    async (url) => new ArrayBuffer(LENGTHS[url])
  );
  engine.bank.random = () => 0.5;
  await engine.start();
  await engine.loadSounds(manifest);
  sound = new StreamFallSound(engine, engine.createScope());
});

afterEach(() => {
  restore();
});

describe('StreamFallSound', () => {
  it('plays at the foot of the loudest waterfall below the listener', () => {
    stand(0);
    step(water(fall(80, 10), fall(20, 10)));
    expect(sources()).toHaveLength(1);
    const panner = sources()[0].outputs[0].outputs[0]
      .outputs[0] as FakePannerNode;
    expect(panner.positionX.value).toBeCloseTo(20, 6);
    expect(panner.positionY.value).toBeCloseTo(3, 6);
  });

  it('plays from the point of the sheet nearest the listener', () => {
    stand(-500);
    step(water(fall(0, 10, 1, 500)));
    expect(sources()).toHaveLength(1);
    const panner = sources()[0].outputs[0].outputs[0]
      .outputs[0] as FakePannerNode;
    expect(panner.positionX.value).toBeLessThan(-400);
  });

  it('is silent for a short drop, out of reach, or with no water', () => {
    stand(0);
    step(water(fall(10, FALL_LEAST_DROP - 0.5)));
    expect(sources()).toHaveLength(0);
    step(water(fall(FALL_FADE_TO + 10, 10)));
    expect(sources()).toHaveLength(0);
    step(null);
    expect(sources()).toHaveLength(0);
  });
});

describe('fall mapping', () => {
  it('carries further than a stream', () => {
    expect(fallDistanceGain(1)).toBe(1);
    expect(fallDistanceGain(40)).toBeGreaterThan(streamDistanceGain(40));
    expect(fallDistanceGain(FALL_FADE_TO)).toBe(0);
  });

  it('grows louder with more flow and a taller drop', () => {
    expect(fallLevel(1, FALL_LEAST_DROP - 0.1)).toBe(0);
    expect(fallLevel(1, 10)).toBeGreaterThan(fallLevel(0.05, 10));
    expect(fallLevel(1, 20)).toBeGreaterThan(fallLevel(1, 4));
    expect(fallLevel(100, 100)).toBe(1);
  });
});
