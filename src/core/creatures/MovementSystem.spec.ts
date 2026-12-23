import { Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { BehaviourState } from 'rewild-routing';
import { MovementSettings } from './CreaturePresets';
import { AirHabitat, BedHabitat, Habitat, WaterHabitat } from './Habitat';
import { CreatureGroup } from './CreatureGroup';
import { BUMP_KEEP, IMovementMode, MovementSystem } from './MovementSystem';
import { TestAnimator, TestSounds, TestWorld } from './testWorld';

const SETTINGS: MovementSettings = {
  walkSpeed: 1,
  runSpeed: 3,
  turnRate: 4,
  acceleration: 6,
  modes: {},
};

class GoalMode implements IMovementMode {
  wants = 1;
  goalX = 0;
  goalZ = 0;
  speed = 1;
  entered = 0;
  exited = 0;
  state: BehaviourState = {};

  constructor(readonly name: string) {}

  score(): number {
    return this.wants;
  }
  enter(): void {
    this.entered++;
  }
  exit(): void {
    this.exited++;
  }
  update(_dt: number, system: MovementSystem): void {
    system.steerTo(this.goalX, this.goalZ, this.speed);
  }
  serialize(): BehaviourState {
    return { goalX: this.goalX };
  }
  restore(state: BehaviourState): void {
    this.state = state;
  }
}

const anywhere: Habitat = { canBe: () => true };

function setup(habitat: Habitat = anywhere, modes = [new GoalMode('a')]) {
  const world = new TestWorld();
  const system = new MovementSystem(SETTINGS, habitat, world, modes);
  system.place(0, 0, 0, 0);
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.05) system.update(0.05);
  };
  return { world, system, modes, run };
}

