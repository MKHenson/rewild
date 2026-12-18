import { Vector3 } from 'rewild-common';
import { WaterHabitat } from './Habitat';
import { WORLD_DAMAGE } from './Health';
import { HerdHome } from './HerdHome';
import { Prey } from './Prey';
import { School } from './School';
import {
  SCHOOL_FISH_PRESETS,
  SchoolFishPreset,
  SchoolHuntSettings,
} from './SchoolFishPresets';
import { SchoolHunt } from './SchoolHunt';
import { ThreatField, createThreatSample } from './Threats';
import { TestWorld } from './testWorld';

const MACKEREL = SCHOOL_FISH_PRESETS.mackerel;
const SARDINE = SCHOOL_FISH_PRESETS.sardine;

function seeded(seed = 1) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function school(
  world: TestWorld,
  preset: SchoolFishPreset,
  x: number,
  size: number,
  random: () => number
): School {
  const habitat = new WaterHabitat(preset.habitat, world);
  const home = new HerdHome(x, 0, 0, 0, habitat, random);
  return new School(
    preset.steering,
    preset.swim,
    0.185 * preset.scale,
    habitat,
    world,
    home,
    size,
    3,
    random
  );
}

function asPrey(kind: string, s: School): Prey {
  return {
    kind,
    get count() {
      return s.count;
    },
    position: (i, out) => {
      out.set(s.px[i], s.py[i], s.pz[i]);
      return true;
    },
    distance: (i, x, y, z) => Math.hypot(s.px[i] - x, s.py[i] - y, s.pz[i] - z),
    centre: (out: Vector3) => s.middle(out),
    damage: (i) => {
      s.kill(i);
      return true;
    },
  };
}

function setup(
  gap = 20,
  settings: Partial<SchoolHuntSettings> = {},
  prey: SchoolFishPreset = SARDINE
) {
  const world = new TestWorld();
  world.palette = ['ocean'];
  world.height = () => -12;
  world.depth = () => 12;
  world.shore = () => 100;
  world.threats = new ThreatField();
  const random = seeded();
  const sardines = school(world, prey, 0, 80, random);
  const mackerel = school(world, MACKEREL, gap, 40, random);
  mackerel.kind = 'mackerel-school';
  sardines.kind = 'sardine-school';
  world.prey.add(asPrey('sardine-school', sardines));
  const hunt = new SchoolHunt(
    { ...MACKEREL.hunt!, ...settings },
    mackerel,
    new WaterHabitat(MACKEREL.habitat, world),
    WORLD_DAMAGE,
    random
  );
  world.threats.add(hunt.threat);
  return { world, sardines, mackerel, hunt };
}

function run(
  hunt: SchoolHunt,
  schools: School[],
  seconds: number,
  dt = 1 / 30,
  each?: () => void
) {
  for (let t = 0; t < seconds; t += dt) {
    hunt.update(dt);
    for (const s of schools) s.update(dt);
    each?.();
  }
}

