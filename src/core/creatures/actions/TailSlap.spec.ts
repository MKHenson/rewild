import { Vector3 } from 'rewild-common';
import { MovementSettings, TailSlapSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { MovementSystem } from '../MovementSystem';
import { TestWorld } from '../testWorld';
import {
  BEND_DOWN,
  BEND_UP,
  SLAP_PITCH,
  SLAP_SPEED,
  TailSlap,
} from './TailSlap';

const SLAP: TailSlapSettings = { slaps: [2, 2], depth: 0.6 };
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
  const system = new MovementSystem(SWIM, habitat, world, [], null, () => 0);
  system.length = 6;
  system.place(0, -5, 0, Math.PI / 2);
  system.speed = 3;
  const splashes: number[][] = [];
  system.onSplash = (x, y, z, speed) => splashes.push([x, y, z, speed]);
  const slap = new TailSlap(SLAP);
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      each?.();
      if (!system.action) return;
    }
  };
  return { world, system, slap, splashes, run };
}

describe('TailSlap', () => {
  it('rides the swell near the player as it slaps', () => {
    const { world, system, slap, run } = setup();
    world.player = new Vector3(10, 0, 0);
    let time = 0;
    world.wave = () => 1.5 * Math.sin(time * 0.8);
    system.perform(slap);
    let worst = 0;
    run(30, () => {
      time += DT;
      if (slap.phase === 'rise') return;
      const surface = 1.5 * Math.sin(time * 0.8);
      worst = Math.max(worst, Math.abs(system.y - (surface - SLAP.depth)));
    });
    expect(worst).toBeLessThan(0.5);
    expect(world.probes.every((taken) => !taken)).toBe(true);
  });

  it('comes up, lifts its flukes nose down and slaps them down behind it', () => {
    const { system, slap, splashes, run } = setup();
    expect(system.perform(slap)).toBe(true);
    let up = 0;
    let down = 0;
    let pitch = 0;
    let stroke = 1;
    run(30, () => {
      if (Number.isNaN(system.bend)) return;
      up = Math.max(up, system.bend);
      down = Math.min(down, system.bend);
      pitch = Math.min(pitch, system.pitch);
      stroke = Math.min(stroke, system.strokeGain);
    });

    expect(system.action).toBeNull();
    expect(splashes.length).toBe(2);
    expect(up).toBeCloseTo(BEND_UP);
    expect(down).toBeCloseTo(BEND_DOWN);
    expect(pitch).toBeCloseTo(SLAP_PITCH, 2);
    expect(stroke).toBeCloseTo(0);
    expect(system.y).toBeCloseTo(-SLAP.depth, 1);
    expect(Number.isNaN(system.bend)).toBe(true);
    expect(system.strokeGain).toBe(1);
    const [x, y, , speed] = splashes[0];
    expect(y).toBe(0);
    expect(speed).toBe(SLAP_SPEED);
    expect(x).toBeLessThan(system.x - 2);
  });

  it('refuses in water too shallow to tip in', () => {
    const { system, slap } = setup(2);
    expect(system.perform(slap)).toBe(false);
  });

  it('stops on taking fright', () => {
    const { system, slap } = setup();
    system.perform(slap);
    system.alarm(0, 0, 0, 5);
    system.update(DT);
    expect(system.action).toBeNull();
    expect(Number.isNaN(system.bend)).toBe(true);
  });
});
