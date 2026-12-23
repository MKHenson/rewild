import { Vector3 } from 'rewild-common';
import {
  AttackSettings,
  CREATURE_PRESETS,
  HuntSettings,
  MovementSettings,
} from '../CreaturePresets';
import { Habitat, HeightRange } from '../Habitat';
import { WORLD_DAMAGE } from '../Health';
import { MovementSystem } from '../MovementSystem';
import {
  TestAnimator,
  TestHeldPrey,
  TestPrey,
  TestSounds,
  TestWorld,
} from '../testWorld';
import { ThreatField } from '../Threats';
import {
  GROUP_FULL,
  GROUP_HUNGRY,
  Hunt,
  PACK_ANSWER,
  RUN_READY,
  SNATCH_RADIUS,
  groupFullness,
  packPrey,
} from './Hunt';
import { Seek } from './Seek';
import { getSchoolFishPreset } from '../SchoolFishPresets';
import { CreatureGroup } from '../CreatureGroup';
import { Roam } from './Roam';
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
  hunt: HuntSettings = HUNT,
  attack: AttackSettings = BITE
) {
  const world = new TestWorld();
  const animator = new TestAnimator();
  const mode = new Hunt(hunt, attack, WORLD_DAMAGE);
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
  start = 20,
  kind?: string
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
  const fish = new TestPrey(
    kind ?? Object.keys(preset.movement.modes.hunt!.prey)[0],
    [[start, 0, 0]],
    1
  );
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

  it('does not hunt prey above the water', () => {
    const { world, mode, run } = setup({
      swims: true,
      canBe: () => true,
      surface: () => 0,
    });
    world.prey.add(new TestPrey('fish', [[10, 3, 0]], 1));
    run(2);
    expect(mode.prey).toBeNull();
  });

  it('hunts prey only as deep as it dives, and climbs steeply while it hunts', () => {
    const band = {
      swims: true,
      canBe: () => true,
      surface: () => 0,
      heightRange: (_x: number, _z: number, out: HeightRange, dive = 0) => {
        out.min = -10 - dive;
        out.max = -1;
        return true;
      },
    };
    const shallow = setup(band, { ...HUNT, dive: 0 });
    shallow.world.prey.add(new TestPrey('fish', [[5, -15, 0]], 1));
    shallow.run(2);
    expect(shallow.mode.prey).toBeNull();

    const diver = setup(band, { ...HUNT, dive: 20 });
    diver.world.prey.add(new TestPrey('fish', [[5, -15, 0]], 1));
    diver.run(2);
    expect(diver.mode.prey).not.toBeNull();
    expect(diver.system.dive).toBe(20);
    expect(diver.system.steep).toBe(true);
    diver.mode.prey!.damage(0, 1, WORLD_DAMAGE);
    diver.run(1);
    expect(diver.system.dive).toBe(0);
    expect(diver.system.steep).toBe(false);
  });

  it('chases a swimmer out of its habitat into any water it can pass', () => {
    const habitat = (canPass: boolean): Habitat => ({
      swims: true,
      canBe: (x) => x < 8,
      canPass: canPass ? () => true : undefined,
    });
    const kept = setup(habitat(false));
    kept.world.prey.add(new TestPrey('fish', [[14, 0, 0]], 1));
    kept.run(20);
    expect(kept.mode.kills).toBe(0);
    expect(kept.system.x).toBeLessThan(8);

    const wide = setup(habitat(true));
    wide.world.prey.add(new TestPrey('fish', [[14, 0, 0]], 1));
    wide.run(20, () => wide.mode.kills > 0);
    expect(wide.mode.kills).toBe(1);
  });

  it('keeps to its habitat again once the hunt ends', () => {
    const { world, mode, system, run } = setup({
      swims: true,
      canBe: (x) => x < 8,
      canPass: () => true,
    });
    world.prey.add(new TestPrey('fish', [[14, 0, 0]], 1));
    run(20, () => mode.kills > 0);
    expect(system.wide).toBe(true);
    run(1);
    expect(system.activeMode).not.toBe('hunt');
    expect(system.wide).toBe(false);
  });

  it('follows its prey down to the bed when its dive is left out', () => {
    const band = {
      swims: true,
      canBe: () => true,
      surface: () => 0,
      heightRange: (_x: number, _z: number, out: HeightRange, dive = 0) => {
        out.min = Math.max(-40, -10 - dive);
        out.max = -1;
        return true;
      },
    };
    const hunter = setup(band, { ...HUNT, dive: undefined });
    hunter.world.prey.add(new TestPrey('fish', [[3, -18, 0]], 1));
    hunter.run(2);
    expect(hunter.mode.prey).not.toBeNull();
    expect(hunter.system.dive).toBe(Infinity);
  });

  it('rises over its band to prey just under the surface while it hunts', () => {
    const { world, mode, system, run } = setup({
      swims: true,
      canBe: () => true,
      surface: () => 0,
      heightRange: (_x, _z, out: HeightRange, _dive, rise = 0) => {
        out.min = -10;
        out.max = rise > 0 ? -0.3 : -2;
        return true;
      },
    });
    system.place(0, -5, 0, 0);
    world.prey.add(new TestPrey('fish', [[6, -0.4, 0]], 1));
    let top = -Infinity;
    run(30, () => {
      top = Math.max(top, system.y);
      return mode.kills > 0;
    });
    expect(mode.kills).toBe(1);
    expect(top).toBeGreaterThan(-2);
    run(1);
    expect(system.rise).toBe(0);
  });

  it('keeps under its easy speed between runs, and gets its breath back before it charges', () => {
    const world = new TestWorld();
    const mode = new Hunt({ ...HUNT, speed: 4 }, BITE, WORLD_DAMAGE);
    const system = new MovementSystem(
      { ...SETTINGS, stamina: { easy: 2, sprint: 1, recover: 4 } },
      { swims: true, canBe: () => true },
      world,
      [mode],
      new TestAnimator(),
      () => 0.5
    );
    system.place(0, 0, 0, 0);
    mode.fullness = 0;
    world.prey.add(new TestPrey('fish', [[20, 0, 0]], 10000));
    system.stamina = 0;
    let fastest = 0;
    let charged = Infinity;
    for (let t = 0; t < 20 && charged === Infinity; t += 0.05) {
      system.update(0.05);
      if (mode.phase === 'place' || mode.phase === 'turn')
        fastest = Math.max(fastest, system.speed);
      if (mode.phase === 'run') charged = system.stamina;
    }
    expect(fastest).toBeLessThanOrEqual(2);
    expect(charged).toBeGreaterThanOrEqual(RUN_READY);
  });

  it('holds its prey ahead while it gets its breath back, not circling', () => {
    const world = new TestWorld();
    const mode = new Hunt({ ...HUNT, speed: 4 }, BITE, WORLD_DAMAGE);
    const system = new MovementSystem(
      { ...SETTINGS, stamina: { easy: 2, sprint: 1, recover: 15 } },
      { swims: true, canBe: () => true },
      world,
      [mode],
      new TestAnimator(),
      () => 0.5
    );
    system.place(0, 0, 0, 0);
    mode.fullness = 0;
    world.prey.add(new TestPrey('fish', [[15, 0, 0]], 10000));
    system.stamina = 0;
    let faced = false;
    let widest = 0;
    for (let t = 0; t < 20 && mode.phase !== 'run'; t += 0.05) {
      system.update(0.05);
      if (mode.phase !== 'turn') continue;
      const bearing = Math.atan2(15 - system.x, -system.z) - system.heading;
      const off = Math.abs(Math.atan2(Math.sin(bearing), Math.cos(bearing)));
      if (off < 0.2) faced = true;
      if (faced) widest = Math.max(widest, off);
    }
    expect(faced).toBe(true);
    expect(widest).toBeLessThan(0.5);
  });

  describe('sated', () => {
    it('takes another of a school after a kill until it is sated', () => {
      const run = (sated?: number) => {
        const { world, mode, run } = setup(undefined, { ...HUNT, sated });
        const school = new TestPrey('fish', [
          [8, 0, 0],
          [8, 0, 1],
          [8, 0, -1],
        ]);
        world.prey.add(school);
        run(20, () => mode.kills > 0);
        run(0.1);
        return mode;
      };
      expect(run().phase).toBe('rest');
      const hungry = run(0.9);
      expect(hungry.phase).not.toBe('rest');
      expect(hungry.prey).not.toBeNull();
    });

    it('makes more runs past its last until it is sated', () => {
      const { world, mode, run } = setup(undefined, {
        ...HUNT,
        runs: 1,
        sated: 0.5,
      });
      world.prey.add(new TestPrey('fish', [[8, 0, 0]], 10000));
      let rested = false;
      run(30, () => {
        if (mode.prey && mode.phase === 'rest') rested = true;
        return false;
      });
      expect(rested).toBe(false);
      expect(mode.prey).not.toBeNull();
      expect(mode.phase).not.toBe('rest');
    });
  });

  describe('breach', () => {
    const BREACH: HuntSettings = {
      ...HUNT,
      breach: {
        chance: 1,
        steep: 0,
        surface: 1,
        depth: 8,
        under: 1,
        distance: 8,
        low: 0,
        stalk: 0,
        leap: {
          speed: 6,
          angle: 0.6,
          depth: 2,
          steep: { chance: 0, angle: 1.3 },
          pitchRate: 4,
          clear: 4,
          stroke: 1,
        },
      },
    };
    const under: Habitat = {
      swims: true,
      canBe: () => true,
      surface: () => 0,
      heightRange: (_x, _z, out: HeightRange) => {
        out.min = -10;
        out.max = -3;
        return true;
      },
    };

    function breacher(preyY: number, steep = 0) {
      const breach = { ...BREACH.breach!, steep };
      breach.leap = { ...breach.leap, stroke: 1.5 };
      const hunter = setup(under, { ...BREACH, breach });
      hunter.world.height = () => -20;
      hunter.system.place(0, -4, 0, 0);
      hunter.world.prey.add(new TestPrey('fish', [[0, preyY, 8]], 1));
      let top = -Infinity;
      let leapt = false;
      let stroke = 1;
      let strongest = 0;
      let steepest = 0;
      hunter.run(30, () => {
        const { system, mode } = hunter;
        top = Math.max(top, system.y);
        if (system.action === mode.breach) {
          leapt = true;
          stroke = Math.min(stroke, system.strokeGain);
          strongest = Math.max(strongest, system.strokeGain);
          steepest = Math.max(steepest, system.pitch);
        }
        return mode.kills > 0;
      });
      return { ...hunter, top, leapt, stroke, strongest, steepest };
    }

    it('leaps out of the water at prey near the surface from under it, swimming as it flies', () => {
      const { mode, top, leapt, stroke } = breacher(-0.3);
      expect(leapt).toBe(true);
      expect(top).toBeGreaterThan(0);
      expect(stroke).toBe(1);
      expect(mode.kills).toBe(1);
    });

    it('steeply, keeps deep under its prey and launches straight up at it, beating hard', () => {
      const { mode, leapt, steepest, strongest } = breacher(-0.3, 1);
      expect(leapt).toBe(true);
      expect(mode.breach!.leap.steep).toBe(true);
      expect(steepest).toBeCloseTo(1.3);
      expect(strongest).toBe(1.5);
      expect(mode.kills).toBe(1);
    });

    function grabber(hold: number) {
      const breach = { ...BREACH.breach!, hold };
      const jaws: AttackSettings = {
        ...BITE,
        grab: {
          size: 5,
          chance: 0,
          mouth: 1,
          hold: [8, 8],
          distance: [20, 20],
          speed: 3,
          every: [1, 1],
          struggle: 0,
          cooldown: 60,
        },
      };
      const hunter = setup(under, { ...BREACH, breach }, jaws);
      hunter.world.height = () => -20;
      hunter.system.place(0, -4, 0, 0);
      const diver = new TestHeldPrey('fish', [[0, -0.3, 8]], 1000);
      hunter.world.prey.add(diver);
      let heldInAir = false;
      let lifted = -Infinity;
      for (let t = 0; t < 30; t += 0.05) {
        hunter.system.update(0.05);
        diver.follow();
        const { leap } = hunter.mode.breach!;
        if (hunter.system.action && diver.captor) {
          lifted = Math.max(lifted, diver.members[0].y);
          if (leap.phase === 'air') heldInAir = true;
        }
        if (heldInAir && !hunter.system.action) break;
      }
      return { ...hunter, diver, heldInAir, lifted };
    }

    it('grabs what it bites through a breach whatever its grab chance, and throws it at the top', () => {
      const { mode, diver, heldInAir, lifted } = grabber(0);
      expect(heldInAir).toBe(true);
      expect(lifted).toBeGreaterThan(0);
      expect(diver.captor).toBeNull();
      expect(mode.phase).not.toBe('drag');
    });

    it('by its hold chance keeps hold once back in the water, and drags it off', () => {
      const { mode, diver, heldInAir } = grabber(1);
      expect(heldInAir).toBe(true);
      expect(diver.captor).not.toBeNull();
      expect(mode.phase).toBe('drag');
    });

    it('leads prey on the move, leaping at where it will be', () => {
      const hunter = setup(under, {
        ...BREACH,
        breach: { ...BREACH.breach!, steep: 1 },
      });
      hunter.world.height = () => -20;
      hunter.system.place(0, -4, 0, 0);
      const fish = new TestPrey('fish', [[-6, -0.3, 8]], 1000);
      hunter.world.prey.add(fish);
      const at = fish.members[0];
      let leaptAt: number[] | null = null;
      for (let t = 0; t < 30 && !leaptAt; t += 0.05) {
        hunter.system.update(0.05);
        at.x += 2 * 0.05;
        if (hunter.system.action === hunter.mode.breach)
          leaptAt = [hunter.system.x, at.x];
      }
      expect(leaptAt).not.toBeNull();
      expect(leaptAt![0]).toBeGreaterThan(leaptAt![1]);
    });

    it('stalks: lines up far out and low, closes on its prey there, and breaches straight up at it', () => {
      const breach = { ...BREACH.breach!, low: 4, stalk: 1 };
      const hunter = setup(under, { ...BREACH, breach });
      hunter.world.height = () => -20;
      hunter.system.place(0, -1, 4, 0);
      hunter.world.prey.add(new TestPrey('fish', [[0, -0.3, 8]], 1));
      const phases = new Set<string>();
      let farthest = 0;
      let highestNear = -Infinity;
      let steep = false;
      hunter.run(60, () => {
        const { system, mode } = hunter;
        phases.add(mode.phase);
        const across = Math.hypot(system.x, system.z - 8);
        if (mode.phase === 'place') farthest = Math.max(farthest, across);
        if (mode.phase === 'stalk' && across < HUNT.standoff)
          highestNear = Math.max(highestNear, system.y);
        if (system.action === mode.breach && mode.breach!.leap.steep)
          steep = true;
        return mode.kills > 0;
      });
      expect(phases.has('stalk')).toBe(true);
      expect(farthest).toBeGreaterThan(HUNT.standoff * 1.5);
      expect(highestNear).toBeLessThan(-3.3);
      expect(steep).toBe(true);
      expect(hunter.mode.kills).toBe(1);
    });

    function placer(roll: number) {
      const breach = { ...BREACH.breach!, low: 4 };
      const mode = new Hunt({ ...BREACH, breach }, BITE, WORLD_DAMAGE);
      const world = new TestWorld();
      world.height = () => -20;
      const deep: Habitat = {
        ...under,
        heightRange: (_x, _z, out: HeightRange) => {
          out.min = -15;
          out.max = -1;
          return true;
        },
      };
      const system = new MovementSystem(
        SETTINGS,
        deep,
        world,
        [mode],
        new TestAnimator(),
        () => roll
      );
      system.place(0, -5, 0, 0);
      mode.fullness = 0;
      world.prey.add(new TestPrey('fish', [[0, -5, 12]], 1000));
      let deepest = Infinity;
      for (let t = 0; t < 20; t += 0.05) {
        system.update(0.05);
        if (mode.phase === 'place' || mode.phase === 'turn')
          deepest = Math.min(deepest, system.y);
        if (mode.phase === 'run') break;
      }
      return deepest;
    }

    it('lines up level with its prey, or by chance under it', () => {
      expect(placer(0.5)).toBeGreaterThan(-5.5);
      expect(placer(0.4)).toBeLessThan(-6);
    });

    it('does not leap at prey deep under the surface', () => {
      const { leapt, top } = breacher(-4);
      expect(leapt).toBe(false);
      expect(top).toBeLessThan(0);
    });
  });

  describe('rise', () => {
    const RISE: HuntSettings = {
      ...HUNT,
      rise: {
        every: [1, 1],
        day: 0,
        depth: [0.3, 3],
        meal: 0.05,
        leap: {
          speed: 3,
          angle: 1,
          depth: 1,
          pitchRate: 6,
          clear: 2,
          stroke: 1,
        },
      },
    };

    function riser(morning: boolean, settings = RISE) {
      const hunter = setup(
        {
          swims: true,
          canBe: () => true,
          surface: () => 0,
          heightRange: (_x, _z, out: HeightRange) => {
            out.min = -4;
            out.max = -0.5;
            return true;
          },
        },
        settings
      );
      hunter.world.height = () => -5;
      hunter.world.morning = morning;
      hunter.system.place(0, -1, 0, 0);
      let top = -Infinity;
      let steepest = 0;
      let strongest = 0;
      hunter.run(5, () => {
        const { system, mode } = hunter;
        top = Math.max(top, system.y);
        strongest = Math.max(strongest, system.strokeGain);
        if (system.action && mode.rise!.leap.phase === 'air')
          steepest = Math.max(steepest, system.pitch);
        return false;
      });
      return { ...hunter, top, steepest, strongest };
    }

    it('leaps at an insect in the morning, and it fills it a little', () => {
      const { mode, top } = riser(true);
      expect(top).toBeGreaterThan(0);
      expect(mode.fullness).toBeGreaterThan(0.09);
      expect(mode.prey).toBeNull();
    });

    it('by its steep chance launches straight up, beating hard', () => {
      const leap = {
        ...RISE.rise!.leap,
        steep: { chance: 1, angle: 1.4 },
        stroke: 1.6,
      };
      const { steepest, strongest, top } = riser(true, {
        ...RISE,
        rise: { ...RISE.rise!, leap },
      });
      expect(top).toBeGreaterThan(0);
      expect(steepest).toBeCloseTo(1.4);
      expect(strongest).toBe(1.6);
    });

    it('rises by its day share outside the morning', () => {
      const { mode, top } = riser(false);
      expect(top).toBeLessThan(0);
      expect(mode.fullness).toBe(0);
    });
  });

  it('gives up as its prey leaves the water', () => {
    const { world, mode, system, run } = setup({
      swims: true,
      canBe: (x) => x < 15,
      surface: () => 0,
    });
    const prey = new TestPrey('fish', [[10, 0, 0]], 1);
    world.prey.add(prey);
    run(1);
    expect(system.activeMode).toBe('hunt');
    prey.members[0].set(20, 1.7, 0);
    run(0.1);
    expect(system.activeMode).toBeNull();
    expect(mode.prey).toBeNull();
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

  it('feeds on the body it kills, bite by bite', () => {
    const { world, mode, run } = setup(undefined, { ...HUNT, digest: 1e9 });
    const fish = new TestPrey('fish', [[10, 0, 0]], 1, 4);
    world.prey.add(fish);
    mode.hurry();
    run(120, () => fish.count === 0);
    expect(mode.kills).toBe(1);
    expect(fish.eaten).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(mode.fullness).toBeCloseTo(HUNT.meals.fish);
    expect(mode.prey).toBeNull();
  });

  it('leaves a body once full', () => {
    const { world, mode, run } = setup(undefined, { ...HUNT, digest: 1e9 });
    const fish = new TestPrey('fish', [[10, 0, 0]], 1, 4);
    world.prey.add(fish);
    mode.fullness = 0.95;
    mode.hurry();
    run(120, () => mode.kills > 0 && mode.phase === 'rest');
    expect(fish.eaten.length).toBe(1);
    expect(fish.count).toBe(1);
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

  it('lets a great white catch a mackerel fleeing at full speed', () => {
    const shark = CREATURE_PRESETS['great-white-shark'];
    const { steering } = getSchoolFishPreset('mackerel');
    const fleeFrom = steering.threatRadius * (shark.fright ?? 1);
    expect(chase('great-white-shark', steering.fleeSpeed, fleeFrom)).toBe(1);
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

  it('lets a tuna catch a mackerel fleeing at full speed', () => {
    const tuna = CREATURE_PRESETS['tuna'];
    const { steering } = getSchoolFishPreset('mackerel');
    const fleeFrom = steering.threatRadius * (tuna.fright ?? 1);
    expect(
      chase('tuna', steering.fleeSpeed, fleeFrom, 20, 'mackerel-school')
    ).toBe(1);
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

  it('turns on what hurt it whatever its hunger or appetite', () => {
    const { mode, system, run } = setup();
    mode.fullness = 1;
    const diver = new TestPrey('diver', [[10, 0, 0]], 100);
    expect(mode.retaliate(system, diver)).toBe(true);
    expect(mode.hunting(diver)).toBe(true);
    system.update(0.05);
    expect(system.activeMode).toBe('hunt');
    run(15, () => diver.blows.length > 0);
    expect(diver.blows).toEqual([BITE.damage]);
  });

  it('cannot turn on what is out of its reach', () => {
    const { mode, system } = setup({ swims: true, canBe: (x) => x < 5 });
    const diver = new TestPrey('diver', [[10, 0, 0]], 100);
    expect(mode.retaliate(system, diver)).toBe(false);
    expect(mode.prey).toBeNull();
  });
});

describe('Hunt growing up', () => {
  it('eases its appetite from its smallest to its largest', () => {
    const settings: HuntSettings = {
      ...HUNT,
      prey: { fish: 1, player: 0.2 },
      grown: { fish: 0, player: 2 },
    };
    const young = setup(undefined, settings);
    young.system.growth = 0;
    young.world.prey.add(new TestPrey('fish', [[10, 0, 0]], 100));
    young.run(3);
    expect(young.mode.prey?.kind).toBe('fish');

    const grown = setup(undefined, settings);
    grown.system.growth = 1;
    grown.world.prey.add(new TestPrey('fish', [[10, 0, 0]], 100));
    grown.run(3);
    expect(grown.mode.prey).toBeNull();
    expect(grown.mode.appetite(grown.system)).toEqual({ fish: 0, player: 2 });
    grown.system.growth = 0.5;
    expect(grown.mode.appetite(grown.system)).toEqual({
      fish: 0.5,
      player: 1.1,
    });
  });
});

describe('Hunt with a temper', () => {
  it('bolts off and down from the player as its nerve fails, then comes back', () => {
    const { world, mode, system, run } = setup(undefined, {
      ...HUNT,
      prey: { player: 1 },
      nerve: [0, 0],
      bolt: { time: [2, 2], back: 1 },
    });
    world.prey.add(new TestPrey('player', [[10, 0, 0]], 100));
    run(15, () => mode.phase === 'bolt');
    expect(mode.phase).toBe('bolt');
    const near = Math.hypot(system.x - 10, system.z);
    run(1.9);
    expect(Math.hypot(system.x - 10, system.z)).toBeGreaterThan(near + 3);
    run(0.2);
    expect(mode.phase).toBe('place');
    expect(mode.prey).not.toBeNull();
  });

  it('ends its hunt after a bolt by chance', () => {
    const { world, mode, run } = setup(undefined, {
      ...HUNT,
      prey: { player: 1 },
      nerve: [0, 0],
      bolt: { time: [1, 1], back: 0 },
    });
    world.prey.add(new TestPrey('player', [[10, 0, 0]], 100));
    run(15, () => mode.phase === 'bolt');
    run(1.1);
    expect(mode.phase).toBe('rest');
  });

  it('keeps its nerve the more its prey is hurt, and on any other prey', () => {
    const hurt = setup(undefined, {
      ...HUNT,
      prey: { player: 1 },
      nerve: [0, 0],
    });
    const player = new TestPrey('player', [[10, 0, 0]], 100);
    player.health[0] = 10;
    hurt.world.prey.add(player);
    hurt.run(15, () => hurt.mode.phase === 'run');
    expect(hurt.mode.phase).toBe('run');

    const fish = setup(undefined, { ...HUNT, nerve: [0, 0] });
    fish.world.prey.add(new TestPrey('fish', [[10, 0, 0]], 100));
    fish.run(15, () => fish.mode.phase === 'run');
    expect(fish.mode.phase).toBe('run');
  });

  it('loses prey that gets far off once closed on, and leaves it be a while', () => {
    const { world, mode, system, run } = setup(undefined, {
      ...HUNT,
      radius: 40,
      release: 200,
      lose: { distance: 8, chance: 1000, forget: 30 },
    });
    const fish = new TestPrey('fish', [[20, 0, 0]], 1000);
    world.prey.add(fish);
    run(3);
    expect(mode.prey).toBe(fish);
    run(15, () => fish.distance(0, system.x, system.y, system.z) < 4);
    fish.members[0].set(system.x + 30, 0, system.z);
    run(0.2);
    expect(mode.phase).toBe('rest');
    expect(mode.prey).toBeNull();
    let hunted = false;
    run(25, () => (hunted = mode.phase !== 'rest'));
    expect(hunted).toBe(false);
    run(10, () => (hunted = mode.phase !== 'rest'));
    expect(hunted).toBe(true);
  });

  it('slows as its blow lands and knocks its prey on', () => {
    const { world, mode, system, run } = setup();
    const tuna = new TestPrey('fish', [[10, 0, 0]], 100);
    world.prey.add(tuna);
    let before = 0;
    run(15, () => {
      if (!tuna.blows.length) before = system.speed;
      return tuna.blows.length > 0;
    });
    expect(tuna.knocks.length).toBe(1);
    const [dirX, , speed] = tuna.knocks[0];
    expect(dirX).toBeGreaterThan(0);
    expect(speed).toBeGreaterThanOrEqual(1);
    expect(system.speed).toBeLessThan(before * 0.5);
    expect(mode.kills).toBe(0);
  });

  it('bites harder and further the larger it is, when its attack is scaled', () => {
    const { world, system, run } = setup(undefined, HUNT, {
      ...BITE,
      scaled: true,
    });
    system.scale = 0.5;
    const tuna = new TestPrey('fish', [[10, 0, 0]], 100);
    world.prey.add(tuna);
    run(15, () => tuna.blows.length > 0);
    expect(tuna.blows).toEqual([BITE.damage * 0.5]);
  });

  it('wants prey hurt under its wounded share above all', () => {
    const settings = {
      ...HUNT,
      prey: { player: 0.1, fish: 1 },
      wounded: { below: 0.8, appetite: { player: 3 } },
    };
    const lightly = setup(undefined, settings);
    const scratched = new TestPrey('player', [[5, 0, 0]], 100);
    scratched.health[0] = 90;
    lightly.world.prey.add(scratched);
    lightly.world.prey.add(new TestPrey('fish', [[8, 0, 0]], 100));
    lightly.run(3);
    expect(lightly.mode.prey?.kind).toBe('fish');

    const badly = setup(undefined, settings);
    const bleeding = new TestPrey('player', [[15, 0, 0]], 100);
    bleeding.health[0] = 70;
    badly.world.prey.add(bleeding);
    badly.world.prey.add(new TestPrey('fish', [[8, 0, 0]], 100));
    badly.run(3);
    expect(badly.mode.prey).toBe(bleeding);
  });

  it('goes for a body of any kind first, by its taste for carrion', () => {
    const { world, mode, run } = setup(undefined, {
      ...HUNT,
      carrion: { appetite: 3, meal: 0.5 },
    });
    const fish = new TestPrey('fish', [[8, 0, 0]], 100);
    const whale = new TestPrey('whale', [[15, 0, 0]], 1, 4);
    whale.health[0] = 0;
    world.prey.add(fish);
    world.prey.add(whale);
    run(5);
    expect(mode.prey).toBe(whale);
    run(30, () => whale.eaten.length > 0);
    expect(mode.fullness).toBeCloseTo(0.5 / 4);
  });
});

describe('Hunt with a grab', () => {
  const GRAB: AttackSettings = {
    ...BITE,
    grab: {
      chance: 1,
      mouth: 1,
      hold: [4, 4],
      distance: [30, 30],
      speed: 3,
      every: [1, 1],
      struggle: 0.1,
      cooldown: 30,
    },
  };

  function grabSetup(attack = GRAB, bodyFood = 0) {
    const world = new TestWorld();
    const animator = new TestAnimator();
    const mode = new Hunt({ ...HUNT, runs: 4 }, attack, WORLD_DAMAGE);
    const system = new MovementSystem(
      SETTINGS,
      { swims: true, canBe: () => true },
      world,
      [mode],
      animator,
      () => 0.5
    );
    system.place(0, 0, 0, 0);
    mode.fullness = 0;
    const prey = new TestHeldPrey('fish', [[10, 0, 0]], 100, bodyFood);
    world.prey.add(prey);
    const run = (seconds: number, until?: () => boolean) => {
      for (let t = 0; t < seconds; t += 0.05) {
        system.update(0.05);
        prey.follow();
        if (until?.()) return;
      }
    };
    return { mode, system, prey, run, animator };
  }

  it('holds what a blow does not kill, drags it off and shakes it unharmed', () => {
    const { mode, system, prey, run, animator } = grabSetup();
    run(15, () => mode.phase === 'drag');
    expect(mode.phase).toBe('drag');
    expect(prey.captor).not.toBeNull();
    const fromX = system.x;
    const fromZ = system.z;
    run(3.5);
    expect(mode.phase).toBe('drag');
    expect(prey.blows).toEqual([10]);
    expect(animator.calls.filter((c) => c === 'play bite').length).toBe(4);
    expect(Math.hypot(system.x - fromX, system.z - fromZ)).toBeGreaterThan(5);
    const mouth = new Vector3();
    expect(prey.captor!.mouth(mouth)).toBe(true);
    expect(prey.distance(0, mouth.x, mouth.y, mouth.z)).toBeLessThan(0.01);
  });

  it('lets go on time, runs again and does not grab until its grab cools', () => {
    const { mode, prey, run } = grabSetup();
    run(15, () => mode.phase === 'drag');
    run(5, () => mode.phase !== 'drag');
    expect(mode.phase).toBe('place');
    expect(prey.captor).toBeNull();
    let dragged = false;
    run(20, () => (dragged = mode.phase === 'drag'));
    expect(dragged).toBe(false);
    expect(prey.blows.length).toBeGreaterThan(5);
  });

  it('holds other prey at its bite, across its jaws, and the player at its mouth', () => {
    const bite = { ...GRAB, grab: { ...GRAB.grab!, bite: 0.4, biteDrop: 0 } };
    const fish = grabSetup(bite);
    fish.run(15, () => fish.mode.phase === 'drag');
    fish.run(0.1);
    const { system } = fish;
    const at = fish.prey.members[0];
    expect(Math.hypot(at.x - system.x, at.z - system.z)).toBeCloseTo(0.4);
    expect(fish.prey.captor!.across!()).toBeCloseTo(
      system.heading + Math.PI / 2
    );

    const world = new TestWorld();
    const mode = new Hunt({ ...HUNT, prey: { player: 1 } }, bite, WORLD_DAMAGE);
    const hunter = new MovementSystem(
      SETTINGS,
      { swims: true, canBe: () => true },
      world,
      [mode],
      new TestAnimator(),
      () => 0.5
    );
    hunter.place(0, 0, 0, 0);
    mode.fullness = 0;
    const player = new TestHeldPrey('player', [[10, 0, 0]], 100);
    world.prey.add(player);
    for (let t = 0; t < 15 && mode.phase !== 'drag'; t += 0.05) {
      hunter.update(0.05);
      player.follow();
    }
    hunter.update(0.05);
    player.follow();
    const held = player.members[0];
    expect(mode.phase).toBe('drag');
    expect(Math.hypot(held.x - hunter.x, held.z - hunter.z)).toBeCloseTo(1);
  });

  it('a small hunter comes down off its bed margin and in tight enough to feed on a body on the bed', () => {
    const world = new TestWorld();
    const mode = new Hunt(
      { ...HUNT, speed: 2.5 },
      { ...BITE, reach: 1, scaled: true },
      WORLD_DAMAGE
    );
    const bed: Habitat = {
      swims: true,
      canBe: () => true,
      heightRange: (_x, _z, out: HeightRange, _dive, _rise, bedGap) => {
        out.min = -10 + Math.min(1.2, bedGap ?? Infinity);
        out.max = -1;
        return true;
      },
    };
    const system = new MovementSystem(
      { ...SETTINGS, turnRate: 2 },
      bed,
      world,
      [mode],
      new TestAnimator(),
      () => 0.5
    );
    system.scale = 0.3;
    system.place(0, -5, 0, 0);
    mode.fullness = 0;
    const body = new TestPrey('fish', [[3, -9.6, 0]], 1, 3);
    body.health[0] = 0;
    world.prey.add(body);
    let fed = false;
    for (let t = 0; t < 60 && !fed; t += 0.05) {
      system.update(0.05);
      fed = body.eaten.length > 0;
    }
    expect(fed).toBe(true);
    mode.exit(system);
    expect(system.bedGap).toBe(Infinity);
  });

  it('a young great white feeds on a body sinking through open water', () => {
    const shark = CREATURE_PRESETS['great-white-shark'];
    const world = new TestWorld();
    world.height = () => -100;
    const mode = new Hunt(
      {
        ...shark.movement.modes.hunt!,
        prey: { fish: 1 },
        meals: { fish: 0.1 },
        rest: [0, 0],
        eagerness: 100,
      },
      shark.attack!,
      WORLD_DAMAGE
    );
    const open: Habitat = {
      swims: true,
      canBe: () => true,
      heightRange: (_x, _z, out: HeightRange) => {
        out.min = -80;
        out.max = -1;
        return true;
      },
    };
    const system = new MovementSystem(
      shark.movement,
      open,
      world,
      [mode],
      new TestAnimator(),
      () => 0.5
    );
    system.scale = 0.25;
    system.place(0, -10, 0, 0);
    mode.fullness = 0;
    const body = new TestPrey('fish', [[3, -10, 2]], 1, 6);
    body.health[0] = 0;
    world.prey.add(body);
    for (let t = 0; t < 40 && body.count; t += 1 / 30) {
      system.update(1 / 30);
      if (body.count) body.members[0].y -= 0.3 / 30;
    }
    expect(body.eaten.length).toBe(6);
  });

  it('with a fatal grab, lets go of a dead body and feeds on it', () => {
    const fatal = { ...GRAB, grab: { ...GRAB.grab!, fatal: true } };
    const { mode, prey, run } = grabSetup(fatal, 3);
    run(15, () => mode.phase === 'drag');
    run(5, () => mode.phase !== 'drag');
    expect(prey.captor).toBeNull();
    expect(prey.health[0]).toBeLessThanOrEqual(0);
    expect(mode.kills).toBe(1);
    expect(mode.phase).toBe('feed');
  });

  it('lets go once its prey struggles free', () => {
    const { mode, prey, run } = grabSetup();
    run(15, () => mode.phase === 'drag');
    prey.captor = null;
    run(0.1);
    expect(mode.phase).toBe('place');
  });

  it('lets go as another mode takes its body', () => {
    const { mode, system, prey, run } = grabSetup();
    run(15, () => mode.phase === 'drag');
    const captor = prey.captor!;
    mode.exit(system);
    expect(prey.captor).toBeNull();
    expect(captor.mouth(new Vector3())).toBe(false);
  });
});

describe('Hunt in a pack', () => {
  const PACK: HuntSettings = { ...HUNT, pack: 15, standoff: 8 };

  /** Hunters of one group at `at`, each with its fullness. */
  function pack(
    at: [number, number, number][],
    fullness: number[],
    settings = PACK
  ) {
    const world = new TestWorld();
    const group = new CreatureGroup();
    const members = at.map(([x, y, z], i) => {
      const mode = new Hunt(settings, BITE, WORLD_DAMAGE);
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

  it('calls every member near it, full or not; far ones stay out', () => {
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
    expect(hungry.mode.pack).toBeNull();
    for (let t = 0; t < PACK_ANSWER[1]; t += 0.05) step();
    expect(hungry.mode.pack).toBe(leader.mode.pack);
    expect(hungry.mode.prey).toBe(leader.mode.prey);
    expect(full.mode.pack).toBe(leader.mode.pack);
    expect(far.mode.pack).toBeNull();
    step();
    expect(hungry.system.activeMode).toBe('hunt');
    expect(full.system.activeMode).toBe('hunt');
  });

  it('hunts only once the group is hungry, then all together', () => {
    const { world, group, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
        [0, 0, 3],
      ],
      [0, 0.9, 0.9]
    );
    world.prey.add(new TestPrey('fish', [[0, 0, 15]], 100));
    for (let t = 0; t < 5; t += 0.05) step();
    for (const { mode } of members) expect(mode.prey).toBeNull();

    for (const { mode } of members) mode.fullness = 0.3;
    expect(groupFullness(group.members)).toBeLessThan(GROUP_HUNGRY);
    for (let t = 0; t < 2 + PACK_ANSWER[1]; t += 0.05) step();
    const { pack: shared } = members[0].mode;
    expect(shared).not.toBeNull();
    for (const { mode } of members) expect(mode.pack).toBe(shared);
  });

  it('gives the middle of its prey for the home to follow', () => {
    const { world, group, members, step } = pack(
      [
        [0, 0, 0],
        [4, 0, 0],
      ],
      [0, 0]
    );
    const centre = new Vector3();
    expect(packPrey(group, centre)).toBe(false);
    world.prey.add(new TestPrey('fish', [[0, 0, 15]], 100));
    members[0].mode.hurry();
    for (let t = 0; t < PACK_ANSWER[1]; t += 0.05) step();
    expect(packPrey(group, centre)).toBe(true);
    expect(centre.x).toBeCloseTo(0);
    expect(centre.z).toBeCloseTo(15);
  });

  it('stops as the group has eaten its fill', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0, 0]
    );
    world.prey.add(new TestPrey('fish', [[0, 0, 15]], 100));
    members[0].mode.hurry();
    for (let t = 0; t < PACK_ANSWER[1]; t += 0.05) step();
    expect(members[1].mode.pack).not.toBeNull();
    for (const { mode } of members) mode.fullness = GROUP_FULL + 0.05;
    step();
    for (const { mode } of members) {
      expect(mode.phase).toBe('rest');
      expect(mode.pack).toBeNull();
    }
  });

  it('snatches prey close by with one run while its group is fed', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0.2, 1]
    );
    const far = new TestPrey('fish', [[0, 0, SNATCH_RADIUS + 5]], 100);
    world.prey.add(far);
    for (let t = 0; t < 3; t += 0.05) step();
    expect(members[0].mode.prey).toBeNull();

    world.prey.remove(far);
    world.prey.add(new TestPrey('fish', [[0, 0, SNATCH_RADIUS - 2]], 100));
    for (let t = 0; t < 1; t += 0.05) step();
    const [hungry, fed] = members;
    expect(hungry.mode.snatch).toBe(true);
    expect(hungry.mode.runsLeft).toBeLessThanOrEqual(1);
    expect(hungry.mode.pack).toBeNull();
    expect(fed.mode.prey).toBeNull();
  });

  it('calls no mates to prey they have little appetite for', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0, 0],
      { ...PACK, prey: { seal: 0.1 } }
    );
    world.prey.add(new TestPrey('seal', [[0, 0, 1.5]], 100));
    members[0].mode.hurry();
    for (let t = 0; t < PACK_ANSWER[1] + 0.1; t += 0.05) step();
    expect(members[0].mode.prey?.kind).toBe('seal');
    expect(members[1].mode.pack).toBeNull();
    expect(members[1].mode.prey).toBeNull();
  });

  it('shares a kill: its mates feed on the body', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0, 0]
    );
    const fish = new TestPrey('fish', [[0, 0, 15]], 1, 6);
    world.prey.add(fish);
    members[0].mode.hurry();
    for (let t = 0; t < 120 && fish.count > 0; t += 0.05) step();
    expect(fish.count).toBe(0);
    expect(members[0].mode.kills + members[1].mode.kills).toBe(1);
    expect(members[0].mode.fullness).toBeGreaterThan(0);
    expect(members[1].mode.fullness).toBeGreaterThan(0);
  });

  it('lets prey go together once it is far from every hunter of the pack', () => {
    const settings: HuntSettings = {
      ...PACK,
      pack: 40,
      prey: { fish: 1 },
      radius: 40,
      release: 200,
      lose: { distance: 10, chance: 1000, forget: 60 },
    };
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [27, 0, 0],
      ],
      [0, 0],
      settings
    );
    const fish = new TestPrey('fish', [[30, 0, 0]], 1000);
    world.prey.add(fish);
    for (let t = 0; t < 10; t += 0.05) step();
    expect(members.every(({ mode }) => mode.prey === fish)).toBe(true);
    fish.members[0].set(120, 0, 0);
    for (let t = 0; t < 0.2; t += 0.05) step();
    expect(members.every(({ mode }) => mode.phase === 'rest')).toBe(true);
    for (let t = 0; t < 20; t += 0.05) step();
    expect(members.every(({ mode }) => mode.prey === null)).toBe(true);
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
    const sides: number[] = members.map(() => NaN);
    for (let i = 0; i < 400; i++) {
      step();
      members.forEach(({ mode, system }, m) => {
        if (Number.isNaN(sides[m]) && mode.pack && mode.phase === 'turn')
          sides[m] = Math.atan2(system.x, system.z - 15);
      });
    }
    expect(sides.every((side) => !Number.isNaN(side))).toBe(true);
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

  it('hunts on sight without rest while the group is hungry, until it is fed', () => {
    const { world, group, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0.2, 0.3]
    );
    const [first] = members;
    first.mode.timer = 100;
    world.prey.add(new TestPrey('fish', [[0, 0, 12]], 100));
    step();
    expect(group.hungry).toBe(true);
    expect(first.mode.phase).not.toBe('rest');

    for (const { mode } of members) {
      mode.fullness = (GROUP_HUNGRY + GROUP_FULL) / 2;
      mode.hurry();
      mode.timer = 100;
    }
    step();
    expect(group.hungry).toBe(true);
    for (const { mode } of members) mode.fullness = GROUP_FULL + 0.05;
    step();
    expect(group.hungry).toBe(false);
  });

  it('keeps a stray out of hunting until it is back near its pack', () => {
    const { world, members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
        [60, 0, 0],
      ],
      [0, 0, 0]
    );
    world.prey.add(new TestPrey('fish', [[0, 0, 12]], 100));
    world.prey.add(new TestPrey('fish', [[60, 0, 12]], 100));
    const [leader, , stray] = members;
    leader.mode.hurry();
    for (let t = 0; t < 3; t += 0.05) step();
    expect(leader.mode.pack).not.toBeNull();
    expect(stray.mode.prey).toBeNull();

    stray.system.place(4, 0, 4, 0);
    for (let t = 0; t < 3; t += 0.05) step();
    expect(stray.mode.pack).toBe(leader.mode.pack);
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
          new Roam(tuna.movement.modes.roam!),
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
    for (let i = 0; i < 40; i++)
      for (const { system } of hunts) system.update(0.05);
    expect(hunts[0].system.activeMode).toBe('roam');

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

  it('calls its whole pack to turn on what hurt it, full or not', () => {
    const { members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [1, 1]
    );
    const diver = new TestPrey('diver', [[15, 0, 0]], 100);
    members[0].mode.retaliate(members[0].system, diver);
    for (let t = 0; t < PACK_ANSWER[1] + 0.1; t += 0.05) step();
    expect(members[1].mode.prey).toBe(diver);
    expect(members[1].mode.pack).toBe(members[0].mode.pack);
  });

  it('turns on what hurt it alone when it does not hunt in a pack', () => {
    const { members, step } = pack(
      [
        [0, 0, 0],
        [3, 0, 0],
      ],
      [0, 0],
      HUNT
    );
    const diver = new TestPrey('diver', [[15, 0, 0]], 100);
    members[0].mode.retaliate(members[0].system, diver);
    for (let t = 0; t < PACK_ANSWER[1] + 0.1; t += 0.05) step();
    expect(members[0].mode.prey).toBe(diver);
    expect(members[1].mode.prey).toBeNull();
  });
});