describe('MovementSystem', () => {
  it('is carried at the mouth of its captor, its modes let go, until it is freed', () => {
    const { system, modes, run } = setup();
    modes[0].goalX = 20;
    run(0.5);
    expect(system.activeMode).toBe('a');
    let holding = true;
    system.captor = {
      mouth: (out) => {
        if (!holding) return false;
        out.set(5, -2, 7);
        return true;
      },
      across: () => 1.2,
    };
    run(1);
    expect([system.x, system.y, system.z]).toEqual([5, -2, 7]);
    expect(system.heading).toBe(1.2);
    expect(system.activeMode).toBeNull();
    expect(modes[0].exited).toBe(1);
    holding = false;
    run(0.5);
    expect(system.captor).toBeNull();
    expect(system.activeMode).toBe('a');
    expect(system.x).toBeGreaterThan(5);
  });

  it('gives control to the top-scoring mode, entering and exiting once', () => {
    const low = new GoalMode('low');
    const high = new GoalMode('high');
    high.wants = 0;
    const { system } = setup(anywhere, [low, high]);

    system.update(0.05);
    system.update(0.05);
    expect(system.activeMode).toBe('low');
    expect(low.entered).toBe(1);

    high.wants = 2;
    system.update(0.05);
    system.update(0.05);
    expect(system.activeMode).toBe('high');
    expect(low.exited).toBe(1);
    expect(high.entered).toBe(1);
  });

  it('walks to the goal and stops there', () => {
    const { system, modes, run } = setup();
    modes[0].goalX = 4;
    modes[0].goalZ = 3;
    run(10);

    expect(system.arrived).toBe(true);
    expect(Math.hypot(system.x - 4, system.z - 3)).toBeLessThan(0.35);
    expect(system.speed).toBe(0);
  });

  it('keeps its speed through a goal it steers to without braking', () => {
    const { system, modes, run } = setup();
    const mode = modes[0];
    mode.speed = 3;
    mode.goalZ = 6;
    mode.update = (_dt, s) => s.steerTo(mode.goalX, mode.goalZ, 3, false);
    run(1.8);
    expect(system.z).toBeGreaterThan(4);
    expect(system.speed).toBe(3);
    run(0.5);
    expect(system.z).toBeGreaterThan(6);
    expect(system.speed).toBe(3);
  });

  it('follows the ground height', () => {
    const { world, system, modes, run } = setup();
    world.height = (x) => x * 0.5;
    modes[0].goalX = 4;
    run(10);

    expect(system.y).toBeCloseTo(system.x * 0.5);
  });

  it('turns to walk along the shore instead of into the water', () => {
    const shore: Habitat = { canBe: (_x, z) => z < 5 };
    const { system, modes, run } = setup(shore);
    modes[0].goalX = 8;
    modes[0].goalZ = 20;
    modes[0].speed = 3;
    run(3);

    expect(system.z).toBeLessThan(5);
    expect(system.x).toBeGreaterThan(3);
    expect(Math.sin(system.heading)).toBeGreaterThan(0.9);
    expect(system.blocked).toBe(false);
  });

  it('stops at the point nearest a goal it cannot reach instead of pacing', () => {
    const shore: Habitat = { canBe: (_x, z) => z < 5 };
    const { system, modes } = setup(shore);
    modes[0].goalX = 2;
    modes[0].goalZ = 20;
    modes[0].speed = 3;

    let stoppedAt = -1;
    for (let t = 0; t < 6 && stoppedAt < 0; t += 0.05) {
      system.update(0.05);
      if (system.blocked) stoppedAt = system.x;
    }

    expect(system.speed).toBe(0);
    expect(stoppedAt).toBeGreaterThan(1.5);
    expect(stoppedAt).toBeLessThan(3.5);
  });

  it('stops and reports blocked when no direction is inside the habitat', () => {
    const island: Habitat = { canBe: (x, z) => Math.hypot(x, z) < 1e-3 };
    const { system, modes, run } = setup(island);
    modes[0].goalZ = 5;
    run(1);

    expect(system.blocked).toBe(true);
    expect(system.speed).toBe(0);
    expect(system.z).toBe(0);
  });

  it('turns back at a dead end rather than stalling, while it cruises', () => {
    const channel: Habitat = { canBe: (x, z) => Math.abs(x) < 2 && z < 5 };
    const world = new TestWorld();
    const mode = new GoalMode('a');
    const system = new MovementSystem(
      { ...SETTINGS, cruiseSpeed: 0.5 },
      channel,
      world,
      [mode]
    );
    system.place(0, 0, 0, 0);
    mode.goalZ = 20;
    mode.speed = 3;
    let stalled = 0;
    for (let t = 0; t < 10; t += 0.05) {
      system.update(0.05);
      if (system.speed === 0) stalled++;
    }
    expect(stalled).toBe(0);
    expect(system.z).toBeLessThan(5);
  });

  it('walks freely back into its habitat from outside it', () => {
    const shore: Habitat = { canBe: (_x, z) => z < 5 };
    const { system, modes, run } = setup(shore);
    system.place(0, 0, 8, Math.PI);
    modes[0].goalZ = 0;
    run(10);

    expect(system.z).toBeLessThan(5);
  });

  it('survives serialize then restore', () => {
    const { system, modes, run } = setup();
    modes[0].goalX = 3;
    run(1);
    const copy = setup();
    copy.system.restore(system.serialize());

    expect(copy.system.x).toBeCloseTo(system.x);
    expect(copy.system.heading).toBeCloseTo(system.heading);
    expect(copy.system.activeMode).toBe('a');
    expect(copy.modes[0].state).toEqual({ goalX: 3 });
  });

  it('falls to the ground from a height, and snaps on small steps', () => {
    const { world, system, run } = setup();
    world.height = () => 0;
    system.place(0, 20, 0, 0);
    system.update(0.05);
    expect(system.y).toBeGreaterThan(19);
    expect(system.y).toBeLessThan(20);

    run(5);
    expect(system.y).toBe(0);
  });
});

