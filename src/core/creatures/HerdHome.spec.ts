import { Habitat, LandHabitat } from './Habitat';
import { DRIFT_TURN, FOLLOW_SPEED, HerdHome } from './HerdHome';
import { TestWorld } from './testWorld';

function setup(speed = 1) {
  const world = new TestWorld();
  const habitat = new LandHabitat(
    { type: 'land', waterDepth: { from: 0.3, to: 0.2 } },
    world
  );
  let seed = 1;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const home = new HerdHome(0, 0, 0, speed, habitat, random);
  return { world, home };
}

function run(home: HerdHome, seconds: number, dt = 0.1) {
  for (let t = 0; t < seconds; t += dt) home.update(dt);
}

describe('HerdHome', () => {
  it('stays at its origin with no drift', () => {
    const { home } = setup(0);
    run(home, 10);
    expect(home.x).toBe(0);
    expect(home.z).toBe(0);
  });

  it('drifts at its speed', () => {
    const { home } = setup(0.5);
    home.update(1);
    expect(Math.hypot(home.x, home.z)).toBeCloseTo(0.5);
  });

  it('goes as far as the habitat allows', () => {
    const { home } = setup(2);
    for (let i = 0; i < 5000; i++) home.update(0.1);
    expect(Math.hypot(home.x, home.z)).toBeGreaterThan(100);
  });

  it('follows a point at its follow speed, stopping on it', () => {
    const { home } = setup(1);
    home.follow(100, 0, 1);
    expect(home.x).toBeCloseTo(FOLLOW_SPEED);
    home.follow(FOLLOW_SPEED + 1, 0, 1);
    expect(home.x).toBeCloseTo(FOLLOW_SPEED + 1);
  });

  it('keeps to its habitat as it follows on land', () => {
    const habitat: Habitat = {
      canBe: (x) => x < 10,
      canPass: () => true,
    };
    const home = new HerdHome(0, 0, 0, 1, habitat);
    for (let i = 0; i < 10; i++) home.follow(30, 0, 1);
    expect(home.x).toBeLessThan(10);
  });

  it("follows a swimmer's hunt out of its habitat, then heads back", () => {
    const habitat: Habitat = {
      swims: true,
      canBe: (x) => x < 10,
      canPass: (x) => x < 25,
    };
    const home = new HerdHome(0, 0, 0, 2, habitat);
    for (let i = 0; i < 10; i++) home.follow(30, 0, 1);
    expect(home.x).toBeGreaterThan(20);
    expect(home.x).toBeLessThan(25);
    for (let i = 0; i < 20; i++) home.update(1);
    expect(home.x).toBeLessThan(10);
    const x = home.x;
    home.update(1);
    expect(home.x).not.toBe(x);
  });

  it('rests, then travels, by turns', () => {
    const { home } = setup(1);
    home.cycle = { settle: [5, 5], travel: [3, 3] };
    home.update(0.1);
    expect(home.resting).toBe(true);
    expect(home.moving).toBe(false);
    run(home, 4.5);
    expect(Math.hypot(home.x, home.z)).toBe(0);
    run(home, 1.5);
    expect(home.moving).toBe(true);
    run(home, 1.5);
    expect(Math.hypot(home.x, home.z)).toBeGreaterThan(1.5);
    run(home, 1);
    expect(home.resting).toBe(true);
  });

  it('joins its cycle at a random point, resting or travelling', () => {
    const { home } = setup(1);
    home.cycle = { settle: [10, 20], travel: [10, 20] };
    let resting = 0;
    let travelling = 0;
    for (let i = 0; i < 200; i++) {
      home.joinCycle();
      if (home.resting) resting++;
      else travelling++;
      expect(home.timer).toBeGreaterThanOrEqual(0);
      expect(home.timer).toBeLessThanOrEqual(20);
    }
    expect(resting).toBeGreaterThan(50);
    expect(travelling).toBeGreaterThan(50);
  });

  it('moves straight away when it joins its cycle travelling', () => {
    const { home } = setup(1);
    home.cycle = { settle: [10, 10], travel: [10, 10] };
    do home.joinCycle();
    while (home.resting || home.timer < 1);
    home.update(0.5);
    expect(home.moving).toBe(true);
    expect(Math.hypot(home.x, home.z)).toBeGreaterThan(0.4);
  });

  it('ends a rest and travels away when disturbed', () => {
    const { home } = setup(1);
    home.cycle = { settle: [60, 60], travel: [10, 10] };
    home.update(0.1);
    expect(home.resting).toBe(true);
    home.disturb(-5, 0);
    expect(home.resting).toBe(false);
    expect(home.timer).toBe(10);
    home.update(1);
    expect(home.x).toBeGreaterThan(0.5);
  });

  it('turns away from a threat while travelling, keeping its timer', () => {
    const { home } = setup(1);
    home.cycle = { settle: [1, 1], travel: [30, 30] };
    run(home, 2);
    expect(home.moving).toBe(true);
    const timer = home.timer;
    home.disturb(0, 10);
    expect(home.timer).toBe(timer);
    expect(Math.cos(home.heading)).toBeLessThan(-0.99);
  });

  it('moves clear of a near threat when disturbed', () => {
    const { home } = setup(1);
    home.disturb(-5, 0, 30);
    expect(home.x).toBeCloseTo(25);
    expect(home.z).toBeCloseTo(0);
  });

  it('stays where it is when the threat is already far enough', () => {
    const { home } = setup(1);
    home.disturb(-40, 0, 30);
    expect(home.x).toBe(0);
    expect(home.z).toBe(0);
  });

  it('moves only as far clear as the habitat allows', () => {
    const { world, home } = setup(1);
    world.depth = (x) => (x > 12 ? 2 : 0);
    home.disturb(-5, 0, 30);
    expect(home.x).toBeGreaterThan(0);
    expect(home.x).toBeLessThanOrEqual(12);
  });

  it('stays put when disturbed with no drift', () => {
    const { home } = setup(0);
    home.disturb(5, 5);
    home.update(1);
    expect(home.x).toBe(0);
    expect(home.z).toBe(0);
  });

  it('wanders alike at any update rate', () => {
    const spread = (dt: number) => {
      let sum = 0;
      for (let trial = 0; trial < 200; trial++) {
        const habitat = new LandHabitat({ type: 'land' }, new TestWorld());
        const home = new HerdHome(0, 0, 0, 0.1, habitat, Math.random);
        for (let t = 0; t < 20; t += dt) home.update(dt);
        sum += home.heading * home.heading;
      }
      return sum / 200;
    };
    const perFrame = spread(1 / 60);
    const perCheck = spread(0.5);
    expect(perCheck / perFrame).toBeGreaterThan(0.6);
    expect(perCheck / perFrame).toBeLessThan(1.6);
  });

  it('does not drift into the water', () => {
    const { world, home } = setup(2);
    world.depth = (x) => (x > 5 ? 2 : 0);
    home.heading = Math.PI / 2;
    for (let i = 0; i < 2000; i++) {
      home.update(0.1);
      expect(home.x).toBeLessThanOrEqual(5);
    }
  });

  it('turns away from the edge of its habitat over a few seconds', () => {
    const { world, home } = setup(2);
    world.depth = (x) => (x > 5 ? 2 : 0);
    home.heading = Math.PI / 2;
    const dt = 0.1;
    let largest = 0;
    let turned = 0;
    for (let i = 0; i < 200; i++) {
      const before = home.heading;
      home.update(dt);
      const step = Math.abs(
        Math.atan2(
          Math.sin(home.heading - before),
          Math.cos(home.heading - before)
        )
      );
      largest = Math.max(largest, step);
      turned += step;
    }
    expect(turned).toBeGreaterThan(Math.PI / 2);
    expect(largest).toBeLessThan(DRIFT_TURN * Math.sqrt(dt) + 0.01);
  });
});
