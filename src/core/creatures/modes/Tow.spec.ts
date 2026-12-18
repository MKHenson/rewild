import { Vector3 } from 'rewild-common';
import { MovementSettings, TowSettings } from '../CreaturePresets';
import { WaterHabitat } from '../Habitat';
import { MovementSystem } from '../MovementSystem';
import { TestAnimator, TestHeldPrey, TestWorld } from '../testWorld';
import { TOW_TOUCH_GRACE, Tow } from './Tow';
import { Wander } from './Wander';

const TOW: TowSettings = {
  hold: -3.2,
  drop: -1,
  side: 0.6,
  grip: 1.2,
  skim: 0.6,
  speed: 1.2,
  diveSpeed: 1.8,
  calm: [10, 10],
  dive: [6, 6],
  cooldown: 30,
};
const SWIM: MovementSettings = {
  walkSpeed: 1,
  runSpeed: 3,
  turnRate: 0.4,
  acceleration: 1,
  cruiseSpeed: 0.8,
  climbSpeed: 0.8,
  pitch: 0.3,
  body: { nose: 2.8, tail: 8.6, radius: 1 },
  touch: { gap: 0.3, time: [5, 5] },
  modes: {},
};
const DT = 1 / 30;

function setup() {
  const world = new TestWorld();
  world.height = () => -30;
  world.depth = () => 30;
  world.shore = () => 100;
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 2.5,
      surfaceMargin: 0.6,
      swim: { from: 'surface', band: [0.6, 20] },
    },
    world
  );
  const tow = new Tow(TOW);
  const system = new MovementSystem(
    SWIM,
    habitat,
    world,
    [tow, new Wander({ radius: 20, wait: [0, 0], actions: [] })],
    new TestAnimator(),
    () => 0.5
  );
  system.length = 10;
  system.place(0, -3, 0, 0);
  const rider = new TestHeldPrey('player', [[0, -2, -3]]);
  world.player = rider.members[0];
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      rider.follow();
    }
  };
  return { world, tow, system, rider, run };
}

describe('Tow', () => {
  it('carries whoever holds on calmly at its skim depth, at its hold', () => {
    const { tow, system, rider, run } = setup();

    expect(tow.take(system, rider)).toBe(true);
    run(5);

    expect(system.activeMode).toBe('tow');
    expect(rider.captor).toBe(tow);
    expect(system.y).toBeCloseTo(-TOW.skim, 0);
    const hold = tow.holdAt(system, new Vector3());
    expect(rider.members[0].distanceTo(hold)).toBeCloseTo(0);
    expect(rider.members[0].y).toBeGreaterThan(system.y);
  });

  it('dives after its calm, then shakes them off and cools', () => {
    const { tow, system, rider, run } = setup();
    tow.take(system, rider);
    run(TOW.calm[0] + 1);
    expect(tow.phase).toBe('dive');

    run(TOW.dive[0]);

    expect(rider.captor).toBeNull();
    expect(system.y).toBeLessThan(-TOW.skim - 2);
    expect(tow.cooling).toBeGreaterThan(0);
    expect(tow.canTake(system)).toBe(false);
  });

  it('lets them go whenever they let go, without taking fright at them', () => {
    const { tow, system, rider, run } = setup();
    tow.take(system, rider);
    run(3);

    rider.letGo(0, tow);
    run(1);

    expect(system.activeMode).not.toBe('tow');
    expect(tow.holder).toBeNull();
    expect(system.alarmTime).toBe(0);
  });

  it('lets go on a fright', () => {
    const { tow, system, rider, run } = setup();
    tow.take(system, rider);
    run(3);

    system.alarm(0, -10, 0, 5);
    run(DT * 2);

    expect(rider.captor).toBeNull();
    expect(system.activeMode).not.toBe('tow');
  });

  it('is not taken while frightened', () => {
    const { tow, system, rider } = setup();
    system.alarm(0, -10, 0, 5);

    expect(tow.take(system, rider)).toBe(false);
  });
});

describe('touch', () => {
  it('takes fright at a player who touches its body, not one near it', () => {
    const { world, system, run } = setup();
    world.player = new Vector3(0, -3, 0).add(new Vector3(3, 0, 0));
    run(DT);
    expect(system.alarmTime).toBe(0);

    world.player = new Vector3(system.x + 1.2, system.y, system.z - 4);
    run(DT);
    expect(system.alarmTime).toBeGreaterThan(4);
  });

  it('ignores a touch for a grace after a tow', () => {
    const { world, system, run } = setup();
    system.untouched = TOW_TOUCH_GRACE;
    world.player = new Vector3(system.x, system.y, system.z);
    run(1);
    expect(system.alarmTime).toBe(0);
  });
});
