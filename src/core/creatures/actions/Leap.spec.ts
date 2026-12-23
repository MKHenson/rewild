import { LeapSettings, MovementSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { MovementSystem } from '../MovementSystem';
import { TestWorld } from '../testWorld';
import { FALL_ROLL, Leap, MIN_RUN_DEPTH } from './Leap';

const LEAP: LeapSettings = { speed: 10, angle: 0.85, depth: 5 };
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

function setup(depth = 20, shore = Infinity, random = Math.random) {
  const world = new TestWorld();
  world.height = (x) => (x < shore ? -depth : 1);
  world.depth = (x) => (x < shore ? depth : 0);
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 1,
      surfaceMargin: 1,
      swim: { from: 'surface', band: [1, 10] },
    },
    world
  );
  const system = new MovementSystem(SWIM, habitat, world, [], null, random);
  system.length = 6;
  system.place(0, -3, 0, Math.PI / 2);
  system.speed = 3;
  const splashes: number[][] = [];
  system.onSplash = (x, y, z, speed) => splashes.push([x, y, z, speed]);
  const leap = new Leap(LEAP);
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      each?.();
      if (!system.action) return;
    }
  };
  return { world, system, leap, splashes, run };
}

describe('Leap', () => {
  it('runs up, flies an arc out of the water pitched along it, and comes back', () => {
    const { system, leap, splashes, run } = setup();
    expect(system.perform(leap)).toBe(true);
    let top = -Infinity;
    let highest = 0;
    let lowest = 0;
    let stroke = 1;
    run(20, () => {
      top = Math.max(top, system.y);
      if (leap.phase === 'air') {
        highest = Math.max(highest, system.pitch);
        lowest = Math.min(lowest, system.pitch);
        stroke = Math.min(stroke, system.strokeGain);
      }
    });

    expect(system.action).toBeNull();
    expect(top).toBeGreaterThan(2);
    expect(highest).toBeGreaterThan(0.6);
    expect(lowest).toBeLessThan(-0.6);
    expect(stroke).toBeLessThan(0.1);
    expect(system.strokeGain).toBe(1);
    expect(system.y).toBeLessThan(0);
    expect(splashes.length).toBe(2);
    expect(splashes[0][1]).toBe(0);
    expect(splashes[1][0]).toBeGreaterThan(splashes[0][0] + 5);
    expect(splashes[0][3]).toBeGreaterThan(8);
    expect(system.z).toBeCloseTo(0);
  });

  it('by its steep chance breaches near straight up and falls back on its side', () => {
    const { system, splashes, run } = setup(20, Infinity, () => 0);
    const leap = new Leap({ ...LEAP, steep: { chance: 0.5, angle: 1.35 } });
    system.perform(leap);
    expect(leap.steep).toBe(true);
    let top = -Infinity;
    let roll = 0;
    let rising = 0;
    run(20, () => {
      top = Math.max(top, system.y);
      roll = Math.max(roll, Math.abs(system.roll));
      if (leap.phase === 'air' && system.verticalSpeed > 0)
        rising = Math.max(rising, system.pitch);
    });
    expect(top).toBeGreaterThan(3.5);
    expect(rising).toBeCloseTo(1.35);
    expect(roll).toBeGreaterThan(FALL_ROLL * 0.6);
    expect(system.roll).toBe(0);
    expect(Math.abs(splashes[1][0] - splashes[0][0])).toBeLessThan(8);
  });

  it('swims on afterwards at its own speed', () => {
    const { system, leap, run } = setup();
    system.perform(leap);
    run(20);
    expect(system.speed).toBeLessThanOrEqual(LEAP.speed);
    expect(system.speed).toBeGreaterThanOrEqual(SWIM.walkSpeed);
    system.update(DT);
    expect(system.action).toBeNull();
  });

  it('keeps off a shallow bed and refuses where the water is too shallow', () => {
    const shallow = setup(MIN_RUN_DEPTH + 1 + 1.5 - 0.1);
    expect(shallow.system.perform(shallow.leap)).toBe(false);

    const { system, leap, run } = setup(8);
    expect(system.perform(leap)).toBe(true);
    let bottom = Infinity;
    run(20, () => (bottom = Math.min(bottom, system.y)));
    expect(bottom).toBeGreaterThanOrEqual(-8 + 1 + 6 * 0.25 - 1e-6);
  });

  it('aimed, rises from where it is and keeps its stroke in the air', () => {
    const { system, splashes, run } = setup();
    const leap = new Leap({ ...LEAP, stroke: 1, pitchRate: 4, clear: 5 });
    leap.aim(1);
    expect(system.perform(leap)).toBe(true);
    expect(leap.phase).toBe('rise');
    let bottom = Infinity;
    let stroke = 1;
    run(20, () => {
      bottom = Math.min(bottom, system.y);
      if (leap.phase === 'air') stroke = Math.min(stroke, system.strokeGain);
    });
    expect(bottom).toBeGreaterThan(-3.1);
    expect(stroke).toBe(1);
    expect(splashes.length).toBe(2);
    expect(splashes[0][0]).toBeLessThan(4);
  });

  it('does not leap toward the shore', () => {
    const { system, leap } = setup(20, 20);
    expect(system.perform(leap)).toBe(false);
    system.heading = -Math.PI / 2;
    expect(system.perform(leap)).toBe(true);
  });

  it('gives up its run up on taking fright, but not in the air', () => {
    const { system, leap, run } = setup();
    system.perform(leap);
    system.alarm(0, 0, 0, 5);
    system.update(DT);
    expect(system.action).toBeNull();

    system.alarmTime = 0;
    system.perform(leap);
    run(20, () => {
      if (leap.phase === 'air') system.alarm(0, 0, 0, 5);
    });
    expect(leap.phase).toBe('enter');
  });
});
