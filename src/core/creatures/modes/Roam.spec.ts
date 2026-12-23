import { CREATURE_PRESETS } from '../CreaturePresets';
import { CreatureGroup } from '../CreatureGroup';
import { WaterHabitat } from '../Habitat';
import { MovementSystem } from '../MovementSystem';
import { TestWorld } from '../testWorld';
import { Leap } from '../actions/Leap';
import { TailSlap } from '../actions/TailSlap';
import { DEFAULT_ROAM_LAG, Roam } from './Roam';
import { Wander } from './Wander';

const TUNA = CREATURE_PRESETS.tuna;
const DT = 1 / 30;

function seeded(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function setup(
  count = 5,
  speed = 1,
  follow = false,
  maxSpeed?: number,
  rest = false
) {
  const world = new TestWorld();
  world.palette = ['ocean'];
  world.height = () => -20;
  world.depth = () => 20;
  world.shore = () => 200;
  const group = new CreatureGroup();
  group.speed = speed;
  const members: MovementSystem[] = [];
  for (let i = 0; i < count; i++) {
    const system = new MovementSystem(
      TUNA.movement,
      new WaterHabitat(TUNA.habitat[0] as never, world),
      world,
      [
        new Roam({ ...TUNA.movement.modes.roam!, follow, maxSpeed, rest }),
        new Wander(TUNA.movement.modes.wander!),
      ],
      null,
      seeded(i * 7919 + 13)
    );
    system.place((i % 3) * 4 - 4, -10, Math.floor(i / 3) * 4, i * 1.3);
    group.join(system);
    members.push(system);
  }
  // The home heads along +X.
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += DT) {
      group.homeX += group.speed * DT;
      for (const m of members) {
        m.homeX = group.homeX;
        m.homeZ = group.homeZ;
        m.update(DT);
      }
    }
  };
  return { group, members, run };
}

function alignment(members: MovementSystem[]): number {
  let x = 0;
  let z = 0;
  for (const m of members) {
    x += Math.sin(m.heading);
    z += Math.cos(m.heading);
  }
  return Math.hypot(x, z) / members.length;
}

describe('Roam', () => {
  it('takes over while the home moves, each member in its own time', () => {
    const { members, run } = setup();
    run(0.1);
    expect(members.some((m) => m.activeMode !== 'roam')).toBe(true);
    run(DEFAULT_ROAM_LAG);
    for (const m of members) expect(m.activeMode).toBe('roam');
  });

  it('leaves the creatures to wander while the home stays put', () => {
    const { members, run } = setup(5, 0);
    run(0.1);
    for (const m of members) expect(m.activeMode).toBe('wander');
  });

  it('does not roam alone', () => {
    const { members, run } = setup(1);
    run(0.1);
    expect(members[0].activeMode).toBe('wander');
  });

  it('turns the group to travel one way, with its home', () => {
    const { group, members, run } = setup();
    expect(alignment(members)).toBeLessThan(0.7);
    run(30);
    expect(alignment(members)).toBeGreaterThan(0.85);
    let x = 0;
    for (const m of members) x += m.x / members.length;
    expect(x).toBeGreaterThan(20);
    for (const m of members)
      expect(Math.hypot(m.x - group.homeX, m.z - group.homeZ)).toBeLessThan(
        25
      );
  });

  it('keeps group mates apart', () => {
    const { members, run } = setup();
    run(30);
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++)
        expect(
          Math.hypot(
            members[i].x - members[j].x,
            members[i].z - members[j].z
          )
        ).toBeGreaterThan(0.5);
  });

  it('swims about the group level, each at its own depth', () => {
    const { group, members, run } = setup();
    group.level = 0.6;
    run(DEFAULT_ROAM_LAG + 0.1);
    const levels = new Set<number>();
    for (const m of members) {
      expect(Math.abs(m.goalLevel - 0.6)).toBeLessThan(0.3);
      levels.add(Math.round(m.goalLevel * 1000));
    }
    expect(levels.size).toBe(members.length);
  });

  it('settles back to its level without the group bobbing as one', () => {
    const { members, run } = setup(9);
    run(20);
    for (const m of members) m.y += 2;
    run(30);
    let peak = 0;
    for (let t = 0; t < 10; t += 1) {
      run(1);
      let climb = 0;
      for (const m of members) climb += m.verticalSpeed / members.length;
      peak = Math.max(peak, Math.abs(climb));
    }
    expect(peak).toBeLessThan(0.05);
  });
});

describe('Roam with a long glide', () => {
  it('keeps up with a home moving faster than it cruises', () => {
    const orca = CREATURE_PRESETS['orca'];
    const world = new TestWorld();
    const group = new CreatureGroup();
    group.speed = orca.movement.cruiseSpeed! + 0.3;
    const members = [0, 1].map((i) => {
      const system = new MovementSystem(
        orca.movement,
        { swims: true, canBe: () => true },
        world,
        [new Roam(orca.movement.modes.roam!)],
        null,
        seeded(i + 5)
      );
      system.place(-i * 8, 0, 0, Math.PI / 2);
      group.join(system);
      return system;
    });
    for (let t = 0; t < 120; t += DT) {
      group.homeX += group.speed * DT;
      for (const m of members) {
        m.homeX = group.homeX;
        m.homeZ = group.homeZ;
        m.update(DT);
      }
    }
    const [lead] = members;
    const gap = Math.hypot(lead.x - group.homeX, lead.z - group.homeZ);
    expect(gap).toBeLessThan(orca.movement.modes.roam!.homeRadius + 5);
  });
});

