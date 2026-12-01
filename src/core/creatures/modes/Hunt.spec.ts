import {
  AttackSettings,
  CREATURE_PRESETS,
  HuntSettings,
  MovementSettings,
} from '../CreaturePresets';
import { Habitat } from '../Habitat';
import { WORLD_DAMAGE } from '../Health';
import { MovementSystem } from '../MovementSystem';
import { TestAnimator, TestPrey, TestSounds, TestWorld } from '../testWorld';
import { ThreatField } from '../Threats';
import { Hunt } from './Hunt';
import { Seek } from './Seek';
import { getSchoolFishPreset } from '../SchoolFishPresets';
import { CreatureGroup } from '../CreatureGroup';
import { Shoal } from './Shoal';
import { Wander } from './Wander';

const HUNT: HuntSettings = {
  prey: { fish: 1 },
  radius: 20,
  release: 30,
  standoff: 6,
  speed: 3,
  runTime: 4,
  runs: 2,
  rest: [1, 1],
  meals: { fish: 0.25 },
  digest: 10000,
  eagerness: 10,
};
const BITE: AttackSettings = {
  meaning: 'bite',
  reach: 1,
  damage: 10,
  hitAt: 0.25,
  cooldown: 1,
};
const SETTINGS: MovementSettings = {
  walkSpeed: 1.5,
  runSpeed: 5,
  turnRate: 4,
  acceleration: 6,
  modes: {},
};

function setup(
  habitat: Habitat = { swims: true, canBe: () => true },
  hunt: HuntSettings = HUNT
) {
  const world = new TestWorld();
  const animator = new TestAnimator();
  const mode = new Hunt(hunt, BITE, WORLD_DAMAGE);
  const system = new MovementSystem(
    SETTINGS,
    habitat,
    world,
    [mode],
    animator,
    () => 0.5
  );
  system.place(0, 0, 0, 0);
  mode.fullness = 0;
  const run = (seconds: number, until?: () => boolean) => {
    for (let t = 0; t < seconds; t += 0.05) {
      system.update(0.05);
      if (until?.()) return;
    }
  };
  return { world, animator, mode, system, run };
}

/**
 * Kills a preset's hunt makes in 60 s on lone prey `start` metres off that
 * flees straight away at `fleeSpeed` whenever the hunter is within `fleeFrom`.
 */
function chase(
  hunter: string,
  fleeSpeed: number,
  fleeFrom: number,
  start = 20
): number {
  const preset = CREATURE_PRESETS[hunter];
  const world = new TestWorld();
  const mode = new Hunt(
    preset.movement.modes.hunt!,
    preset.attack!,
    WORLD_DAMAGE
  );
  const system = new MovementSystem(
    preset.movement,
    { swims: true, canBe: () => true },
    world,
    [mode],
    new TestAnimator(),
    () => 0.5
  );
  system.place(0, 0, 0, 0);
  mode.fullness = 0;
  mode.hurry();
  const kind = Object.keys(preset.movement.modes.hunt!.prey)[0];
  const fish = new TestPrey(kind, [[start, 0, 0]], 1);
  world.prey.add(fish);
  const at = fish.members[0];
  for (let t = 0; t < 60 && mode.kills === 0; t += 0.05) {
    system.update(0.05);
    const dx = at.x - system.x;
    const dz = at.z - system.z;
    const gap = Math.hypot(dx, dz);
    if (gap < fleeFrom && gap > 0)
      at.set(
        at.x + (dx / gap) * fleeSpeed * 0.05,
        0,
        at.z + (dz / gap) * fleeSpeed * 0.05
      );
  }
  return mode.kills;
}