describe('MovementSystem in the wrong medium', () => {
  const lakeAtPositiveZ = (world: TestWorld) => {
    world.depth = (_x, z) => (z > 0 ? 5 : 0);
  };

  function stranded(habitat: (world: TestWorld) => Habitat) {
    const world = new TestWorld();
    lakeAtPositiveZ(world);
    const mode = new GoalMode('a');
    mode.goalX = 10;
    const animator = new TestAnimator();
    const system = new MovementSystem(
      SETTINGS,
      habitat(world),
      world,
      [mode],
      animator
    );
    return { world, mode, system };
  }

  it('falls to the ground and stays still, then recovers in habitat', () => {
    const { world, mode, system } = stranded(
      (w) =>
        new WaterHabitat(
          { type: 'water', bedMargin: 0.5, surfaceMargin: 0.5 },
          w
        )
    );
    system.place(0, 4, -5, 0);
    for (let t = 0; t < 5; t += 0.05) system.update(0.05);

    expect(system.stranded).toBe(true);
    expect(system.activeMode).toBeNull();
    expect(system.y).toBe(0);
    expect(system.x).toBe(0);
    expect(system.z).toBe(-5);
    expect(system.speed).toBe(0);
    expect(mode.entered).toBe(0);

    world.depth = () => 5;
    system.update(0.05);
    expect(system.stranded).toBe(false);
    expect(system.activeMode).toBe('a');
    expect(mode.entered).toBe(1);
  });

  it('stops the active mode when it becomes stranded', () => {
    const { world, mode, system } = stranded(
      (w) =>
        new WaterHabitat(
          { type: 'water', bedMargin: 0.5, surfaceMargin: 0.5 },
          w
        )
    );
    system.place(0, 2, 5, 0);
    system.update(0.05);
    expect(system.activeMode).toBe('a');

    world.depth = () => 0;
    system.update(0.05);
    expect(system.activeMode).toBeNull();
    expect(mode.exited).toBe(1);
  });
});

describe('MovementSystem skittish', () => {
  function skittish(growth: number) {
    const world = new TestWorld();
    const system = new MovementSystem(
      {
        ...SETTINGS,
        skittish: { distance: 5, chance: 1, time: [3, 3] },
      },
      anywhere,
      world,
      [new GoalMode('a')]
    );
    system.place(0, 0, 0, 0);
    system.growth = growth;
    return { world, system };
  }

  it('takes fright as the player comes close, once each time, the smaller the likelier', () => {
    const small = skittish(0);
    small.world.player = new Vector3(10, 0, 0);
    small.system.update(0.05);
    expect(small.system.alarmTime).toBe(0);
    small.world.player.set(4, 0, 0);
    small.system.update(0.05);
    expect(small.system.alarmTime).toBeCloseTo(3);
    small.system.alarmTime = 0;
    small.system.update(0.05);
    expect(small.system.alarmTime).toBe(0);
    small.world.player.set(10, 0, 0);
    small.system.update(0.05);
    small.world.player.set(4, 0, 0);
    small.system.update(0.05);
    expect(small.system.alarmTime).toBeGreaterThan(2);

    const large = skittish(1);
    large.world.player = new Vector3(4, 0, 0);
    large.system.update(0.05);
    expect(large.system.alarmTime).toBe(0);
  });
});