describe('SchoolHunt', () => {
  it('waits out its rest before it hunts', () => {
    const { sardines, mackerel, hunt } = setup();
    hunt.resting = 5;
    run(hunt, [sardines, mackerel], 4);
    expect(hunt.hunting).toBe(false);
    run(hunt, [sardines, mackerel], 2);
    expect(hunt.hunting).toBe(true);
  });

  it('chases the prey school down and catches its members', () => {
    const { sardines, mackerel, hunt } = setup();
    hunt.resting = 0;
    let evaded = false;
    run(hunt, [sardines, mackerel], 30, 1 / 30, () => {
      if (sardines.state === 'evade') evaded = true;
    });
    expect(evaded).toBe(true);
    expect(hunt.caught).toBeGreaterThan(0);
    expect(sardines.count).toBe(80 - hunt.caught);
  });

  it('sends each member after prey of its own', () => {
    const { sardines, mackerel, hunt } = setup();
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 5);
    expect(hunt.chasers).toBeGreaterThan(mackerel.count / 2);
    const aims = new Set<string>();
    for (let i = 0; i < mackerel.count; i++) {
      if (mackerel.aim[i] !== 1) continue;
      aims.add(`${mackerel.aimX[i]},${mackerel.aimZ[i]}`);
      let matched = false;
      for (let j = 0; j < sardines.count && !matched; j++)
        matched =
          Math.hypot(
            mackerel.aimX[i] - sardines.px[j],
            mackerel.aimY[i] - sardines.py[j],
            mackerel.aimZ[i] - sardines.pz[j]
          ) < 0.2;
      expect(matched).toBe(true);
    }
    expect(aims.size).toBeGreaterThan(1);
  });

  it('chases only as a whole while far off and out of sight', () => {
    const { sardines, mackerel, hunt } = setup();
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 5);
    expect(hunt.chasers).toBeGreaterThan(0);
    for (let t = 0; t < 1; t += 1 / 30) {
      hunt.update(1 / 30);
      sardines.update(1 / 30, false);
      mackerel.update(1 / 30, false);
    }
    expect(mackerel.asPoint).toBe(true);
    expect(hunt.hunting).toBe(true);
    expect(mackerel.chase).toBe(true);
    expect(hunt.chasers).toBe(0);
  });

  it('stops every member chasing as the hunt ends', () => {
    const { sardines, mackerel, hunt } = setup();
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 5);
    hunt.stop();
    expect(hunt.chasers).toBe(0);
    expect(mackerel.chase).toBe(false);
  });

  it('catches prey that scatters rather than balls up', () => {
    const { sardines, mackerel, hunt } = setup(
      20,
      {},
      SCHOOL_FISH_PRESETS['sardine-shallows']
    );
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 30);
    expect(hunt.caught).toBeGreaterThan(5);
  });

  it('catches no faster than its rate', () => {
    const { sardines, mackerel, hunt } = setup(0);
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 10);
    expect(80 - sardines.count).toBeLessThanOrEqual(
      Math.ceil(10 * MACKEREL.hunt!.rate) + 1
    );
  });

  it('rests once fed', () => {
    const { sardines, mackerel, hunt } = setup(0, { meal: 3 });
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 1);
    for (let t = 0; t < 30 && hunt.hunting; t += 1 / 30)
      run(hunt, [sardines, mackerel], 1 / 30);
    expect(80 - sardines.count).toBe(3);
    expect(hunt.hunting).toBe(false);
    expect(mackerel.chase).toBe(false);
    expect(hunt.resting).toBeGreaterThan(0);
  });

  it('frightens only its prey, and only while it hunts', () => {
    const { world, sardines, mackerel, hunt } = setup(0);
    const out = createThreatSample();
    const ask = (kind: string) =>
      world.threats!.nearest(0, -4, 0, 50, out, null, kind);
    hunt.resting = 100;
    run(hunt, [sardines, mackerel], 1);
    expect(ask('sardine-school')).toBe(false);
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 1 / 30);
    expect(hunt.hunting).toBe(true);
    expect(ask('sardine-school')).toBe(true);
    expect(ask('mackerel-school')).toBe(false);
  });

  it('gives up its hunt when it takes fright', () => {
    const { world, sardines, mackerel, hunt } = setup();
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 1);
    expect(hunt.hunting).toBe(true);
    world.threats!.add({
      fright: 3,
      frightens: (kind) => kind === 'mackerel-school',
      position: (out) => {
        out.set(mackerel.home.x, mackerel.homeY, mackerel.home.z);
        return true;
      },
    });
    run(hunt, [sardines, mackerel], 2);
    expect(hunt.hunting).toBe(false);
    expect(mackerel.chase).toBe(false);
  });

  it('ignores prey past its radius', () => {
    const { sardines, mackerel, hunt } = setup(MACKEREL.hunt!.radius + 10);
    hunt.resting = 0;
    run(hunt, [sardines, mackerel], 2);
    expect(hunt.hunting).toBe(false);
  });
});