describe('Roam following', () => {
  it('keeps each member behind the mate it follows', () => {
    const { members, run } = setup(3, 1.5, true);
    run(40);
    const spacing = TUNA.movement.modes.roam!.spacing;
    for (let i = 1; i < members.length; i++) {
      const m = members[i];
      const mate = members[(i - 1) >> 1];
      const ox = mate.x - m.x;
      const oz = mate.z - m.z;
      expect(Math.hypot(ox, oz)).toBeLessThan(spacing * 3);
      expect(
        ox * Math.sin(mate.heading) + oz * Math.cos(mate.heading)
      ).toBeGreaterThan(0);
    }
  });

  it('keeps up no faster than its top speed', () => {
    const { members, run } = setup(5, 1.5, true, 2);
    members[4].place(-60, -10, 30, 0);
    let fastest = 0;
    for (let t = 0; t < 20; t += DT) {
      run(DT);
      for (const m of members) fastest = Math.max(fastest, m.speed);
    }
    expect(fastest).toBeLessThanOrEqual(2.01);
  });

  it('turns after the mate it follows, not with it', () => {
    const { group, members, run } = setup(2, 1.5, true);
    run(30);
    const [lead, follower] = members;
    group.homeZ = lead.z + 60;
    const leadBefore = lead.heading;
    const followBefore = follower.heading;
    run(0.5);
    const turned = (a: number, b: number) =>
      Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    expect(turned(lead.heading, leadBefore)).toBeGreaterThan(
      turned(follower.heading, followBefore)
    );
  });

  it('leaps now and then on the way when its leap travels', () => {
    const { members, run } = setup(2, 3);
    const leaps = members.map((m) => {
      const leap = new Leap({
        speed: 10,
        angle: 0.85,
        depth: 5,
        travel: [5, 5],
      });
      m.leap = leap;
      m.length = 4;
      return leap;
    });
    let flights = 0;
    for (let t = 0; t < 30; t += 0.5) {
      run(0.5);
      if (leaps.some((l, i) => members[i].action === l && l.phase === 'air'))
        flights++;
    }
    expect(flights).toBeGreaterThan(0);
  });

  it('keeps together round a resting home with rest, and lets go without', () => {
    const together = setup(5, 0, true, undefined, true);
    together.run(60);
    for (const m of together.members) {
      expect(m.activeMode).toBe('roam');
      expect(Math.hypot(m.x, m.z)).toBeLessThan(
        TUNA.movement.modes.roam!.homeRadius * 2
      );
    }

    const apart = setup(5, 0, true);
    apart.run(1);
    for (const m of apart.members) expect(m.activeMode).toBe('wander');
  });

  it('by a rest chance, keeps together at some rests and wanders at others, its group agreeing', () => {
    const modes = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const { group, members, run } = setup(4, 0, false, undefined, true);
      for (const m of members) (m.modes[0] as Roam).settings.rest = 0.5;
      group.homeX = i * 37.3;
      group.homeZ = i * -11.7;
      run(1);
      const active = new Set(members.map((m) => m.activeMode));
      expect(active.size).toBe(1);
      modes.add(members[0].activeMode!);
    }
    expect(modes).toEqual(new Set(['roam', 'wander']));
  });

  it('with mill, swims a ring round a resting home, all the same way round and out of step', () => {
    const { members, run } = setup(8, 0, false, undefined, true);
    const ring = TUNA.movement.modes.roam!.mill!;
    run(60);
    const before = members.map((m) => Math.atan2(m.x, m.z));
    run(1);
    const turns = new Set<number>();
    let x = 0;
    let z = 0;
    members.forEach((m, i) => {
      const distance = Math.hypot(m.x, m.z);
      expect(distance).toBeGreaterThan(ring * 0.4);
      expect(distance).toBeLessThan(ring * 1.8);
      const turned = Math.atan2(m.x, m.z) - before[i];
      turns.add(Math.sign(Math.atan2(Math.sin(turned), Math.cos(turned))));
      x += Math.sin(m.heading);
      z += Math.cos(m.heading);
    });
    expect(turns.size).toBe(1);
    expect(Math.hypot(x, z) / members.length).toBeLessThan(0.85);
  });

  it('slaps its tail now and then by its slap every', () => {
    const { members, run } = setup(2, 0, true, undefined, true);
    const slaps = members.map((m) => {
      const slap = new TailSlap({ slaps: [1, 1], depth: 0.6, every: [5, 5] });
      m.tailSlap = slap;
      m.length = 4;
      return slap;
    });
    let slapping = 0;
    for (let t = 0; t < 30; t += 0.5) {
      run(0.5);
      if (slaps.some((s, i) => members[i].action === s)) slapping++;
    }
    expect(slapping).toBeGreaterThan(0);
  });
});