describe('MovementSystem swimming', () => {
  const SWIM: MovementSettings = {
    walkSpeed: 1,
    runSpeed: 2,
    turnRate: 2,
    acceleration: 2,
    cruiseSpeed: 0.5,
    climbSpeed: 0.5,
    modes: {},
  };

  function swimmer() {
    const world = new TestWorld();
    world.height = () => -6;
    world.depth = () => 6;
    const habitat = new WaterHabitat(
      { type: 'water', bedMargin: 0.5, surfaceMargin: 0.5 },
      world
    );
    const mode = new GoalMode('a');
    const system = new MovementSystem(SWIM, habitat, world, [mode]);
    return { world, mode, system };
  }

  it('splashes once as it drops into the water, sized by its fall', () => {
    const { system } = swimmer();
    const sounds = new TestSounds();
    system.sounds = sounds;
    system.length = 0.4;
    system.place(0, 3, 0, 0);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);

    const hits = sounds.named('hitWater');
    expect(hits.length).toBe(1);
    expect(hits[0][1]).toBeCloseTo(-0.5);
    expect(hits[0][3]).toBe(0.4);
    expect(hits[0][4]).toBeGreaterThan(5);
  });

  it('makes no splash for a small drop inside the water', () => {
    const { system } = swimmer();
    const sounds = new TestSounds();
    system.sounds = sounds;
    system.place(0, -0.3, 0, 0);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(sounds.calls).toEqual([]);
  });

  it('moves to the height it aims for', () => {
    const { mode, system } = swimmer();
    system.place(0, -3, 0, 0);
    mode.goalZ = 200;
    system.goalLevel = 1;
    for (let t = 0; t < 30; t += 0.05) system.update(0.05);
    expect(system.y).toBeCloseTo(-0.5, 1);

    system.goalLevel = 0;
    for (let t = 0; t < 30; t += 0.05) system.update(0.05);
    expect(system.y).toBeCloseTo(-5.5, 1);
  });

  it('stays between the bed and the surface as the bed rises', () => {
    const { world, mode, system } = swimmer();
    world.height = (_x, z) => -6 + z * 0.2;
    world.depth = (_x, z) => 6 - z * 0.2;
    system.place(0, -5.4, 0, 0);
    mode.goalZ = 200;
    system.goalLevel = 0;
    for (let t = 0; t < 40; t += 0.05) {
      system.update(0.05);
      expect(system.y).toBeGreaterThanOrEqual(-6 + system.z * 0.2);
      expect(system.y).toBeLessThanOrEqual(-0.5);
    }
  });

  it('falls into the water from above the surface', () => {
    const { system } = swimmer();
    system.place(0, 5, 0, 0);
    system.update(0.05);
    expect(system.y).toBeLessThan(5);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.y).toBeLessThanOrEqual(-0.5);
  });

  it('never stops while it can move', () => {
    const { mode, system } = swimmer();
    system.place(0, -3, 0, 0);
    mode.speed = 0;
    for (let t = 0; t < 2; t += 0.05) system.update(0.05);
    expect(system.speed).toBeCloseTo(0.5);
    expect(system.z).toBeGreaterThan(0);
  });

  it('tilts its nose up as it climbs, and levels out at its height', () => {
    const world = new TestWorld();
    world.height = () => -20;
    world.depth = () => 20;
    const habitat = new WaterHabitat(
      { type: 'water', bedMargin: 0.5, surfaceMargin: 0.5 },
      world
    );
    const mode = new GoalMode('a');
    const system = new MovementSystem({ ...SWIM, pitch: 0.4 }, habitat, world, [
      mode,
    ]);
    system.place(0, -19, 0, 0);
    mode.goalZ = 500;
    system.goalLevel = 1;
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.pitch).toBeGreaterThan(0.1);
    expect(system.pitch).toBeLessThanOrEqual(0.4);

    const transform = new Transform();
    system.applyTo(transform);
    transform.updateMatrix();
    const forward = new Vector3(0, 0, 1).applyQuaternion(transform.quaternion);
    expect(forward.y).toBeGreaterThan(0.1);
    expect(forward.z).toBeGreaterThan(0.5);

    for (let t = 0; t < 80; t += 0.05) system.update(0.05);
    expect(Math.abs(system.pitch)).toBeLessThan(0.02);
  });

  it('stays level without a pitch limit', () => {
    const { mode, system } = swimmer();
    system.place(0, -5, 0, 0);
    mode.goalZ = 200;
    system.goalLevel = 1;
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.pitch).toBe(0);
  });

  it('measures the player in 3D', () => {
    const { system } = swimmer();
    system.place(0, -3, 0, 0);
    expect(system.distanceTo(3, 1, 0)).toBeCloseTo(5);
  });

  it('turns back at the shore', () => {
    const { world, mode, system } = swimmer();
    world.depth = (_x, z) => (z < 5 ? 6 : 0);
    system.place(0, -3, 0, 0);
    mode.goalZ = 50;
    for (let t = 0; t < 30; t += 0.05) {
      system.update(0.05);
      expect(system.z).toBeLessThan(5);
    }
    expect(system.stranded).toBe(false);
  });
});

