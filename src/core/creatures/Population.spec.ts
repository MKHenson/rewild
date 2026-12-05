import { BiomeCreatures } from 'rewild-renderer';
import { Habitat, LandHabitat, SpawnRange } from './Habitat';
import {
  HomeDrift,
  Population,
  PopulationSite,
  REFILL_DELAY,
  SCHOOL_REGROW_TIME,
  SIM_RADIUS,
} from './Population';
import { SpawnBiome } from './SpawnPlanner';
import { TestWorld } from './testWorld';

const SPAN = 200;

class TestSite implements PopulationSite {
  weight: (x: number, z: number) => number = () => 1;
  habitats: Record<string, Habitat> = {};
  range: SpawnRange = { spawn: 60, despawn: 80, spacing: 0 };

  biomeWeight(_name: string, x: number, z: number): number {
    return this.weight(x, z);
  }

  habitat(creature: string): Habitat | null {
    return this.habitats[creature] ?? null;
  }

  spawnRange(): SpawnRange {
    return this.range;
  }

  homeDrift(): HomeDrift | undefined {
    return undefined;
  }
}

const DEER: BiomeCreatures = {
  creature: 'deer',
  density: 0.5,
  group: [2, 4],
  spread: 5,
  drift: 1,
};

function setup(rule: BiomeCreatures = DEER, seed = 1) {
  const world = new TestWorld();
  const site = new TestSite();
  site.habitats.deer = new LandHabitat({ type: 'land' }, world);
  const biomes: SpawnBiome[] = [{ name: 'plain', creatures: [rule] }];
  const population = new Population(seed, SPAN, biomes, site, world, () => 0);
  return { world, site, population };
}

function run(population: Population, seconds: number, x = 0, z = 0) {
  for (let t = 0; t < seconds; t += 0.5) population.update(0.5, x, z);
}

