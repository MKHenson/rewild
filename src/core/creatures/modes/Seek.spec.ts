import { Vector3 } from 'rewild-common';
import { MovementSettings, SeekSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { MovementSystem, PLAYER_ID } from '../MovementSystem';
import { TestAnimator, TestWorld } from '../testWorld';
import { Threat, ThreatField } from '../Threats';
import { Seek } from './Seek';
import { Wander } from './Wander';

const EVADE: SeekSettings = { radius: 5, release: 8, locomotion: 'flee' };
const SETTINGS: MovementSettings = {
  walkSpeed: 1,
  runSpeed: 3,
  turnRate: 6,
  acceleration: 6,
  modes: { evade: EVADE },
};

function setup(flee = true) {
  const world = new TestWorld();
  const animator = new TestAnimator();
  const seek = new Seek(flee ? 'evade' : 'seek', EVADE, flee);
  const wander = new Wander({
    radius: 2,
    wait: [100, 100],
    actions: [{ meaning: 'eat', weight: 1 }],
  });
  const system = new MovementSystem(
    SETTINGS,
    { canBe: () => true },
    world,
    [seek, wander],
    animator,
    () => 0.5
  );
  system.place(0, 0, 0, 0);
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.05) system.update(0.05);
  };
  return { world, animator, seek, system, run };
}

describe('Seek as evade', () => {
  it('takes control inside its radius and holds it until the release radius', () => {
    const { world, system } = setup();
    world.player = new Vector3(0, 0, 6);
    system.update(0.05);
    expect(system.activeMode).toBe('wander');

    world.player.set(0, 0, 4);
    system.update(0.05);
    expect(system.activeMode).toBe('evade');

    world.player.set(system.x, 0, system.z + 7);
    system.update(0.05);
    expect(system.activeMode).toBe('evade');

    world.player.set(system.x, 0, system.z + 9);
    system.update(0.05);
    expect(system.activeMode).toBe('wander');
  });

  it('takes over from an eating wander, switches to the flee set, then back to normal', () => {
    const { world, animator, system, run } = setup();
    run(6);
    expect(animator.calls).toContain('play eat');

    world.player = new Vector3(system.x, 0, system.z + 2);
    system.update(0.05);
    expect(animator.calls.slice(-2)).toEqual(['stop eat', 'set flee']);

    world.player.set(100, 0, 100);
    system.update(0.05);
    expect(animator.locomotion).toBe('normal');
  });

  it('runs away from the player', () => {
    const { world, system, run } = setup();
    world.player = new Vector3(0, 0, 3);
    run(2);

    expect(system.z).toBeLessThan(-1);
    expect(system.speed).toBeGreaterThan(1);
  });

  it('saves the player as an id', () => {
    const { world, seek, system } = setup();
    world.player = new Vector3(0, 0, 3);
    system.update(0.05);

    expect(seek.serialize()).toEqual({ target: PLAYER_ID, engaged: true });
    const copy = new Seek('evade', EVADE, true);
    copy.restore(seek.serialize());
    expect(copy.engaged).toBe(true);
  });
});

describe('Seek as chase', () => {
  it('runs toward the player', () => {
    const { world, system, run } = setup(false);
    world.player = new Vector3(0, 0, 4);
    run(1);

    expect(system.z).toBeGreaterThan(1);
  });
});

describe('Seek as evade in water', () => {
  function swimmer() {
    const world = new TestWorld();
    world.height = () => -30;
    world.depth = () => 30;
    const habitat = new WaterHabitat(
      { type: 'water', bedMargin: 0.5, surfaceMargin: 0.5 },
      world
    );
    const seek = new Seek('evade', EVADE, true);
    const system = new MovementSystem(SETTINGS, habitat, world, [seek]);
    return { world, system };
  }

  it('ignores a player far above it', () => {
    const { world, system } = swimmer();
    system.place(0, -20, 0, 0);
    world.player = new Vector3(0, 0, 1);
    system.update(0.05);
    expect(system.activeMode).toBeNull();
  });

  it('flees a player near it', () => {
    const { world, system } = swimmer();
    system.place(0, -20, 0, 0);
    world.player = new Vector3(0, -18, 1);
    system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });
});

