import { Vector3 } from 'rewild-common';
import { InspectSettings, MovementSettings } from '../CreaturePresets';
import { CreatureGroup } from '../CreatureGroup';
import { WaterHabitat } from '../Habitat';
import { MovementSystem } from '../MovementSystem';
import { SpyHop } from '../actions/SpyHop';
import { TestAnimator, TestWorld } from '../testWorld';
import { PLAYER_GAP } from '../MovementSystem';
import { groupCuriosity, Inspect, INSPECT_SCORE, MOUTH_EVERY } from './Inspect';
import { Wander } from './Wander';

const INSPECT: InspectSettings = {
  level: [0.4, 0.8],
  rise: 10,
  threshold: 0.6,
  after: 0.2,
  rest: [20, 20],
  radius: 40,
  still: 1,
  visit: [12, 12],
  circle: [10, 15],
  speed: 3,
};
const SWIM: MovementSettings = {
  walkSpeed: 3,
  runSpeed: 13,
  turnRate: 1,
  acceleration: 4,
  climbSpeed: 1.5,
  pitch: 0.45,
  modes: {},
};
const DT = 1 / 30;

function seeded(seed = 7) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function setup(
  settings: InspectSettings = INSPECT,
  depth: (x: number) => number = () => 20,
  youth = 0.5,
  swim: MovementSettings = SWIM
) {
  const world = new TestWorld();
  world.height = (x) => -depth(x);
  world.depth = (x) => depth(x);
  world.shore = () => 100;
  world.player = new Vector3(0, -2, 25);
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 2,
      surfaceMargin: 1,
      swim: { from: 'surface', band: [1, 10] },
      depth: { from: 5, to: 7 },
    },
    world
  );
  const inspect = new Inspect(settings, youth);
  const animator = new TestAnimator();
  const system = new MovementSystem(
    swim,
    habitat,
    world,
    [inspect, new Wander({ radius: 5, wait: [0, 0], actions: [] })],
    animator,
    seeded()
  );
  system.length = 6;
  system.place(0, -4, 0, 0);
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += DT) {
      system.update(DT);
      each?.();
    }
  };
  return { world, habitat, inspect, system, animator, run };
}

