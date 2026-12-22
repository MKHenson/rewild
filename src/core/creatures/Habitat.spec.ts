import {
  AirHabitatSettings,
  BedLandSettings,
  LandHabitatSettings,
  WaterHabitatSettings,
} from './CreaturePresets';
import {
  AirHabitat,
  BedHabitat,
  Habitat,
  HeightRange,
  LandHabitat,
  RISE_GAP,
  WATER_DESPAWN_RADIUS,
  WATER_SPAWN_RADIUS,
  WaterHabitat,
  createHabitat,
  spawnRange,
} from './Habitat';
import { TestWorld } from './testWorld';

const LAND: LandHabitatSettings = {
  type: 'land',
  slope: { from: 35, to: 30 },
  waterDepth: { from: 0.3, to: 0.2 },
};

function setup() {
  const world = new TestWorld();
  return { world, habitat: new LandHabitat(LAND, world) };
}

describe('LandHabitat', () => {
  it('accepts dry, flat ground', () => {
    expect(setup().habitat.canBe(0, 0)).toBe(true);
  });

  it('accepts wading depth and rejects deep water', () => {
    const { world, habitat } = setup();
    world.depth = () => 0.1;
    expect(habitat.canBe(0, 0)).toBe(true);
    world.depth = () => 1;
    expect(habitat.canBe(0, 0)).toBe(false);
  });

  it('rejects a steep slope', () => {
    const { world, habitat } = setup();
    world.height = (x) => x * 0.2;
    expect(habitat.canBe(0, 0)).toBe(true);
    world.height = (x) => x;
    expect(habitat.canBe(0, 0)).toBe(false);
  });

  it('rejects ground that is not loaded', () => {
    const { world, habitat } = setup();
    world.height = () => null;
    expect(habitat.canBe(0, 0)).toBe(false);
  });

  it('is stranded in deep water, and not on a steep slope', () => {
    const { world, habitat } = setup();
    world.height = (x) => x;
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.stranded(0, 0)).toBe(false);

    world.height = () => 0;
    world.depth = () => 1;
    expect(habitat.stranded(0, 0)).toBe(true);
  });
});

