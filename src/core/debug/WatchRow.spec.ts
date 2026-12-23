import { Vector3 } from 'rewild-common';
import { MovementSettings } from '../creatures/CreaturePresets';
import { WaterHabitat } from '../creatures/Habitat';
import { MovementSystem } from '../creatures/MovementSystem';
import { TestWorld } from '../creatures/testWorld';
import { Play } from '../creatures/modes/Play';
import { HerdHome } from '../creatures/HerdHome';
import { School } from '../creatures/School';
import { SCHOOL_FISH_PRESETS } from '../creatures/SchoolFishPresets';
import { WATCH_COLUMNS, describeMember, describeSchool } from './WatchRow';

const SWIM: MovementSettings = {
  walkSpeed: 2,
  runSpeed: 6,
  turnRate: 1,
  acceleration: 2,
  climbSpeed: 1,
  modes: {},
};

describe('describeMember', () => {
  it('fills a cell a column with what the member is doing', () => {
    const world = new TestWorld();
    world.height = () => -20;
    world.depth = () => 20;
    const play = new Play({
      every: [10, 10],
      length: [20, 20],
      fed: 0,
      join: 0,
      joinRadius: 0,
      follows: {},
      followRadius: 10,
      speed: 3,
      leash: 30,
    });
    const system = new MovementSystem(
      SWIM,
      new WaterHabitat(
        { type: 'water', bedMargin: 1, surfaceMargin: 1 },
        world
      ),
      world,
      [play]
    );
    system.place(3, -4, 4, 0);
    system.homeX = 0;
    system.homeZ = 0;
    play.wait = 7;
    const row = describeMember(2, { movement: system }, new Vector3(3, -4, 14));
    expect(row.length).toBe(WATCH_COLUMNS.length);
    const cell = (name: string) => row[WATCH_COLUMNS.indexOf(name)];
    expect(cell('#')).toBe('2');
    expect(cell('mode')).toBe('-');
    expect(cell('play')).toBe('in 7s');
    expect(cell('depth')).toBe('4.0');
    expect(cell('home')).toBe('5');
    expect(cell('you')).toBe('10');
    expect(cell('stamina')).toBe('-');
  });

  it('shows its stamina when it has some', () => {
    const system = new MovementSystem(
      { ...SWIM, stamina: { easy: 2, sprint: 1, recover: 4 } },
      { swims: true, canBe: () => true },
      new TestWorld(),
      []
    );
    system.stamina = 0.42;
    const row = describeMember(0, { movement: system }, null);
    expect(row[WATCH_COLUMNS.indexOf('stamina')]).toBe('42%');
  });
});

describe('describeSchool', () => {
  it('sums up the school, its home and where it is from the player', () => {
    const sardine = SCHOOL_FISH_PRESETS.sardine;
    const world = new TestWorld();
    world.palette = ['ocean'];
    world.height = () => -8;
    world.depth = () => 8;
    world.shore = () => 100;
    const habitat = new WaterHabitat(sardine.habitat, world);
    const home = new HerdHome(0, 0, 0, 0, habitat, () => 0.5);
    const school = new School(
      sardine.steering,
      sardine.swim,
      0.2,
      habitat,
      world,
      home,
      30,
      3,
      () => 0.5
    );
    school.place();
    const lines = describeSchool(school, new Vector3(0, -4, 40));
    expect(lines[0]).toContain(`${school.count}/${school.capacity} alive`);
    expect(lines[1]).toContain('home drifts');
    expect(lines[3]).toMatch(/^middle 4\d m from you/);
  });
});