describe('Seek as evade for a swimmer', () => {
  it('heads for the depth furthest from the player', () => {
    const world = new TestWorld();
    const seek = new Seek('evade', EVADE, true);
    const system = new MovementSystem(
      SETTINGS,
      { swims: true, canBe: () => true },
      world,
      [seek]
    );
    system.place(0, 5, 0, 0);

    world.player = new Vector3(0, 8, 1);
    system.update(0.05);
    expect(system.goalLevel).toBe(0);

    world.player = new Vector3(0, 2, 1);
    system.update(0.05);
    expect(system.goalLevel).toBe(1);
  });

  it('heads for the surface by its chance, whatever is above it', () => {
    const world = new TestWorld();
    const system = new MovementSystem(
      SETTINGS,
      { swims: true, canBe: () => true },
      world,
      [new Seek('evade', { ...EVADE, surface: 0.6 }, true)],
      null,
      () => 0.5
    );
    system.place(0, 5, 0, 0);
    world.player = new Vector3(0, 8, 1);
    system.update(0.05);
    expect(system.goalLevel).toBe(1);
  });
});

describe('Seek as evade from predators', () => {
  function threat(x: number, fright: number): Threat {
    return {
      fright,
      position: (out) => {
        out.set(x, 0, 0);
        return true;
      },
    };
  }

  function hunted(settings = EVADE) {
    const world = new TestWorld();
    world.threats = new ThreatField();
    const seek = new Seek('evade', settings, true);
    const system = new MovementSystem(SETTINGS, { canBe: () => true }, world, [
      seek,
    ]);
    system.place(0, 0, 0, 0);
    return { world, system };
  }

  it('flees a predator from further off by its fright', () => {
    const { world, system } = hunted();
    world.threats!.add(threat(8, 1));
    system.update(0.05);
    expect(system.activeMode).toBeNull();
    world.threats!.add(threat(-8, 2));
    system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });

  it('does not flee a predator that does not hunt its kind', () => {
    const { world, system } = hunted();
    world.threats!.add({
      ...threat(3, 1),
      frightens: (kind) => kind === 'sardine',
    });
    system.kind = 'tuna';
    system.update(0.05);
    expect(system.activeMode).toBeNull();
    system.kind = 'sardine';
    system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });

  it('ignores the player when it flees only predators', () => {
    const { world, system } = hunted({ ...EVADE, player: false });
    world.threats!.add({ ...threat(2, 1), player: true });
    system.update(0.05);
    expect(system.activeMode).toBeNull();
    world.threats!.add(threat(-4, 1));
    system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });

  it('flees at its own speed when it has one', () => {
    const { world, system } = hunted({ ...EVADE, speed: 1.5 });
    world.threats!.add(threat(-2, 1));
    for (let t = 0; t < 2; t += 0.05) system.update(0.05);
    expect(system.activeMode).toBe('evade');
    expect(system.speed).toBeCloseTo(1.5, 1);
  });

  it('flees at its run speed with a long glide', () => {
    const world = new TestWorld();
    world.threats = new ThreatField();
    const system = new MovementSystem(
      { ...SETTINGS, runSpeed: 10, acceleration: 20, glide: 3 },
      { canBe: () => true },
      world,
      [new Seek('evade', EVADE, true)]
    );
    system.place(0, 0, 0, Math.PI / 2);
    world.threats.add(threat(-2, 1));
    for (let t = 0; t < 0.6; t += 0.05) system.update(0.05);
    expect(system.activeMode).toBe('evade');
    expect(system.speed).toBeCloseTo(10);
  });

  it('does not flee itself', () => {
    const { world, system } = hunted();
    const self = threat(0, 2);
    world.threats!.add(self);
    system.threat = self;
    system.update(0.05);
    expect(system.activeMode).toBeNull();
  });
});

describe('Seek as evade with startle', () => {
  function startled() {
    const world = new TestWorld();
    const seek = new Seek(
      'evade',
      { radius: 5, release: 8, startle: 0.5 },
      true
    );
    const system = new MovementSystem(SETTINGS, { canBe: () => true }, world, [
      seek,
    ]);
    system.place(0, 0, 0, 0);
    return { world, seek, system };
  }

  it('does not notice a still player, however near', () => {
    const { world, system } = startled();
    world.player = new Vector3(0, 0, 1);
    for (let i = 0; i < 40; i++) system.update(0.05);

    expect(system.activeMode).toBeNull();
  });

  it('flees once the player moves near it, and keeps fleeing if they stop', () => {
    const { world, system } = startled();
    world.player = new Vector3(0, 0, 3);
    for (let i = 0; i < 10; i++) {
      world.player.x += 0.1;
      system.update(0.05);
    }
    expect(system.activeMode).toBe('evade');

    for (let i = 0; i < 10; i++) system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });

  it('ignores a player moving outside its radius', () => {
    const { world, system } = startled();
    world.player = new Vector3(0, 0, 6);
    for (let i = 0; i < 10; i++) {
      world.player.x += 0.1;
      system.update(0.05);
    }

    expect(system.activeMode).toBeNull();
  });
});