describe('Hunt', () => {
  it('does not hunt when full, nor by the odds when barely hungry', () => {
    const { world, mode, system, run } = setup();
    world.prey.add(new TestPrey('fish', [[10, 0, 0]]));
    mode.fullness = 1;
    run(5);
    expect(system.activeMode).toBeNull();
    // At hunger 0.1 the chance a look is 1 − e^(−10 × 0.1 × 0.5) ≈ 0.39,
    // under the stub's draw of 0.5.
    mode.fullness = 0.9;
    run(5);
    expect(system.activeMode).toBeNull();
    mode.fullness = 0.5;
    run(1);
    expect(system.activeMode).toBe('hunt');
  });

  it('hunts whatever its hunger once hurried', () => {
    const { world, mode, system, run } = setup();
    world.prey.add(new TestPrey('fish', [[10, 0, 0]]));
    mode.fullness = 1;
    run(2);
    mode.hurry();
    run(0.6);
    expect(system.activeMode).toBe('hunt');
  });

  it('looks further as it empties', () => {
    const settings = { ...HUNT, starvingRadius: 60, release: 80 };
    const full = setup(undefined, settings);
    full.world.prey.add(new TestPrey('fish', [[40, 0, 0]]));
    full.mode.fullness = 0.6;
    full.run(3);
    expect(full.mode.prey).toBeNull();

    const empty = setup(undefined, settings);
    empty.world.prey.add(new TestPrey('fish', [[40, 0, 0]]));
    empty.run(3);
    expect(empty.mode.prey).not.toBeNull();
  });

  it('bites with a sound where the blow lands', () => {
    const { world, mode, system, run } = setup();
    const sounds = new TestSounds();
    system.sounds = sounds;
    const fish = new TestPrey('fish', [[10, 0, 0]], 1);
    world.prey.add(fish);
    run(15, () => mode.kills > 0);

    const bites = sounds.named('bite');
    expect(mode.kills).toBe(1);
    expect(bites.length).toBe(1);
    const [x, , z] = bites[0];
    expect(Math.hypot(x - system.x, z - system.z)).toBeLessThan(
      BITE.reach + 0.5
    );
  });

  it('digests over time and fills by the meal a kill makes', () => {
    const { world, mode, run } = setup(undefined, { ...HUNT, digest: 100 });
    mode.fullness = 0.5;
    run(10);
    expect(mode.fullness).toBeCloseTo(0.4, 2);

    mode.fullness = 0;
    world.prey.add(new TestPrey('fish', [[10, 0, 0]]));
    run(15, () => mode.kills > 0);
    expect(mode.kills).toBe(1);
    expect(mode.fullness).toBeGreaterThan(0.2);
    expect(mode.fullness).toBeLessThanOrEqual(0.25);
  });

  it('breaks off to flee when it is hunted itself', () => {
    const world = new TestWorld();
    world.threats = new ThreatField();
    const hunt = new Hunt(HUNT, BITE, WORLD_DAMAGE);
    const evade = new Seek('evade', { radius: 5, release: 8 }, true);
    const system = new MovementSystem(
      SETTINGS,
      { swims: true, canBe: () => true },
      world,
      [hunt, evade],
      new TestAnimator(),
      () => 0.5
    );
    system.place(0, 0, 0, 0);
    hunt.fullness = 0;
    world.prey.add(new TestPrey('fish', [[10, 0, 0]]));
    for (let i = 0; i < 30; i++) system.update(0.05);
    expect(system.activeMode).toBe('hunt');

    world.threats.add({
      fright: 1,
      position: (out) => {
        out.set(system.x - 3, system.y, system.z);
        return true;
      },
    });
    system.update(0.05);
    expect(system.activeMode).toBe('evade');
  });

  it('lets a great white catch a tuna fleeing at full speed', () => {
    const shark = CREATURE_PRESETS['great-white-shark'];
    const tuna = CREATURE_PRESETS['tuna'];
    const fleeFrom = tuna.movement.modes.evade!.release * (shark.fright ?? 1);
    expect(chase('great-white-shark', tuna.movement.runSpeed, fleeFrom)).toBe(
      1
    );
  });

  it('lets a trout catch a minnow fleeing at full speed', () => {
    const trout = CREATURE_PRESETS['trout'];
    const { steering } = getSchoolFishPreset('minnow');
    const fleeFrom = steering.threatRadius * (trout.fright ?? 1);
    expect(chase('trout', steering.fleeSpeed, fleeFrom, 8)).toBe(1);
  });

  it('lets a tuna catch a sardine fleeing at full speed', () => {
    const tuna = CREATURE_PRESETS['tuna'];
    const { steering } = getSchoolFishPreset('sardine');
    const fleeFrom = steering.threatRadius * (tuna.fright ?? 1);
    expect(chase('tuna', steering.fleeSpeed, fleeFrom)).toBe(1);
  });

  it('keeps its fullness when saved', () => {
    const { mode } = setup();
    mode.fullness = 0.7;
    const copy = setup().mode;
    copy.restore(mode.serialize());
    expect(copy.fullness).toBe(0.7);
  });

  it('rests first, then picks the prey it wants', () => {
    const { world, mode, system, run } = setup();
    world.prey.add(new TestPrey('fish', [[10, 0, 0]]));
    run(0.5);
    expect(system.activeMode).toBeNull();
    run(1);
    expect(system.activeMode).toBe('hunt');
    expect(mode.phase).toBe('place');
  });

  it('ignores prey it has no appetite for, too far, or outside its habitat', () => {
    const { world, mode, run } = setup({
      swims: true,
      canBe: (x) => x > -5,
    });
    world.prey.add(new TestPrey('rock', [[3, 0, 0]]));
    world.prey.add(new TestPrey('fish', [[25, 0, 0]]));
    world.prey.add(new TestPrey('fish', [[-8, 0, 0]]));
    run(3);
    expect(mode.phase).toBe('rest');
    const near = new TestPrey('fish', [[12, 0, 0]]);
    world.prey.add(near);
    run(1);
    expect(mode.prey).toBe(near);
  });

  it('swims fast to a spot at its standoff, then sweeps round to face its prey', () => {
    const { world, mode, system, run } = setup();
    world.prey.add(
      new TestPrey('fish', [
        [10, 0, 10],
        [10, 0, 12],
      ])
    );
    run(1.1);
    expect(mode.phase).toBe('place');
    run(2, () => system.speed > HUNT.speed * 0.95);
    let slowest = Infinity;
    run(10, () => {
      slowest = Math.min(slowest, system.speed);
      return mode.phase !== 'place';
    });
    expect(slowest).toBeGreaterThan(HUNT.speed * 0.8);
    expect(mode.phase).toBe('turn');
    const distance = Math.hypot(system.x - 10, system.z - 11);
    expect(distance).toBeGreaterThan(HUNT.standoff - 2.5);
    expect(distance).toBeLessThan(HUNT.standoff + 2.5);

    run(10, () => mode.phase !== 'turn');
    expect(mode.phase).toBe('run');
    const bearing = Math.atan2(10 - system.x, 11 - system.z) - system.heading;
    expect(
      Math.abs(Math.atan2(Math.sin(bearing), Math.cos(bearing)))
    ).toBeLessThan(0.25);
  });

  it('runs at a member, bites it, and ends the hunt on a kill', () => {
    const { world, animator, mode, system, run } = setup();
    const school = new TestPrey('fish', [
      [10, 0, 0],
      [10, 0, 1],
    ]);
    world.prey.add(school);
    run(10, () => mode.kills > 0);
    expect(animator.calls).toContain('play bite');
    expect(school.count).toBe(1);
    expect(mode.kills).toBe(1);
    expect(mode.phase).toBe('rest');
    system.update(0.05);
    expect(system.activeMode).toBeNull();
  });

  it('lunges at full speed and bites as the gap closes to its reach', () => {
    const { world, mode, system, animator } = setup(undefined, {
      ...HUNT,
      standoff: 12,
    });
    const tuna = new TestPrey('fish', [[15, 0, 0]], 100);
    world.prey.add(tuna);
    let speed = 0;
    let gap = Infinity;
    for (let t = 0; t < 12; t += 0.05) {
      system.update(0.05);
      if (animator.calls.includes('play bite')) {
        speed = system.speed;
        gap = tuna.distance(0, system.x, system.y, system.z);
        break;
      }
    }
    expect(mode.phase).toBe('run');
    expect(speed).toBeGreaterThan(SETTINGS.runSpeed * 0.9);
    expect(gap).toBeGreaterThan(BITE.reach);
    expect(gap).toBeLessThan(BITE.reach + speed * BITE.hitAt + 0.5);
  });

  it('picks a new spot after a bite that does not kill, and runs again', () => {
    const { world, mode, run } = setup();
    const tuna = new TestPrey('fish', [[10, 0, 0]], 100);
    world.prey.add(tuna);
    run(15, () => tuna.blows.length > 0);
    expect(tuna.blows).toEqual([10]);
    expect(mode.phase).toBe('place');
    run(20, () => mode.phase === 'run');
    expect(mode.phase).toBe('run');
    expect(mode.runsLeft).toBe(0);
  });

  it('ends a run that passes its target, rather than circling it', () => {
    const { world, mode, system, run } = setup();
    const fish = new TestPrey('fish', [[10, 0, 0]], 100);
    world.prey.add(fish);
    run(15, () => mode.phase === 'run');
    fish.members[0].set(system.x - 4, 0, system.z);
    run(1, () => mode.phase !== 'run');
    expect(mode.phase).toBe('place');
  });

  it('gives up after its last run', () => {
    const { world, mode, run } = setup(undefined, { ...HUNT, runs: 1 });
    const tuna = new TestPrey('fish', [[10, 0, 0]], 100);
    world.prey.add(tuna);
    run(15, () => tuna.blows.length > 0);
    expect(mode.phase).toBe('rest');
    expect(mode.prey).toBeNull();
  });

  it('lets prey go once it is gone or past the release', () => {
    const { world, mode, system, run } = setup();
    const fish = new TestPrey('fish', [[10, 0, 0]]);
    world.prey.add(fish);
    run(1.1);
    expect(system.activeMode).toBe('hunt');
    fish.members[0].set(100, 0, 0);
    system.update(0.05);
    expect(mode.phase).toBe('rest');
    expect(system.activeMode).toBeNull();
  });
});

