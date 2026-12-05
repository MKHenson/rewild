import { MovementSettings, PlaySettings } from '../CreaturePresets';
import { CreatureGroup } from '../CreatureGroup';
import { WaterHabitat } from '../Habitat';
import { BodyAction, MovementSystem } from '../MovementSystem';
import { TestPrey, TestWorld } from '../testWorld';
import { Hunt } from './Hunt';
import { PLAY_ANSWER, Play } from './Play';
import { WORLD_DAMAGE } from '../Health';

const PLAY: PlaySettings = {
  every: [10, 10],
  length: [30, 30],
  fed: 0.4,
  join: 1,
  joinRadius: 40,
  follows: { diver: 1 },
  followRadius: 30,
  speed: 5,
  leash: 30,
};
const SWIM: MovementSettings = {
  walkSpeed: 2,
  runSpeed: 8,
  turnRate: 2,
  acceleration: 4,
  climbSpeed: 1.5,
  pitch: 0.45,
  modes: {},
};
const DT = 0.05;

/** Counts its starts and ends at once. */
class CountedAction implements BodyAction {
  starts = 0;
  start(): boolean {
    this.starts++;
    return true;
  }
  update(): boolean {
    return false;
  }
}

function setup(count = 1, random = () => 0.3) {
  const world = new TestWorld();
  world.height = () => -20;
  world.depth = () => 20;
  const group = new CreatureGroup();
  const members = Array.from({ length: count }, (_, i) => {
    const play = new Play(PLAY);
    const hunt = new Hunt(
      {
        prey: {},
        radius: 10,
        release: 30,
        standoff: 4,
        speed: 2,
        runTime: 3,
        runs: 2,
        rest: [600, 600],
        meals: {},
        digest: 100000,
        eagerness: 0,
      },
      { meaning: 'bite', reach: 1, damage: 1, hitAt: 0.2, cooldown: 1 },
      WORLD_DAMAGE
    );
    const system = new MovementSystem(
      SWIM,
      new WaterHabitat(
        {
          type: 'water',
          bedMargin: 1,
          surfaceMargin: 1,
          swim: { from: 'surface', band: [1, 10] },
        },
        world
      ),
      world,
      [hunt, play],
      null,
      random
    );
    system.length = 5;
    system.place(i * 6, -5, 0, 0);
    group.join(system);
    hunt.fullness = 1;
    return { system, play, hunt };
  });
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += DT)
      for (const { system } of members) system.update(DT);
  };
  return { world, members, run };
}

describe('Play', () => {
  it('plays a bout once its wait is up, then waits again', () => {
    const { members, run } = setup();
    const [{ system, play }] = members;
    run(PLAY.every[1] * 0.3 - 1);
    expect(play.playing).toBe(false);
    run(1.5);
    expect(play.playing).toBe(true);
    expect(system.activeMode).toBe('play');
    run(PLAY.length[1]);
    expect(play.playing).toBe(false);
    expect(system.activeMode).toBeNull();
  });

  it('does not play hungry, hunting or hurt', () => {
    const hungry = setup();
    hungry.members[0].hunt.fullness = 0.2;
    hungry.run(20);
    expect(hungry.members[0].play.playing).toBe(false);

    const { members, run } = setup();
    const [{ system, play }] = members;
    run(4);
    expect(play.playing).toBe(true);
    system.alarm(0, 0, 0, 2);
    run(DT);
    expect(play.playing).toBe(false);
  });

  it('calls the group mates near it, who join a moment later', () => {
    const { members, run } = setup(3);
    const [leader, near, far] = members;
    far.system.place(200, -5, 0, 0);
    near.play.wait = far.play.wait = 1000;
    run(PLAY.every[1] * 0.3 + 0.1);
    expect(leader.play.playing).toBe(true);
    expect(near.play.playing).toBe(false);
    run(PLAY_ANSWER[1]);
    expect(near.play.playing).toBe(true);
    expect(near.system.activeMode).toBe('play');
    expect(far.play.playing).toBe(false);
  });

  it('leaps, slaps and follows by turns', () => {
    const { world, members, run } = setup(2, seededRandom());
    const leap = new CountedAction();
    const slap = new CountedAction();
    for (const { system } of members) {
      system.leap = leap as never;
      system.tailSlap = slap as never;
    }
    world.prey.add(new TestPrey('diver', [[0, -3, 15]], 100));
    let followed = 0;
    let followedPrey = false;
    for (let t = 0; t < 60; t += DT) {
      run(DT);
      const { play } = members[0];
      if (play.turn === 'follow') {
        followed++;
        if (play.prey) followedPrey = true;
      }
    }
    expect(leap.starts).toBeGreaterThan(0);
    expect(slap.starts).toBeGreaterThan(0);
    expect(followed).toBeGreaterThan(0);
    expect(followedPrey).toBe(true);
  });

  it('swims back once past its leash, then plays on', () => {
    const { members, run } = setup();
    const [{ system, play }] = members;
    run(4);
    expect(play.playing).toBe(true);
    system.homeX = 60;
    run(DT);
    expect(play.turn).toBe('return');
    let closest = Infinity;
    for (let t = 0; t < 20 && play.turn === 'return'; t += DT) {
      run(DT);
      closest = Math.min(closest, Math.abs(system.x - 60));
    }
    expect(play.turn).not.toBe('return');
    expect(closest).toBeLessThan(PLAY.leash * 0.5);
  });

  it('keeps alongside what it follows', () => {
    const { members } = setup(2);
    const [a, b] = members;
    b.system.place(20, -5, 0, 0);
    a.play.wait = 0;
    b.play.wait = 1000;
    a.system.update(DT);
    expect(a.system.activeMode).toBe('play');
    a.play.bout = 60;
    a.play.mate = b.system;
    a.play.prey = null;
    a.play.turn = 'follow';
    a.play.timer = 60;
    for (let t = 0; t < 20; t += DT) a.system.update(DT);
    const gap = Math.hypot(a.system.x - b.system.x, a.system.z - b.system.z);
    expect(gap).toBeLessThan(10);
    expect(gap).toBeGreaterThan(2);
  });
});

function seededRandom() {
  let seed = 1234;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}