describe('MovementSystem flying', () => {
  const FLY: MovementSettings = {
    walkSpeed: 6,
    runSpeed: 9,
    turnRate: 1,
    acceleration: 4,
    cruiseSpeed: 5,
    climbSpeed: 3,
    bank: 0.5,
    modes: {},
  };

  function flier() {
    const world = new TestWorld();
    const habitat = new AirHabitat(
      { type: 'air', band: [10, 20], lookAhead: 3 },
      world
    );
    const mode = new GoalMode('a');
    const system = new MovementSystem(FLY, habitat, world, [mode]);
    return { world, mode, system };
  }

  it('rises off the ground into its band and does not fall', () => {
    const { mode, system } = flier();
    system.place(0, 0, 0, 0);
    mode.goalZ = 1000;
    mode.speed = 6;
    for (let t = 0; t < 20; t += 0.05) system.update(0.05);

    expect(system.y).toBeGreaterThan(10);
    expect(system.y).toBeLessThan(20);
    expect(system.climb).toBeGreaterThanOrEqual(0);
  });

  it('climbs before a hill, and stays above it', () => {
    const { world, mode, system } = flier();
    const hill = (z: number) => Math.max(0, Math.min(30, (z - 100) * 0.5));
    world.height = (_x, z) => hill(z);
    system.place(0, 15, 0, 0);
    mode.goalZ = 1000;
    mode.speed = 6;

    let heightAtFoot = 0;
    for (let t = 0; t < 60; t += 0.05) {
      system.update(0.05);
      if (system.z < 100) heightAtFoot = system.y;
      expect(system.y).toBeGreaterThanOrEqual(hill(system.z));
    }
    expect(heightAtFoot).toBeGreaterThan(16);
    expect(system.y).toBeGreaterThan(40);
    expect(system.y).toBeLessThan(50);
  });

  it('flies over water at its band above the surface', () => {
    const { world, mode, system } = flier();
    world.height = () => -10;
    world.depth = () => 10;
    system.place(0, 15, 0, 0);
    mode.goalZ = 1000;
    for (let t = 0; t < 20; t += 0.05) system.update(0.05);

    expect(system.stranded).toBe(false);
    expect(system.y).toBeGreaterThan(10);
    expect(system.y).toBeLessThan(20);
  });

  it('rolls its top into the turn, and levels out', () => {
    const { mode, system } = flier();
    system.place(0, 15, 0, 0);
    mode.goalX = 500;
    mode.goalZ = 0;
    for (let t = 0; t < 1; t += 0.05) system.update(0.05);
    expect(system.roll).toBeLessThan(-0.1);

    const transform = new Transform();
    system.applyTo(transform);
    transform.updateMatrix();
    const up = new Vector3(0, 1, 0).applyQuaternion(transform.quaternion);
    expect(up.x).toBeGreaterThan(0.1);

    for (let t = 0; t < 10; t += 0.05) system.update(0.05);
    expect(Math.abs(system.roll)).toBeLessThan(0.02);
  });
});

describe('MovementSystem loading and leaving its habitat', () => {
  it('does nothing until the ground under it is loaded', () => {
    const mode = new GoalMode('a');
    mode.goalZ = 10;
    const { world, system, run } = setup(anywhere, [mode]);
    system.place(0, 50, 0, 0);
    world.height = () => null;
    run(1);
    expect(system.z).toBe(0);
    expect(system.y).toBe(50);
    expect(system.activeMode).toBeNull();

    world.height = () => 0;
    run(1);
    expect(system.z).toBeGreaterThan(0);
  });

  it('keeps to where it can pass while outside its habitat', () => {
    const mode = new GoalMode('a');
    mode.goalZ = 10;
    const { system, run } = setup(
      { canBe: () => false, canPass: (_x, z) => z < 2 },
      [mode]
    );
    run(5);

    expect(system.z).toBeGreaterThan(1);
    expect(system.z).toBeLessThan(2);
  });
});

describe('MovementSystem climbing with pitch', () => {
  it('climbs no steeper than its nose can point', () => {
    const habitat: Habitat = {
      swims: true,
      canBe: () => true,
      heightRange: (_x, _z, out) => {
        out.min = 10;
        out.max = 10;
        return true;
      },
    };
    const mode = new GoalMode('a');
    mode.goalZ = 100;
    const world = new TestWorld();
    const system = new MovementSystem(
      { ...SETTINGS, climbSpeed: 2, pitch: 0.3 },
      habitat,
      world,
      [mode]
    );
    system.place(0, 0, 0, 0);
    for (let i = 0; i < 40; i++) system.update(0.05);

    expect(system.speed).toBeCloseTo(1);
    expect(system.verticalSpeed).toBeCloseTo(Math.tan(0.3), 2);
  });

  it('climbs past its climb speed while steep, as far as its nose points', () => {
    const habitat: Habitat = {
      swims: true,
      canBe: () => true,
      heightRange: (_x, _z, out) => {
        out.min = 20;
        out.max = 20;
        return true;
      },
    };
    const mode = new GoalMode('a');
    mode.goalZ = 100;
    const world = new TestWorld();
    const system = new MovementSystem(
      { ...SETTINGS, climbSpeed: 0.2, pitch: 0.4 },
      habitat,
      world,
      [mode]
    );
    system.place(0, 0, 0, 0);
    for (let i = 0; i < 40; i++) system.update(0.05);
    expect(system.verticalSpeed).toBeCloseTo(0.2, 2);
    system.steep = true;
    for (let i = 0; i < 20; i++) system.update(0.05);
    expect(system.verticalSpeed).toBeCloseTo(Math.tan(0.4), 2);
  });
});