describe('WaterHabitat', () => {
  const WATER: WaterHabitatSettings = {
    type: 'water',
    bedMargin: 0.5,
    surfaceMargin: 0.5,
  };
  const range: HeightRange = { min: 0, max: 0 };

  it('ranges from above the bed to below the surface', () => {
    const world = new TestWorld();
    world.height = () => -5;
    world.depth = () => 4;
    const habitat = new WaterHabitat(WATER, world);

    expect(habitat.canBe(0, 0)).toBe(true);
    expect(habitat.heightRange(0, 0, range)).toBe(true);
    expect(range.min).toBeCloseTo(-4.5);
    expect(range.max).toBeCloseTo(-1.5);
  });

  it('keeps under the troughs of a rough sea', () => {
    const world = new TestWorld();
    world.height = () => -5;
    world.depth = () => 4;
    world.trough = 1;
    const habitat = new WaterHabitat(WATER, world);
    expect(habitat.heightRange(0, 0, range)).toBe(true);
    expect(range.min).toBeCloseTo(-4.5);
    expect(range.max).toBeCloseTo(-2.5);
  });

  it('is not stranded by the troughs where the water is shallow', () => {
    const world = new TestWorld();
    world.height = () => -5;
    world.depth = () => 4;
    world.trough = 10;
    const habitat = new WaterHabitat(WATER, world);
    expect(habitat.stranded(0, 0)).toBe(false);
    expect(habitat.heightRange(0, 0, range)).toBe(true);
    expect(range.max).toBeGreaterThan(range.min);
  });

  it('is stranded on land and in water too shallow for its margins', () => {
    const world = new TestWorld();
    const habitat = new WaterHabitat(WATER, world);
    expect(habitat.stranded(0, 0)).toBe(true);

    world.depth = () => 0.8;
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.stranded(0, 0)).toBe(true);
  });

  it('is neither valid nor stranded where the ground is not loaded', () => {
    const world = new TestWorld();
    world.height = () => null;
    const habitat = new WaterHabitat(WATER, world);
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.stranded(0, 0)).toBe(false);
  });

  it('keeps to its allowed water types', () => {
    const world = new TestWorld();
    world.depth = () => 4;
    world.palette = ['lake', 'ocean'];

    const lake: WaterHabitatSettings = { ...WATER, waterTypes: ['lake'] };
    const ocean: WaterHabitatSettings = { ...WATER, waterTypes: ['ocean'] };
    expect(new WaterHabitat(lake, world).canBe(0, 0)).toBe(true);
    expect(new WaterHabitat(ocean, world).canBe(0, 0)).toBe(false);

    world.palette = ['lake'];
    expect(new WaterHabitat(ocean, world).canBe(0, 0)).toBe(false);
  });

  it('keeps over the depths it allows', () => {
    const world = new TestWorld();
    const open = new WaterHabitat(
      { ...WATER, depth: { from: 4, to: 6 } },
      world
    );
    world.depth = () => 3;
    expect(open.canBe(0, 0)).toBe(false);
    world.depth = () => 8;
    expect(open.canBe(0, 0)).toBe(true);
  });

  it('keeps inside the shore distances it allows', () => {
    const world = new TestWorld();
    world.depth = () => 4;
    const shallows = new WaterHabitat(
      { ...WATER, shore: { from: 25, to: 15 } },
      world
    );
    world.shore = () => 5;
    expect(shallows.canBe(0, 0)).toBe(true);
    world.shore = () => 40;
    expect(shallows.canBe(0, 0)).toBe(false);
    expect(shallows.stranded(0, 0)).toBe(false);
    expect(shallows.canPass(0, 0)).toBe(true);
  });

  it('can pass, and is not stranded, in water its depth or type rules out', () => {
    const world = new TestWorld();
    world.depth = () => 2;
    const habitat = new WaterHabitat(
      { ...WATER, depth: { from: 4, to: 6 }, waterTypes: ['ocean'] },
      world
    );
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.canPass(0, 0)).toBe(true);
    expect(habitat.stranded(0, 0)).toBe(false);
    expect(habitat.heightRange(0, 0, range)).toBe(true);
  });

  it('swims in a band up from the bed', () => {
    const world = new TestWorld();
    world.height = () => -10;
    world.depth = () => 10;
    const habitat = new WaterHabitat(
      { ...WATER, swim: { from: 'bed', band: [0.2, 2] } },
      world
    );
    expect(habitat.heightRange(0, 0, range)).toBe(true);
    expect(range.min).toBeCloseTo(-9.5);
    expect(range.max).toBeCloseTo(-8);
  });

  it('swims in a band down from the surface', () => {
    const world = new TestWorld();
    world.height = () => -10;
    world.depth = () => 10;
    const habitat = new WaterHabitat(
      { ...WATER, swim: { from: 'surface', band: [1, 3] } },
      world
    );
    expect(habitat.heightRange(0, 0, range)).toBe(true);
    expect(range.min).toBeCloseTo(-3);
    expect(range.max).toBeCloseTo(-1);
  });

  it('rises over its band as far as RISE_GAP under the troughs', () => {
    const world = new TestWorld();
    world.height = () => -10;
    world.depth = () => 10;
    world.trough = 0.5;
    const habitat = new WaterHabitat(
      { ...WATER, swim: { from: 'surface', band: [2, 3] } },
      world
    );
    expect(habitat.heightRange(0, 0, range, 0, 1)).toBe(true);
    expect(range.max).toBeCloseTo(-1.5);
    expect(habitat.heightRange(0, 0, range, 0, Infinity)).toBe(true);
    expect(range.max).toBeCloseTo(-0.5 - RISE_GAP);
  });

  it('cannot be where its swim band and margins do not overlap', () => {
    const world = new TestWorld();
    world.height = () => -2;
    world.depth = () => 2;
    const habitat = new WaterHabitat(
      { ...WATER, swim: { from: 'bed', band: [0, 0.4] } },
      world
    );
    expect(habitat.canBe(0, 0)).toBe(false);
  });
});

describe('spawnRange', () => {
  it('spawns water creatures nearer than land and air ones', () => {
    const water = spawnRange({ type: 'water', bedMargin: 0, surfaceMargin: 0 });
    expect(water).toEqual({
      spawn: WATER_SPAWN_RADIUS,
      despawn: WATER_DESPAWN_RADIUS,
      spacing: 0,
    });
    expect(spawnRange(LAND).spawn).toBeGreaterThan(water.spawn);
  });

  it('takes the radii a habitat sets, despawning no nearer than it spawns', () => {
    expect(
      spawnRange({
        type: 'water',
        bedMargin: 0,
        surfaceMargin: 0,
        spawnRadius: 120,
        despawnRadius: 150,
        groupSpacing: 400,
      })
    ).toEqual({ spawn: 120, despawn: 150, spacing: 400 });
    expect(spawnRange({ ...LAND, spawnRadius: 200 })).toEqual({
      spawn: 200,
      despawn: 200,
      spacing: 0,
    });
  });
});

