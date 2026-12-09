import { Vector3 } from 'rewild-common';
import { AudioEngine } from 'rewild-audio';
import {
  FakeAudioBufferSourceNode,
  FakeAudioContext,
  FakePannerNode,
  installFakeAudioContext,
} from 'rewild-audio/lib/testing/FakeAudioContext';
import type { StreamPoint } from 'rewild-renderer/lib/renderers/water/StreamRibbons';
import { StreamSound, StreamWater } from './StreamSound';
import { STREAM_FADE_TO, streamDistanceGain, streamLevel } from './streamMapping';

const LENGTHS: Record<string, number> = { 'stream-running': 1000 };

const manifest = {
  sounds: Object.keys(LENGTHS).map((name) => ({
    name,
    files: [name],
    loop: true,
    source: 'test',
    license: 'own',
  })),
};

/** A stream along x = 0 at height 4, carrying `flow`. */
function water(flow = 1): StreamWater {
  return {
    nearestStream(x: number, z: number, reach: number, out: StreamPoint) {
      if (Math.abs(x) > reach) return false;
      out.x = 0;
      out.y = 4;
      out.z = z;
      out.distance = Math.abs(x);
      out.flow = flow;
      return true;
    },
  };
}

let restore: () => void;
let engine: AudioEngine;
let sound: StreamSound;

function sources(): FakeAudioBufferSourceNode[] {
  const ctx = engine.context as unknown as FakeAudioContext;
  return ctx.sources.filter((s) => s.buffer?.length === LENGTHS['stream-running']);
}

function stand(x: number) {
  engine.setListener(new Vector3(x, 0, 0), new Vector3(0, 0, -1), new Vector3(0, 1, 0));
}

function step(w: StreamWater | null, seconds = 0.25) {
  sound.update(w, seconds);
  engine.update();
}

beforeEach(async () => {
  restore = installFakeAudioContext();
  engine = new AudioEngine(undefined, async (url) => new ArrayBuffer(LENGTHS[url]));
  engine.bank.random = () => 0.5;
  await engine.start();
  await engine.loadSounds(manifest);
  sound = new StreamSound(engine, engine.createScope());
});

afterEach(() => {
  restore();
});

describe('StreamSound', () => {
  it('runs from the nearest point on the stream', () => {
    stand(10);
    step(water());
    expect(sources()).toHaveLength(1);
    const panner = sources()[0].outputs[0].outputs[0].outputs[0] as FakePannerNode;
    expect(panner.positionX.value).toBeCloseTo(0, 6);
    expect(panner.positionY.value).toBeCloseTo(4.5, 6);
  });

  it('is silent with no stream in reach', () => {
    stand(STREAM_FADE_TO + 10);
    step(water());
    expect(sources()).toHaveLength(0);
    stand(10);
    step(null);
    expect(sources()).toHaveLength(0);
  });
});

describe('streamMapping', () => {
  it('fades with distance', () => {
    expect(streamDistanceGain(1)).toBe(1);
    expect(streamDistanceGain(10)).toBeLessThan(1);
    expect(streamDistanceGain(STREAM_FADE_TO)).toBe(0);
  });

  it('grows louder with more flow', () => {
    expect(streamLevel(0.001)).toBeCloseTo(0.35);
    expect(streamLevel(1)).toBeGreaterThan(streamLevel(0.05));
    expect(streamLevel(100)).toBe(1);
  });
});