describe('Hunt in a pack', () => {
  const PACK: HuntSettings = { ...HUNT, pack: 15, standoff: 8 };

  /** Hunters of one group at `at`, each with its fullness. */
  function pack(at: [number, number, number][], fullness: number[]) {
    const world = new TestWorld();
    const group = new CreatureGroup();
    const members = at.map(([x, y, z], i) => {
      const mode = new Hunt(PACK, BITE, WORLD_DAMAGE);
      const system = new MovementSystem(
        SETTINGS,
        { swims: true, canBe: () => true },
        world,
        [mode],
        new TestAnimator(),
        () => 0.5
      );
      system.place(x, y, z, 0);
      group.join(system);
      mode.fullness = fullness[i];
      return { mode, system };
    });
    const step = () => {
      for (const { system } of members) system.update(0.05);
    };
    return { world, group, members, step };
  }

  it('calls the hungry members near it; full or far ones stay out', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
        [0, 0, 3],
        [0, 0, -40],
      ],
      [0, 0.2, 0.9, 0.2]
    );
    world.prey.add(new TestPrey('fish', [[15, 0, 0]], 100));
    const [leader, hungry, full, far] = members;
    leader.mode.hurry();
    step();
    expect(leader.mode.pack).not.toBeNull();
    expect(hungry.mode.pack).toBe(leader.mode.pack);
    expect(hungry.mode.prey).toBe(leader.mode.prey);
    expect(full.mode.pack).toBeNull();
    expect(far.mode.pack).toBeNull();
    step();
    expect(hungry.system.activeMode).toBe('hunt');
    expect(full.system.activeMode).toBeNull();
  });

  it('spreads its members round the prey', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [2, 0, 0],
        [-2, 0, 0],
      ],
      [0, 0, 0]
    );
    world.prey.add(new TestPrey('fish', [[0, 0, 15]], 100));
    members[0].mode.hurry();
    for (let i = 0; i < 400; i++) {
      step();
      if (members.every(({ mode }) => mode.phase !== 'place')) break;
    }
    const sides = members.map(({ system }) =>
      Math.atan2(system.x, system.z - 15)
    );
    for (let a = 0; a < sides.length; a++)
      for (let b = a + 1; b < sides.length; b++) {
        const apart = Math.abs(
          Math.atan2(
            Math.sin(sides[a] - sides[b]),
            Math.cos(sides[a] - sides[b])
          )
        );
        expect(apart).toBeGreaterThan(0.9);
      }
  });

  it('lets a stray from its pack hunt alone', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
        [60, 0, 0],
      ],
      [0, 0.2, 0]
    );
    world.prey.add(new TestPrey('fish', [[0, 0, 12]], 100));
    world.prey.add(new TestPrey('fish', [[60, 0, 12]], 100));
    const [leader, , stray] = members;
    leader.mode.hurry();
    step();
    stray.mode.hurry();
    step();
    expect(stray.mode.prey).not.toBeNull();
    expect(stray.mode.pack).not.toBe(leader.mode.pack);
    expect(stray.mode.prey).not.toBe(leader.mode.prey);
  });

  it('breaks off travelling with its group to hunt', () => {
    const tuna = CREATURE_PRESETS['tuna'];
    const world = new TestWorld();
    const group = new CreatureGroup();
    group.speed = 1;
    group.homeX = 0;
    group.homeZ = -50;
    const hunts = [0, 1].map((i) => {
      const hunt = new Hunt(PACK, BITE, WORLD_DAMAGE);
      const system = new MovementSystem(
        tuna.movement,
        { swims: true, canBe: () => true },
        world,
        [
          hunt,
          new Shoal(tuna.movement.modes.shoal!),
          new Wander(tuna.movement.modes.wander!),
        ],
        new TestAnimator(),
        () => 0.5
      );
      system.place(i * 2, 0, 0, Math.PI);
      group.join(system);
      hunt.fullness = 1;
      return { hunt, system };
    });
    for (let i = 0; i < 20; i++)
      for (const { system } of hunts) system.update(0.05);
    expect(hunts[0].system.activeMode).toBe('shoal');

    world.prey.add(new TestPrey('fish', [[0, 0, 10]], 100));
    hunts[0].hunt.fullness = 0;
    hunts[0].hunt.hurry();
    for (let i = 0; i < 2; i++)
      for (const { system } of hunts) system.update(0.05);
    expect(hunts[0].system.activeMode).toBe('hunt');
  });

  it('leaves the pack as its hunt ends', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0, 0]
    );
    const fish = new TestPrey('fish', [[15, 0, 0]], 100);
    world.prey.add(fish);
    members[0].mode.hurry();
    step();
    fish.members[0].set(500, 0, 0);
    step();
    for (const { mode } of members) {
      expect(mode.phase).toBe('rest');
      expect(mode.pack).toBeNull();
    }
  });
});