describe('AirHabitat', () => {
  const AIR: AirHabitatSettings = { type: 'air', band: [10, 20], lookAhead: 2 };
  const range: HeightRange = { min: 0, max: 0 };

  it('bands above the ground', () => {
    const world = new TestWorld();
    world.height = () => 5;
    expect(new AirHabitat(AIR, world).heightRange(0, 0, range)).toBe(true);
    expect(range.min).toBe(15);
    expect(range.max).toBe(25);
  });

  it('bands above the water where there is water', () => {
    const world = new TestWorld();
    world.height = () => 5;
    world.depth = () => 3;
    new AirHabitat(AIR, world).heightRange(0, 0, range);
    expect(range.min).toBe(18);
    expect(range.max).toBe(28);
  });

  it('is never stranded, and rejects ground that is not loaded', () => {
    const world = new TestWorld();
    const habitat = new AirHabitat(AIR, world);
    expect(habitat.canBe(0, 0)).toBe(true);
    expect('stranded' in habitat).toBe(false);

    world.height = () => null;
    expect(habitat.canBe(0, 0)).toBe(false);
  });
});

describe('createHabitat', () => {
  it('takes exactly one habitat', () => {
    const world = new TestWorld();
    expect(() => createHabitat([], world)).toThrow();
    expect(() => createHabitat([LAND, LAND], world)).toThrow();
    expect(createHabitat([LAND], world)).toBeInstanceOf(LandHabitat);
  });

  it('builds each habitat type', () => {
    const world = new TestWorld();
    expect(
      createHabitat([{ type: 'water', bedMargin: 0, surfaceMargin: 0 }], world)
    ).toBeInstanceOf(WaterHabitat);
    expect(
      createHabitat([{ type: 'air', band: [1, 2], lookAhead: 1 }], world)
    ).toBeInstanceOf(AirHabitat);
  });
});

describe('BedHabitat', () => {
  function bed(land?: BedLandSettings) {
    const world = new TestWorld();
    const habitat = new BedHabitat(
      {
        type: 'bed',
        depth: [
          { from: 0, to: 0.02 },
          { from: 8, to: 6 },
        ],
        land,
      },
      world
    );
    return { world, habitat };
  }

  it('walks on gentle dry ground with land, and prefers the water', () => {
    const { world, habitat } = bed({ slope: { from: 35, to: 30 } });
    expect(habitat.canBe(0, 0)).toBe(true);
    expect(habitat.prefers(0, 0)).toBe(false);
    expect(habitat.stranded(0, 0)).toBe(false);

    world.depth = () => 1;
    expect(habitat.canBe(0, 0)).toBe(true);
    expect(habitat.prefers(0, 0)).toBe(true);
  });

  it('keeps off steep dry ground with land', () => {
    const { world, habitat } = bed({ slope: { from: 35, to: 30 } });
    world.height = (x) => x;
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.canPass(0, 0)).toBe(true);
  });

  it('walks through the waterline with land', () => {
    const { world, habitat } = bed({});
    world.depth = () => 0.01;
    expect(habitat.prefers(0, 0)).toBe(false);
    expect(habitat.canBe(0, 0)).toBe(true);
    world.depth = () => 10;
    expect(habitat.canBe(0, 0)).toBe(false);
  });

  it('accepts very shallow water and rejects deep water', () => {
    const { world, habitat } = bed();
    world.depth = () => 0.05;
    expect(habitat.canBe(0, 0)).toBe(true);
    world.depth = () => 10;
    expect(habitat.canBe(0, 0)).toBe(false);
    expect(habitat.canPass(0, 0)).toBe(true);
  });

  it('is stranded on dry ground only', () => {
    const { world, habitat } = bed();
    expect(habitat.stranded(0, 0)).toBe(true);
    world.depth = () => 10;
    expect(habitat.stranded(0, 0)).toBe(false);
  });

  it('stands on the ground and measures the player in 3D', () => {
    const { habitat } = bed();
    expect((habitat as Habitat).heightRange).toBeUndefined();
    expect(habitat.swims).toBe(true);
    expect(habitat.tilts).toBe(true);
  });

  it('uses the water spawn range', () => {
    expect(spawnRange({ type: 'bed' })).toEqual({
      spawn: WATER_SPAWN_RADIUS,
      despawn: WATER_DESPAWN_RADIUS,
      spacing: 0,
    });
  });
});
