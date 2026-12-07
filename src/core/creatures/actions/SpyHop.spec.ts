import { Vector3 } from 'rewild-common';
import { MovementSettings, SpyHopSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { MovementSystem, wrapAngle } from '../MovementSystem';
import { TestAnimator, TestWorld } from '../testWorld';
import {
  HEAD_OUT,
  PUMP_BEAT,
  PUMP_GAIN,
  SPY_HOP_CLIP,
  SpyHop,
  sideOnTurn,
} from './SpyHop';

const HOP: SpyHopSettings = { stand: [3, 3], pitch: 1.35 };
const SWIM: MovementSettings = {
  walkSpeed: 3,
  runSpeed: 13,
  turnRate: 1,
  acceleration: 4,
  climbSpeed: 1.5,
  pitch: 0.45,
  modes: {},
};
const DT = 1 / 60;
const LENGTH = 6;

function setup(depth = 20) {
  const world = new TestWorld();
  world.height = () => -depth;
  world.depth = () => depth;
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 1,
      surfaceMargin: 1,
      swim: { from: 'surface', band: [1, 10] },
    },
    world
  );
  const animator = new TestAnimator();
  const system = new MovementSystem(
    SWIM,
    habitat,
    world,
    [],
    animator,
    () => 0
  );
  system.length = LENGTH;
  system.place(0, -5, 0, 0);
  system.speed = 3;
  const hop = new SpyHop(HOP);
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      each?.();
      if (!system.action) return;
    }
  };
  return { world, system, hop, run, animator };
}

describe('sideOnTurn', () => {
  it('turns the nearer side square to a point', () => {
    expect(sideOnTurn(0.3)).toBeCloseTo(0.3 - Math.PI / 2);
    expect(sideOnTurn(-0.3)).toBeCloseTo(Math.PI / 2 - 0.3);
    expect(sideOnTurn(Math.PI / 2)).toBeCloseTo(0);
    expect(sideOnTurn(-Math.PI / 2)).toBeCloseTo(0);
  });
});

describe('SpyHop', () => {
  it('stands nose up with its head out, pumping, turns to look, and sinks back level', () => {
    const { system, hop, run } = setup();
    hop.lookX = 10;
    hop.lookZ = 10;
    expect(system.perform(hop)).toBe(true);
    let nose = -Infinity;
    let pitch = 0;
    let pump = 0;
    let beat = NaN;
    let heading = 0;
    let side = 0;
    let low = Infinity;
    let high = -Infinity;
    run(30, () => {
      pitch = Math.max(pitch, system.pitch);
      pump = Math.max(pump, system.strokeGain);
      nose = Math.max(nose, system.y + (LENGTH / 2) * Math.sin(system.pitch));
      if (hop.phase !== 'stand') return;
      heading = system.heading;
      side = wrapAngle(
        Math.atan2(hop.lookX - system.x, hop.lookZ - system.z) - heading
      );
      beat = system.beat;
      low = Math.min(low, system.y);
      high = Math.max(high, system.y);
    });

    expect(system.action).toBeNull();
    expect(pitch).toBeGreaterThan(HOP.pitch);
    expect(pitch).toBeLessThan(HOP.pitch + 0.1);
    expect(Math.abs(nose - LENGTH * HEAD_OUT)).toBeLessThan(LENGTH * 0.1);
    expect(pump).toBeCloseTo(PUMP_GAIN);
    expect(beat).toBe(PUMP_BEAT);
    expect(high - low).toBeGreaterThan(LENGTH * 0.05);
    // It turned its nearer side square to the point it looks at.
    expect(heading).toBeLessThan(-0.5);
    expect(side).toBeCloseTo(Math.PI / 2, 1);
    expect(system.pitch).toBeCloseTo(0);
    expect(system.y).toBeLessThan(0);
    expect(system.strokeGain).toBe(1);
    expect(Number.isNaN(system.beat)).toBe(true);
    expect(Number.isNaN(hop.lookX)).toBe(true);
  });

  it('refuses in water too shallow to stand in', () => {
    const needs = SpyHop.depthFor(LENGTH, HOP.pitch);
    expect(setup(needs - 0.1).system.perform(new SpyHop(HOP))).toBe(false);
    expect(setup(needs + 0.1).system.perform(new SpyHop(HOP))).toBe(true);
  });

  it('stops on taking fright', () => {
    const { system, hop } = setup();
    system.perform(hop);
    system.alarm(0, 0, 0, 5);
    system.update(DT);
    expect(system.action).toBeNull();
  });

  it('rides the swell near the player, and lets the waves go after', () => {
    const { world, system, hop, run } = setup();
    world.player = new Vector3(10, 0, 0);
    let time = 0;
    world.wave = () => 1.5 * Math.sin(time * 0.8);
    system.perform(hop);
    let worst = 0;
    run(30, () => {
      time += DT;
      if (hop.phase !== 'stand') return;
      const surface = 1.5 * Math.sin(time * 0.8);
      const head = system.y + (LENGTH / 2) * Math.sin(system.pitch);
      worst = Math.max(worst, Math.abs(head - surface - LENGTH * HEAD_OUT));
    });
    expect(worst).toBeLessThan(LENGTH * 0.1);
    expect(system.probe).toBe(-1);
    expect(world.probes.every((taken) => !taken)).toBe(true);
  });

  it('swims through it, and stops swimming however it ends', () => {
    const { system, hop, animator } = setup();
    system.perform(hop);
    expect(animator.calls).toEqual([`play ${SPY_HOP_CLIP}`]);
    system.die();
    expect(animator.calls).toEqual([
      `play ${SPY_HOP_CLIP}`,
      `stop ${SPY_HOP_CLIP}`,
    ]);
  });
});