describe('Inspect', () => {
  it('grows curious while calm, up to its own level, and fright takes it all', () => {
    const { world, inspect, system, run } = setup(INSPECT, () => 20, 1);
    world.player = null;
    run(INSPECT.rise * 2);
    const [min, max] = INSPECT.level;
    expect(inspect.level).toBeGreaterThanOrEqual(min + (max - min) / 2);
    expect(inspect.curiosity).toBeCloseTo(inspect.level);
    system.alarm(0, 0, 0, 1);
    run(DT);
    expect(inspect.curiosity).toBe(0);
  });

  it('visits a still player near it once curious, not one on the move', () => {
    const { world, inspect, system, run } = setup();
    inspect.provoke();
    run(2, () => (world.player!.x += 0.1));
    expect(inspect.visiting).toBe(false);

    run(3);
    expect(inspect.visiting).toBe(true);
    expect(system.activeMode).toBe('inspect');
    expect(inspect.score(system)).toBe(INSPECT_SCORE);
  });

  it('does not visit a player far off, nor while it is not curious', () => {
    const far = setup();
    far.world.player!.set(0, -2, INSPECT.radius + 10);
    far.inspect.provoke();
    far.run(3);
    expect(far.inspect.visiting).toBe(false);

    const dull = setup({ ...INSPECT, level: [0.1, 0.2] });
    dull.run(INSPECT.rise * 2);
    expect(dull.inspect.visiting).toBe(false);
  });

  it('keeps near the player through a visit, then leaves less curious', () => {
    const { world, inspect, system, animator, run } = setup();
    inspect.provoke();
    const turns = new Set<string>();
    let nearest = Infinity;
    let farthest = 0;
    run(3);
    run(INSPECT.visit[0] - 1, () => {
      turns.add(inspect.turn);
      const p = world.player!;
      const d = Math.hypot(system.x - p.x, system.z - p.z);
      nearest = Math.min(nearest, d);
      if (inspect.turn !== 'approach') farthest = Math.max(farthest, d);
    });
    expect(turns.has('circle') || turns.has('hang')).toBe(true);
    expect(nearest).toBeLessThan(INSPECT.circle[0] + 1);
    expect(farthest).toBeLessThan(INSPECT.circle[1] + 5);

    run(2);
    expect(inspect.visiting).toBe(false);
    expect(inspect.curiosity).toBeLessThan(INSPECT.threshold);
    expect(animator.calls.filter((c) => c === 'play bite').length).toBeLessThan(
      4
    );
  });

  it('spy hops while the player is above the water', () => {
    const { world, inspect, system, run } = setup();
    system.spyHop = new SpyHop({ stand: [2, 2], pitch: 1.35 });
    world.player!.set(0, 0.5, 20);
    inspect.provoke();
    let hopped = false;
    run(INSPECT.visit[0] + 3, () => {
      if (system.action === system.spyHop) hopped = true;
    });
    expect(hopped).toBe(true);
  });

  function pod(curiosity: number[]) {
    const group = new CreatureGroup();
    const members = curiosity.map((c, i) => {
      const member = setup();
      member.system.place(i * 3, -4, 0, 0);
      group.join(member.system);
      member.inspect.curiosity = c;
      member.inspect.level = 1;
      return member;
    });
    const run = (seconds: number) => {
      for (let t = 0; t < seconds; t += DT)
        for (const { system } of members) system.update(DT);
    };
    return { group, members, run };
  }

  it('visits as a whole group once the group is curious enough', () => {
    const { group, members, run } = pod([0.9, 0.6, 0.5]);
    expect(groupCuriosity(group.members)).toBeGreaterThan(INSPECT.threshold);
    run(3);
    expect(members.every(({ inspect }) => inspect.visiting)).toBe(true);
  });

  it('does not visit while the group is not curious, however one is', () => {
    const { members, run } = pod([1, 0.1, 0.1]);
    for (const { inspect } of members) inspect.level = 0.1;
    members[0].inspect.level = 1;
    run(3);
    expect(members.some(({ inspect }) => inspect.visiting)).toBe(false);
  });

  it('rests after a visit before its curiosity rises again', () => {
    const { inspect, run } = setup();
    inspect.provoke();
    run(3 + INSPECT.visit[0] + 1);
    expect(inspect.visiting).toBe(false);
    const after = inspect.curiosity;
    expect(inspect.rest).toBeGreaterThan(0);
    run(INSPECT.rest[0] / 2);
    expect(inspect.curiosity).toBe(after);
    run(INSPECT.rest[0]);
    expect(inspect.curiosity).toBeGreaterThan(after);
  });

  describe('with a cruise speed and a body', () => {
    const BODY = { nose: 3, tail: 3, radius: 1 };
    const CRUISING: MovementSettings = {
      ...SWIM,
      cruiseSpeed: 2.5,
      glide: 3,
      body: BODY,
    };

    /** Metres from the player's eye to the side of the body. */
    function clearance(system: MovementSystem, p: Vector3): number {
      const flat = Math.cos(system.pitch);
      const ax = Math.sin(system.heading) * flat;
      const ay = Math.sin(system.pitch);
      const az = Math.cos(system.heading) * flat;
      const px = p.x - system.x;
      const py = p.y - system.y;
      const pz = p.z - system.z;
      const t = Math.max(
        -BODY.tail,
        Math.min(BODY.nose, px * ax + py * ay + pz * az)
      );
      return Math.hypot(px - ax * t, py - ay * t, pz - az * t) - BODY.radius;
    }

    it('keeps swimming through a visit without hover', () => {
      const long = { ...INSPECT, visit: [120, 120] as [number, number] };
      const { inspect, system, run } = setup(
        long,
        undefined,
        undefined,
        CRUISING
      );
      inspect.provoke();
      let slowest = Infinity;
      run(3);
      run(115, () => {
        expect(inspect.turn).not.toBe('watch');
        slowest = Math.min(slowest, system.speed);
      });
      expect(slowest).toBeGreaterThanOrEqual(2.4);
    });

    it('keeps its body clear of the player through a visit', () => {
      const long = { ...INSPECT, visit: [60, 60] as [number, number] };
      const { world, inspect, system, run } = setup(
        long,
        undefined,
        undefined,
        CRUISING
      );
      inspect.provoke();
      let nearest = Infinity;
      run(58, () => {
        nearest = Math.min(nearest, clearance(system, world.player!));
      });
      expect(nearest).toBeGreaterThan(PLAYER_GAP - 0.2);
    });

    it('stops still now and then to watch a player under the water', () => {
      const long = {
        ...INSPECT,
        hover: true,
        visit: [120, 120] as [number, number],
      };
      const { inspect, system, animator, run } = setup(
        long,
        undefined,
        undefined,
        CRUISING
      );
      inspect.provoke();
      let watched = 0;
      let slowest = Infinity;
      let bites = 0;
      run(118, () => {
        if (inspect.turn !== 'watch') return;
        watched += DT;
        if (inspect.timer < 1) slowest = Math.min(slowest, system.speed);
        if (animator.calls[animator.calls.length - 1] === 'play bite') {
          bites++;
          animator.calls.push('seen');
        }
      });
      expect(watched).toBeGreaterThan(5);
      expect(slowest).toBeLessThan(0.5);
      expect(bites).toBeGreaterThanOrEqual(watched / MOUTH_EVERY[1] - 1);
      expect(bites).toBeGreaterThan(0);
    });
  });
});