describe('Population', () => {
  it('plans each chunk within the sim radius once', () => {
    const { population } = setup();
    population.planAround(0, 0);
    const planned = population.records.length;
    expect(planned).toBeGreaterThan(0);
    expect(population.chunks).toBe(Math.pow(2 * (SIM_RADIUS / SPAN) + 1, 2));
    population.planAround(0, 0);
    expect(population.records.length).toBe(planned);
  });

  it('plans the same groups for the same seed', () => {
    const a = setup().population;
    const b = setup().population;
    a.planAround(0, 0);
    b.planAround(0, 0);
    expect(a.records.map((r) => r.id)).toEqual(b.records.map((r) => r.id));
  });

  it('waits for a chunk until its heights load', () => {
    const { world, population } = setup();
    world.height = () => null;
    population.planAround(0, 0);
    expect(population.chunks).toBe(0);
    world.height = () => 0;
    population.planAround(0, 0);
    expect(population.chunks).toBeGreaterThan(0);
  });

  it('moves homes with no limit on how far, and holds them past the sim radius', () => {
    const { population } = setup({ ...DEER, density: 2 });
    population.planAround(0, 0);
    const near = population.records.find(
      (r) => Math.hypot(r.home.x, r.home.z) < SIM_RADIUS - 200
    )!;
    const far = population.records.find(
      (r) => Math.hypot(r.home.x, r.home.z) > SIM_RADIUS + 10
    )!;
    const farX = far.home.x;
    run(population, 600);
    expect(
      Math.hypot(
        near.home.x - near.home.originX,
        near.home.z - near.home.originZ
      )
    ).toBeGreaterThan(50);
    expect(far.home.x).toBe(farX);
  });

  it('keeps each group of a kind its spacing from the others', () => {
    const dense = setup({ ...DEER, density: 2 });
    dense.population.planAround(0, 0);
    const spaced = setup({ ...DEER, density: 2 });
    spaced.site.range = { ...spaced.site.range, spacing: 150 };
    spaced.population.planAround(0, 0);

    const { records } = spaced.population;
    expect(records.length).toBeGreaterThan(1);
    expect(records.length).toBeLessThan(dense.population.records.length);
    for (const a of records)
      for (const b of records)
        if (a !== b)
          expect(
            Math.hypot(a.home.x - b.home.x, a.home.z - b.home.z)
          ).toBeGreaterThanOrEqual(150);
  });

  it('leaves a shown home to its actors', () => {
    const { population } = setup();
    population.planAround(0, 0);
    const record = population.records[0];
    record.shown = true;
    const { x, z } = record.home;
    run(population, 30);
    expect(record.home.x).toBe(x);
    expect(record.home.z).toBe(z);
  });

  it('removes a group when its last member dies, for good', () => {
    const { population } = setup();
    population.planAround(0, 0);
    const record = population.records[0];
    const ids = record.members.map((m) => m.id);
    for (const id of ids.slice(1)) population.loseMember(record, id);
    expect(population.has(record)).toBe(true);
    expect(record.alive).toBe(1);
    population.loseMember(record, ids[0]);
    expect(population.has(record)).toBe(false);
    expect(population.records).not.toContain(record);
  });

  it('refills an empty slot after its delay, out of the spawn radius', () => {
    const { site, population } = setup();
    population.planAround(0, 0);
    const count = population.records.length;
    const record = population.records.find(
      (r) => r.slot.cx === 0 && r.slot.cy === 0
    )!;
    const { slot } = record;
    population.remove(record);
    expect(population.records.length).toBe(count - 1);

    run(population, REFILL_DELAY[0] - 1);
    expect(slot.group).toBeNull();
    run(population, 2);
    expect(slot.group).not.toBeNull();
    expect(slot.group).not.toBe(record);
    expect(slot.group!.id).not.toBe(record.id);
    expect(population.records.length).toBe(count);
    const { home } = slot.group!;
    expect(Math.hypot(home.x, home.z)).toBeGreaterThanOrEqual(site.range.spawn);
  });

  it('refills no slot past the sim radius', () => {
    const { population } = setup();
    population.planAround(0, 0);
    const record = population.records.find(
      (r) => Math.hypot(r.slot.cx * SPAN, r.slot.cy * SPAN) > SIM_RADIUS
    )!;
    population.remove(record);
    population.hurryRefills();
    run(population, 1);
    expect(record.slot.group).toBeNull();
  });

  it('keeps a rare rule rare: refills restore slots and add none', () => {
    const { population } = setup({ ...DEER, density: 0.01 });
    population.planAround(0, 0);
    const slots = population.slots.length;
    for (const record of [...population.records]) population.remove(record);
    population.hurryRefills();
    run(population, 1);
    expect(population.slots.length).toBe(slots);
    expect(population.records.length).toBeLessThanOrEqual(slots);
  });

  it('answers the nearest group of a creature', () => {
    const { population } = setup();
    population.planAround(0, 0);
    const nearest = population.nearest('deer', 0, 0)!;
    const distance = Math.hypot(nearest.home.x, nearest.home.z);
    for (const record of population.records)
      expect(Math.hypot(record.home.x, record.home.z)).toBeGreaterThanOrEqual(
        distance
      );
    expect(population.nearest('shark', 0, 0)).toBeNull();
  });

  it('keeps a school by its size and removes it at none', () => {
    const { site, world, population } = setup({
      creature: 'sardine',
      density: 0.5,
      school: [100, 200],
    });
    site.habitats.sardine = new LandHabitat({ type: 'land' }, world);
    population.planAround(0, 0);
    const school = population.records[0];
    expect(school.alive).toBeGreaterThanOrEqual(100);
    population.setSize(school, 40);
    expect(school.alive).toBe(40);
    population.setSize(school, 0);
    expect(population.has(school)).toBe(false);
  });

  describe('a school that lost members', () => {
    function hunted() {
      const { site, world, population } = setup({
        creature: 'sardine',
        density: 0.5,
        school: [100, 100],
      });
      site.habitats.sardine = new LandHabitat({ type: 'land' }, world);
      population.planAround(0, 0);
      const record = population.records.find(
        (r) => Math.hypot(r.home.x, r.home.z) < SIM_RADIUS - 100
      )!;
      population.setSize(record, 50);
      return { population, record };
    }

    it('grows back slowly while the player is past its despawn radius', () => {
      const { population, record } = hunted();
      const { x, z } = record.home;
      run(population, SCHOOL_REGROW_TIME / 10, x + 90, z);
      expect(record.alive).toBeGreaterThanOrEqual(59);
      expect(record.alive).toBeLessThanOrEqual(61);
      run(population, SCHOOL_REGROW_TIME, x + 90, z);
      expect(record.alive).toBe(100);
    });

    it('does not grow back while the player is near or it is shown', () => {
      const { population, record } = hunted();
      const { x, z } = record.home;
      run(population, 60, x + 20, z);
      expect(record.alive).toBe(50);
      record.shown = true;
      run(population, 60, x + 90, z);
      expect(record.alive).toBe(50);
    });
  });
});
