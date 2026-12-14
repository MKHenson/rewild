import { Vector3 } from 'rewild-common';
import type { Leap } from './actions/Leap';
import { Breathing } from './Breathing';
import { BreathSettings, MovementSettings } from './CreaturePresets';
import { WaterHabitat } from './Habitat';
import { IMovementMode, MovementSystem } from './MovementSystem';
import { TestSounds, TestWorld } from './testWorld';

const BREATH: BreathSettings = {
  every: [10, 10],
  breaths: [3, 3],
  gap: [2, 2],
  depth: 0.5,
  blowhole: 2,
  spout: 1,
};

const SWIM: MovementSettings = {
  walkSpeed: 2,
  runSpeed: 4,
  turnRate: 1,
  acceleration: 2,
  cruiseSpeed: 2,
  climbSpeed: 1.5,
  pitch: 0.45,
  modes: {},
};

class NamedMode implements IMovementMode {
  constructor(readonly name: string) {}
  score(): number {
    return 1;
  }
  enter(): void {}
  exit(): void {}
  update(_dt: number, system: MovementSystem): void {
    system.steerTo(system.x + 100, system.z, 2);
  }
  serialize() {
    return {};
  }
  restore(): void {}
}

function setup(mode = 'wander', breath: BreathSettings = BREATH) {
  const world = new TestWorld();
  world.height = () => -20;
  world.depth = () => 20;
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 2,
      surfaceMargin: 1,
      swim: { from: 'surface', band: [1, 10] },
    },
    world
  );
  const system = new MovementSystem(SWIM, habitat, world, [
    new NamedMode(mode),
  ]);
  system.place(0, -8, 0, Math.PI / 2);
  const breathing = new Breathing(breath, 1, () => 0);
  const blows: number[][] = [];
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.05) {
      if (breathing.update(0.05, system)) {
        const { x, y, z } = breathing.blowAt;
        blows.push([x, y, z]);
      }
      system.update(0.05);
    }
  };
  /** Steps until `done`, for `limit` seconds at most. */
  const until = (done: () => boolean, limit = 60) => {
    for (let t = 0; t < limit && !done(); t += 0.05) run(0.05);
  };
  return { world, system, breathing, blows, run, until };
}

describe('Breathing', () => {
  it('rises until its pivot sits its depth under the surface', () => {
    const { system, breathing, run, until } = setup();
    run(1);
    expect(breathing.phase).toBe('rising');
    until(() => breathing.phase === 'up');
    expect(breathing.phase).toBe('up');
    expect(system.y).toBeCloseTo(-0.5, 0);
  });

  it('blows its breaths from its blowhole at the surface, then dives', () => {
    const { system, breathing, blows, run, until } = setup();
    until(() => breathing.phase === 'up');
    const upAt = { x: system.x, z: system.z };
    until(() => breathing.phase === 'under');
    expect(blows.length).toBe(3);
    expect(blows[0][1]).toBeCloseTo(0);
    expect(blows[0][0]).toBeGreaterThan(upAt.x);
    expect(breathing.phase).toBe('under');
    expect(Number.isNaN(system.surfaceDepth)).toBe(true);
    run(10);
    expect(system.y).toBeLessThan(-1);
  });

  it('does not set off up while it hunts', () => {
    const { system, breathing, run } = setup('hunt');
    system.update(0.05);
    run(5);
    expect(breathing.phase).toBe('under');
  });

  it('turns back down if it takes fright on the way up', () => {
    const { system, breathing, run } = setup();
    run(0.5);
    expect(breathing.phase).toBe('rising');
    system.alarm(0, 0, 0, 5);
    run(0.1);
    expect(breathing.phase).toBe('under');
    expect(Number.isNaN(system.surfaceDepth)).toBe(true);
  });

  it('rides the waves near the player, and lets the probe go as it dives', () => {
    const { world, system, breathing, run, until } = setup();
    world.player = new Vector3(0, 0, 0);
    world.wave = () => 0.8;
    run(1);
    expect(system.probe).toBeGreaterThanOrEqual(0);
    until(() => breathing.phase === 'up');
    expect(system.y).toBeCloseTo(0.3, 0);
    until(() => breathing.phase === 'under');
    expect(system.probe).toBe(-1);
    expect(world.probes.every((taken) => !taken)).toBe(true);
  });

  it('rides a swell closely while up', () => {
    const { world, system, breathing, run, until } = setup();
    world.player = new Vector3(0, 0, 0);
    let swell = 0;
    world.wave = () => swell;
    until(() => breathing.phase === 'up');
    let worst = 0;
    for (let t = 0; t < 2; t += 0.05) {
      swell = Math.sin(t * 2) * 1.2;
      run(0.05);
      worst = Math.max(worst, Math.abs(system.y - (swell - 0.5)));
    }
    expect(worst).toBeLessThan(0.4);
  });

  it('reads the water at rest away from the player', () => {
    const { world, system, breathing, until } = setup();
    world.player = new Vector3(500, 0, 0);
    world.wave = () => 0.8;
    until(() => breathing.phase === 'up');
    expect(system.probe).toBe(-1);
    expect(system.y).toBeCloseTo(-0.5, 0);
  });

  it('lets go of the surface as it stops', () => {
    const { system, breathing, run } = setup();
    run(1);
    breathing.stop(system);
    expect(breathing.phase).toBe('under');
    expect(Number.isNaN(system.surfaceDepth)).toBe(true);
  });
});

describe('MovementSystem after a breath', () => {
  it('swims back down into its range without dropping', () => {
    const { system } = setup();
    const sounds = new TestSounds();
    system.sounds = sounds;
    system.place(0, -0.5, 0, 0);
    let fastest = 0;
    for (let t = 0; t < 10; t += 0.05) {
      const before = system.y;
      system.update(0.05);
      fastest = Math.max(fastest, (before - system.y) / 0.05);
    }
    expect(system.y).toBeLessThan(-1);
    expect(fastest).toBeLessThanOrEqual(SWIM.climbSpeed! + 0.01);
    expect(sounds.named('hitWater')).toEqual([]);
  });

  it('goes up out of air while it hunts, and a blow fills it', () => {
    const { system, breathing, blows, run, until } = setup('hunt', {
      ...BREATH,
      every: [1000, 1000],
      hold: 20,
    });
    run(19);
    expect(breathing.phase).toBe('under');
    until(() => breathing.phase === 'up', 40);
    expect(breathing.phase).toBe('up');
    expect(system.y).toBeGreaterThan(-1);
    until(() => blows.length > 0, 5);
    expect(breathing.air).toBe(1);
  });

  it('fills its breath as it leaps', () => {
    const { system, breathing, run } = setup('wander', {
      ...BREATH,
      every: [1000, 1000],
      hold: 20,
    });
    breathing.timer = 1000;
    run(10);
    expect(breathing.air).toBeLessThan(0.6);
    system.leap = { phase: 'air' } as unknown as Leap;
    system.action = { start: () => true, update: () => true };
    breathing.update(0.05, system);
    expect(breathing.air).toBe(1);
  });
});
