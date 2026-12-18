import { FilterSettings, MovementSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { DamageSource } from '../Health';
import { MovementSystem } from '../MovementSystem';
import { TestAnimator, TestPrey, TestWorld } from '../testWorld';
import { FILTER_SCORE, Filter, MOUTH_CLOSE, MOUTH_OPEN } from './Filter';
import { Wander } from './Wander';

const FILTER: FilterSettings = {
  every: [40, 40],
  length: [60, 60],
  speed: 1,
  skim: 0.6,
  roam: 30,
  prey: { 'sardine-school': 1 },
  radius: 40,
  mouth: 2.7,
  drop: 0.3,
  gulp: 1.2,
  rate: 4,
  meal: 40,
};
const SWIM: MovementSettings = {
  walkSpeed: 1,
  runSpeed: 3,
  turnRate: 0.6,
  acceleration: 1,
  cruiseSpeed: 0.8,
  climbSpeed: 0.8,
  pitch: 0.3,
  modes: {},
};
const SOURCE: DamageSource = { kind: 'creature', position: () => false };
const DT = 1 / 30;

function seeded(seed = 11) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function setup(settings: FilterSettings = FILTER) {
  const world = new TestWorld();
  world.height = () => -20;
  world.depth = () => 20;
  world.shore = () => 100;
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 2.5,
      surfaceMargin: 0.6,
      swim: { from: 'surface', band: [0.6, 10] },
    },
    world
  );
  const filter = new Filter(settings, SOURCE);
  const animator = new TestAnimator();
  const system = new MovementSystem(
    SWIM,
    habitat,
    world,
    [filter, new Wander({ radius: 20, wait: [0, 0], actions: [] })],
    animator,
    seeded()
  );
  system.length = 10;
  system.place(0, -6, 0, 0);
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      each?.();
    }
  };
  return { world, filter, system, animator, run };
}

/** A tight school of `count` members round (x, y, z). */
function school(count: number, x: number, y: number, z: number): TestPrey {
  const points: number[][] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    points.push([x + Math.sin(angle) * 0.4, y, z + Math.cos(angle) * 0.4]);
  }
  return new TestPrey('sardine-school', points);
}

describe('Filter', () => {
  it('waits between bouts, then skims the surface with its mouth open', () => {
    const { filter, system, animator, run } = setup();
    run(1);
    expect(filter.feeding).toBe(false);

    filter.hurry();
    run(20);

    expect(system.activeMode).toBe('filter');
    expect(filter.score(system)).toBe(FILTER_SCORE);
    expect(system.y).toBeCloseTo(-FILTER.skim, 0);
    expect(animator.calls).toContain(`overlay ${MOUTH_OPEN} hold`);
  });

  it('swims through a school it feeds on and takes the members at its mouth', () => {
    const { world, filter, system, run } = setup();
    const prey = school(20, 0, -1.5, 20);
    world.prey.add(prey);
    filter.hurry();

    run(40);

    expect(filter.eaten).toBeGreaterThan(0);
    expect(prey.count).toBe(20 - filter.eaten);
    expect(system.z).toBeGreaterThan(10);
  });

  it('takes no more than its rate allows', () => {
    const { world, filter, run } = setup({ ...FILTER, rate: 1 });
    const prey = school(20, 0, -1.5, 8);
    world.prey.add(prey);
    filter.hurry();
    let since = -1;
    run(30, () => {
      if (since >= 0) since += DT;
      else if (filter.eaten > 0) since = 0;
    });

    expect(since).toBeGreaterThan(0);
    expect(filter.eaten).toBeLessThanOrEqual(1 + Math.ceil(since));
  });

  it('ignores schools it does not feed on', () => {
    const { world, filter, run } = setup();
    const prey = school(20, 0, -1.5, 8);
    Object.defineProperty(prey, 'kind', { value: 'mackerel-school' });
    world.prey.add(prey);
    filter.hurry();

    run(20);

    expect(filter.eaten).toBe(0);
    expect(prey.count).toBe(20);
  });

  it('ends its bout and shuts its mouth on a fright', () => {
    const { filter, system, animator, run } = setup();
    filter.hurry();
    run(20);
    expect(filter.mouthOpen).toBe(true);

    system.alarm(0, 0, -10, 5);
    run(DT * 2);

    expect(filter.feeding).toBe(false);
    expect(filter.mouthOpen).toBe(false);
    expect(animator.calls).toContain(`overlay ${MOUTH_CLOSE}`);
    expect(Number.isNaN(system.surfaceDepth)).toBe(true);
  });

  it('ends its bout once it has eaten its meal', () => {
    const { world, filter, run } = setup({
      ...FILTER,
      meal: 3,
      every: [100, 100],
    });
    const prey = school(20, 0, -1.5, 20);
    world.prey.add(prey);
    filter.hurry();

    run(50);

    expect(filter.feeding).toBe(false);
    expect(prey.count).toBe(17);
  });
});