describe('MovementSystem gliding', () => {
  it('coasts to a stop over its glide time, not its acceleration', () => {
    const mode = new GoalMode('a');
    mode.goalZ = 100;
    const world = new TestWorld();
    const system = new MovementSystem(
      { ...SETTINGS, glide: 1 },
      anywhere,
      world,
      [mode]
    );
    system.place(0, 0, 0, 0);
    for (let i = 0; i < 20; i++) system.update(0.05);
    expect(system.speed).toBeCloseTo(1);

    mode.wants = 0;
    for (let i = 0; i < 10; i++) system.update(0.05);
    expect(system.speed).toBeGreaterThan(0.5);
    expect(system.speed).toBeLessThan(0.7);

    for (let i = 0; i < 100; i++) system.update(0.05);
    expect(system.speed).toBe(0);
  });

  it('slows as it nears its goal, so it drifts in rather than stops', () => {
    const mode = new GoalMode('a');
    mode.goalZ = 3;
    const world = new TestWorld();
    const system = new MovementSystem(
      { ...SETTINGS, glide: 1 },
      anywhere,
      world,
      [mode]
    );
    system.place(0, 0, 0, 0);
    let fastest = 0;
    for (let i = 0; i < 200; i++) {
      system.update(0.05);
      fastest = Math.max(fastest, system.speed);
      if (3 - system.z < 0.5) break;
    }
    expect(system.speed).toBeLessThan(fastest);
    expect(system.speed).toBeLessThanOrEqual(0.55);
  });
});

describe('MovementSystem pitch when slow', () => {
  it('lies level as it rises or sinks without moving forward', () => {
    const habitat: Habitat = {
      swims: true,
      canBe: () => true,
      heightRange: (_x, _z, out) => {
        out.min = 10;
        out.max = 10;
        return true;
      },
    };
    const world = new TestWorld();
    const system = new MovementSystem(
      { ...SETTINGS, climbSpeed: 1, pitch: 0.4 },
      habitat,
      world,
      []
    );
    system.place(0, 0, 0, 0);
    for (let i = 0; i < 20; i++) system.update(0.05);

    expect(system.verticalSpeed).toBeGreaterThan(0);
    expect(system.pitch).toBeCloseTo(0, 4);
  });
});

describe('MovementSystem on the bed', () => {
  function walker(height: (x: number, z: number) => number) {
    const world = new TestWorld();
    world.height = height;
    world.depth = () => 2;
    const habitat = new BedHabitat({ type: 'bed' }, world);
    const mode = new GoalMode('a');
    const system = new MovementSystem(SETTINGS, habitat, world, [mode]);
    return { mode, system };
  }

  it('stands on the bed', () => {
    const { mode, system } = walker((x) => x * 0.1);
    system.place(0, 3, 0, 0);
    mode.goalX = 0;
    mode.goalZ = 5;
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.y).toBeCloseTo(system.x * 0.1, 2);
  });

  it('leans nose up a slope ahead', () => {
    const { system } = walker((_x, z) => z * 0.5);
    system.place(0, 0, 0, 0);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.pitch).toBeCloseTo(Math.atan(0.5), 2);
    expect(system.roll).toBeCloseTo(0, 5);
  });

  it('rolls its +X side up a slope across', () => {
    const { system } = walker((x) => x * 0.5);
    system.place(0, 0, 0, 0);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.roll).toBeCloseTo(Math.atan(0.5), 2);
    expect(system.pitch).toBeCloseTo(0, 5);
  });
});

describe('MovementSystem keeping space', () => {
  function pair(space: number | undefined) {
    const world = new TestWorld();
    const group = new CreatureGroup();
    const settings: MovementSettings = { ...SETTINGS, space };
    const systems = [0, 1].map(() => {
      const system = new MovementSystem(settings, anywhere, world, [
        new GoalMode('a'),
      ]);
      system.length = 4;
      group.join(system);
      return system;
    });
    return { systems };
  }

  it('steers round a group mate ahead of it', () => {
    const { systems } = pair(1);
    const [mover, still] = systems;
    (mover.modes[0] as GoalMode).goalZ = 20;
    (still.modes[0] as GoalMode).wants = 0;
    mover.place(0, 0, 0, 0);
    still.place(0.2, 0, 8, 0);
    let closest = Infinity;
    for (let t = 0; t < 25; t += 0.05) {
      mover.update(0.05);
      closest = Math.min(closest, Math.hypot(mover.x - 0.2, mover.z - 8));
    }
    expect(closest).toBeGreaterThan(2);
    expect(mover.z).toBeGreaterThan(15);
  });

  it('eases out of a group mate it overlaps', () => {
    const { systems } = pair(1);
    for (const system of systems) (system.modes[0] as GoalMode).wants = 0;
    systems[0].place(0, 0, 0, 0);
    systems[1].place(1, 0, 0, 0);
    for (let t = 0; t < 3; t += 0.05)
      for (const system of systems) system.update(0.05);
    expect(Math.abs(systems[1].x - systems[0].x)).toBeGreaterThan(3.5);
  });

  it('keeps no space without the setting', () => {
    const { systems } = pair(undefined);
    for (const system of systems) (system.modes[0] as GoalMode).wants = 0;
    systems[0].place(0, 0, 0, 0);
    systems[1].place(1, 0, 0, 0);
    for (let t = 0; t < 1; t += 0.05)
      for (const system of systems) system.update(0.05);
    expect(systems[1].x - systems[0].x).toBeCloseTo(1);
  });
});

describe('MovementSystem stamina', () => {
  function sprinter() {
    const mode = new GoalMode('a');
    mode.goalZ = 1000;
    mode.speed = 10;
    const system = new MovementSystem(
      {
        ...SETTINGS,
        runSpeed: 10,
        acceleration: 20,
        stamina: { easy: 4, sprint: 5, recover: 10 },
      },
      anywhere,
      new TestWorld(),
      [mode]
    );
    system.place(0, 0, 0, 0);
    const run = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.05) system.update(0.05);
    };
    return { mode, system, run };
  }

  it('sprints at its run speed while fresh', () => {
    const { system, run } = sprinter();
    run(1);
    expect(system.speed).toBeCloseTo(10);
  });

  it('tires to its easy speed', () => {
    const { system, run } = sprinter();
    run(10);
    expect(system.stamina).toBeLessThan(0.1);
    expect(system.speed).toBeLessThan(5);
  });

  it('recovers below its easy speed', () => {
    const { mode, system, run } = sprinter();
    run(10);
    mode.speed = 2;
    run(10);
    expect(system.stamina).toBe(1);
    mode.speed = 10;
    run(1);
    expect(system.speed).toBeCloseTo(10);
  });

  it('reaches only its pace of its top speed while hurt', () => {
    const { system, run } = sprinter();
    system.pace = 0.5;
    run(1);
    expect(system.speed).toBeCloseTo(5);
  });

  it('reaches only its pace of its run speed while hurt, without stamina', () => {
    const mode = new GoalMode('a');
    mode.goalZ = 1000;
    mode.speed = 10;
    const system = new MovementSystem(
      { ...SETTINGS, runSpeed: 8, acceleration: 20 },
      anywhere,
      new TestWorld(),
      [mode]
    );
    system.place(0, 0, 0, 0);
    system.pace = 0.5;
    for (let t = 0; t < 1; t += 0.05) system.update(0.05);
    expect(system.speed).toBeCloseTo(4);
  });

  it('slides with a knock, slows, rolls from it and rights itself', () => {
    const world = new TestWorld();
    const system = new MovementSystem(
      { walkSpeed: 2, runSpeed: 4, turnRate: 1, acceleration: 2, modes: {} },
      { swims: false, canBe: () => true },
      world,
      []
    );
    system.place(0, 0, 0, 0);
    system.speed = 4;
    system.knock(1, 0, 4);
    expect(system.speed).toBeCloseTo(4 * BUMP_KEEP);
    expect(Math.abs(system.roll)).toBeGreaterThan(0.3);
    for (let t = 0; t < 3; t += 0.05) system.update(0.05);
    expect(system.x).toBeGreaterThan(1);
    expect(system.knockX).toBe(0);
    expect(Math.abs(system.roll)).toBeLessThan(0.01);
  });
});
