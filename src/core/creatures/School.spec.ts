import { Vector3 } from 'rewild-common';
import { WaterHabitat } from './Habitat';
import { HerdHome } from './HerdHome';
import {
  FAR_STEER_INTERVAL,
  NEAR_STEER_DISTANCE,
  NEAR_STEER_INTERVAL,
  STEER_LOD_DISTANCE,
  School,
  steerInterval,
} from './School';
import { SCHOOL_FISH_PRESETS } from './SchoolFishPresets';
import { GAIT_ESCAPE } from './SwimGaits';
import { ThreatField } from './Threats';
import { TestWorld } from './testWorld';

const SARDINE = SCHOOL_FISH_PRESETS.sardine;

function seeded(seed = 1) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function setup(size = 60, drift = 0, steering = SARDINE.steering) {
  const world = new TestWorld();
  world.palette = ['ocean'];
  world.height = () => -8;
  world.depth = (x) => (x < 30 ? 8 : 0);
  world.shore = () => 100;
  const habitat = new WaterHabitat(SARDINE.habitat, world);
  const random = seeded();
  const home = new HerdHome(0, 0, 0, drift, habitat, random);
  const school = new School(
    steering,
    SARDINE.swim,
    0.2,
    habitat,
    world,
    home,
    size,
    3,
    random
  );
  return { world, school, home };
}

function run(school: School, seconds: number, dt = 1 / 30) {
  for (let t = 0; t < seconds; t += dt) school.update(dt);
}

function nearestGaps(school: School): number[] {
  const gaps: number[] = [];
  for (let i = 0; i < school.count; i++) {
    let best = Infinity;
    for (let j = 0; j < school.count; j++) {
      if (i === j) continue;
      best = Math.min(
        best,
        Math.hypot(
          school.px[i] - school.px[j],
          school.py[i] - school.py[j],
          school.pz[i] - school.pz[j]
        )
      );
    }
    gaps.push(best);
  }
  return gaps;
}

describe('School', () => {
  it('waits for the water at its home to load', () => {
    const { world, school } = setup();
    world.height = () => null;
    run(school, 1);
    expect(school.state).toBe('waiting');
    expect(school.count).toBe(0);
    world.height = () => -8;
    school.update(1 / 30);
    expect(school.count).toBe(60);
  });

  it('spawns every member inside its spread and swim band', () => {
    const { school } = setup();
    school.update(1 / 30);
    for (let i = 0; i < school.count; i++) {
      expect(Math.hypot(school.px[i], school.pz[i])).toBeLessThan(3.1);
      expect(school.py[i]).toBeGreaterThanOrEqual(-8 + 0.5);
      expect(school.py[i]).toBeLessThanOrEqual(-0.5);
    }
  });

  it('keeps its members in the water and their band', () => {
    const { school } = setup(80, 1);
    for (let step = 0; step < 450; step++) {
      school.update(1 / 30);
      for (let i = 0; i < school.count; i++) {
        expect(school.px[i]).toBeLessThan(30);
        expect(school.py[i]).toBeGreaterThanOrEqual(-7.5 - 1e-6);
        expect(school.py[i]).toBeLessThanOrEqual(-0.5 + 1e-6);
      }
    }
  });

  it('keeps members apart', () => {
    const { school } = setup(80);
    run(school, 10);
    const gaps = nearestGaps(school);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    expect(Math.min(...gaps)).toBeGreaterThan(0.05);
    expect(mean).toBeGreaterThan(SARDINE.steering.spacing * 0.5);
  });

  it('swims as one, heading the same way', () => {
    const { school } = setup(80);
    run(school, 15);
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < school.count; i++) {
      const speed = Math.hypot(school.vx[i], school.vz[i]);
      sx += school.vx[i] / speed;
      sz += school.vz[i] / speed;
    }
    expect(Math.hypot(sx, sz) / school.count).toBeGreaterThan(0.8);
  });

  it('stays together near its home', () => {
    const { school } = setup(80);
    run(school, 30);
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < school.count; i++) {
      cx += school.px[i];
      cz += school.pz[i];
    }
    expect(
      Math.hypot(cx / school.count, cz / school.count)
    ).toBeLessThan(SARDINE.steering.homeRadius * 2);
  });

  it('parts round the player', () => {
    const { world, school } = setup(80);
    run(school, 5);
    const centre = new Vector3();
    for (let i = 0; i < school.count; i++)
      centre.x += school.px[i] / school.count;
    for (let i = 0; i < school.count; i++)
      centre.y += school.py[i] / school.count;
    for (let i = 0; i < school.count; i++)
      centre.z += school.pz[i] / school.count;
    world.player = centre;
    run(school, 0.2);
    expect(school.state).toBe('evade');
    run(school, 3);
    const gaps: number[] = [];
    for (let i = 0; i < school.count; i++)
      gaps.push(
        Math.hypot(
          school.px[i] - centre.x,
          school.py[i] - centre.y,
          school.pz[i] - centre.z
        )
      );
    expect(Math.min(...gaps)).toBeGreaterThan(1);
  });

  it('beats its tails at their own phases', () => {
    const { school } = setup(20);
    run(school, 2);
    const phases = new Set<number>();
    for (let i = 0; i < school.count; i++)
      phases.add(Math.round(school.gaits.phase[i] * 100));
    expect(phases.size).toBeGreaterThan(10);
    for (let i = 0; i < school.count; i++)
      expect(school.gaits.amplitude[i]).toBeGreaterThan(0);
  });

  it('snaps members into an escape as they first feel a threat', () => {
    const { world, school } = setup(40);
    run(school, 3);
    world.player = new Vector3(school.px[0], school.py[0], school.pz[0]);
    school.update(1 / 30);
    let escaping = 0;
    for (let i = 0; i < school.count; i++)
      if (school.gaits.gait[i] === GAIT_ESCAPE) escaping++;
    expect(escaping).toBe(school.threatened);
    expect(escaping).toBeGreaterThan(0);
  });

  it('flees a threat by its fright, and ignores one too far for it', () => {
    const { world, school } = setup(40);
    run(school, 3);
    const threats = new ThreatField();
    world.threats = threats;
    let edge = 0;
    for (let i = 1; i < school.count; i++)
      if (school.pz[i] < school.pz[edge]) edge = i;
    const at = new Vector3(
      school.px[edge],
      school.py[edge],
      school.pz[edge] - 6
    );
    let fright = 1;
    threats.add({
      get fright() {
        return fright;
      },
      position: (out) => {
        out.copy(at);
        return true;
      },
    });
    run(school, 0.2);
    expect(school.state).toBe('cruise');
    fright = 3;
    run(school, 0.2);
    expect(school.state).toBe('evade');
  });

  it('moves as one point while far and unseen, then settles', () => {
    const { school } = setup(40, 1);
    run(school, 1);
    const x = school.px[5];
    const z = school.pz[5];
    const homeX = school.home.x;
    const homeZ = school.home.z;
    for (let t = 0; t < 2; t += 1 / 30) school.update(1 / 30, false);
    expect(school.asPoint).toBe(true);
    expect(school.px[5]).toBe(x);
    expect(school.pz[5]).toBe(z);
    expect(school.offsetX).toBeCloseTo(school.home.x - homeX, 5);
    expect(school.offsetZ).toBeCloseTo(school.home.z - homeZ, 5);
    const offsetX = school.offsetX;
    school.settle();
    expect(school.px[5]).toBeCloseTo(x + offsetX, 5);
    expect(school.offsetX).toBe(0);
  });

  it('steers less often with distance from the player', () => {
    expect(steerInterval(0)).toBe(NEAR_STEER_INTERVAL);
    expect(steerInterval(NEAR_STEER_DISTANCE)).toBe(NEAR_STEER_INTERVAL);
    const mid = steerInterval((NEAR_STEER_DISTANCE + STEER_LOD_DISTANCE) / 2);
    expect(mid).toBeGreaterThan(NEAR_STEER_INTERVAL);
    expect(mid).toBeLessThan(FAR_STEER_INTERVAL);
    expect(steerInterval(STEER_LOD_DISTANCE)).toBe(FAR_STEER_INTERVAL);
    expect(steerInterval(Infinity)).toBe(FAR_STEER_INTERVAL);
  });

  it('spreads steering so each member steers once an interval', () => {
    const { world, school } = setup(60);
    world.player = new Vector3(0, -4, 0);
    run(school, 1, 1 / 120);
    expect(school.interval).toBe(NEAR_STEER_INTERVAL);
    let steered = 0;
    const frames = Math.round(NEAR_STEER_INTERVAL * 120) * 10;
    for (let f = 0; f < frames; f++) {
      school.update(1 / 120);
      expect(school.steered).toBeLessThan(school.count);
      steered += school.steered;
    }
    expect(steered).toBeGreaterThanOrEqual(school.count * 10 - 1);
    expect(steered).toBeLessThanOrEqual(school.count * 10 + 1);
  });

  it('steers at the far rate while unseen', () => {
    const { world, school } = setup(60);
    world.player = new Vector3(0, -4, 0);
    run(school, 1);
    school.update(1 / 30, false);
    expect(school.asPoint).toBe(false);
    expect(school.interval).toBe(FAR_STEER_INTERVAL);
  });

  it('keeps steering the survivors as members die mid sweep', () => {
    const { world, school } = setup(60);
    world.player = new Vector3(0, -4, 0);
    run(school, 1, 1 / 120);
    for (let f = 0; f < 240; f++) {
      if (f % 10 === 0 && school.count > 1)
        school.kill(Math.floor(school.count / 2));
      school.update(1 / 120);
    }
    expect(school.count).toBe(36);
    for (let i = 0; i < school.count; i++) {
      expect(Number.isFinite(school.px[i])).toBe(true);
      expect(Number.isFinite(school.vx[i])).toBe(true);
    }
    expect(school.threatened).toBeGreaterThanOrEqual(0);
    expect(school.threatened).toBeLessThanOrEqual(school.count);
  });

  it('swims member by member while unseen but near the player', () => {
    const { world, school } = setup(40);
    run(school, 1);
    world.player = new Vector3(20, -4, 20);
    const x = school.px[5];
    school.update(1 / 30, false);
    expect(school.asPoint).toBe(false);
    expect(school.px[5]).not.toBe(x);
  });

  it('moves its home on, away from the threat, as it takes fright', () => {
    const { world, school, home } = setup(60, 0.5, {
      ...SARDINE.steering,
      spookGroup: true,
    });
    home.cycle = { settle: [100, 100], travel: [20, 20] };
    home.resting = true;
    home.timer = 100;
    run(school, 1);
    expect(home.resting).toBe(true);
    world.player = new Vector3(school.px[0] - 1, school.py[0], school.pz[0]);
    run(school, 0.5);
    expect(home.resting).toBe(false);
    const awayX = home.x - world.player.x;
    const awayZ = home.z - world.player.z;
    const along =
      (Math.sin(home.heading) * awayX + Math.cos(home.heading) * awayZ) /
      Math.hypot(awayX, awayZ);
    expect(along).toBeGreaterThan(0.9);
  });

  it('draws a school split in two back together as its home travels', () => {
    const { world, school, home } = setup(60, SARDINE.drift);
    home.cycle = { settle: [0, 0], travel: [1000, 1000] };
    home.resting = false;
    home.timer = 1000;
    world.player = new Vector3(0, -5, 0);
    const spread = () => {
      let mx = 0;
      let mz = 0;
      for (let i = 0; i < school.count; i++) {
        mx += school.px[i];
        mz += school.pz[i];
      }
      mx /= school.count;
      mz /= school.count;
      let far = 0;
      for (let i = 0; i < school.count; i++)
        if (Math.hypot(school.px[i] - mx, school.pz[i] - mz) > 4) far++;
      return far;
    };
    const follow = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 30) {
        world.player!.set(home.x + 15, -5, home.z);
        school.update(1 / 30);
      }
    };
    follow(3);
    const ax = Math.cos(home.heading);
    const az = -Math.sin(home.heading);
    for (let i = 0; i < school.count; i++) {
      const side = i % 2 ? 4 : -4;
      school.px[i] += ax * side;
      school.pz[i] += az * side;
    }
    let worst = 0;
    for (let k = 0; k < 6; k++) {
      follow(2.5);
      worst = Math.max(worst, spread());
    }
    expect(worst).toBeLessThan(3);
  });

  it('keeps its home as members dodge, without spookGroup', () => {
    const { world, school, home } = setup(60, 0.5, {
      ...SARDINE.steering,
      startle: undefined,
    });
    home.cycle = { settle: [100, 100], travel: [20, 20] };
    home.resting = true;
    home.timer = 100;
    run(school, 1);
    const { x, z } = home;
    world.player = new Vector3(school.px[0] - 1, school.py[0], school.pz[0]);
    run(school, 0.5);
    expect(school.state).toBe('evade');
    expect(home.resting).toBe(true);
    expect(home.x).toBe(x);
    expect(home.z).toBe(z);
  });

  it('brings a member stranded on dry ground back toward home', () => {
    const { school } = setup(10);
    run(school, 1);
    school.px[0] = 40;
    school.pz[0] = 0;
    run(school, 10);
    expect(school.px[0]).toBeLessThan(30);
  });

  it('spawns no members where its home has no water', () => {
    const { world, school } = setup();
    world.depth = () => 0;
    school.update(1 / 30);
    expect(school.count).toBe(0);
    expect(() => run(school, 1)).not.toThrow();
  });

  it('loses a killed member, the last taking its place, and keeps steering', () => {
    const { school } = setup(10);
    run(school, 1);
    const x = school.px[9];
    const phase = school.gaits.phase[9];
    school.kill(3);
    expect(school.count).toBe(9);
    expect(school.px[3]).toBe(x);
    expect(school.gaits.phase[3]).toBe(phase);
    school.kill(8);
    expect(school.count).toBe(8);
    school.kill(20);
    expect(school.count).toBe(8);
    expect(() => run(school, 1)).not.toThrow();
  });

  it('slows down while its home rests, and stays one shoal', () => {
    const { school, home } = setup(150, 0.5);
    home.cycle = { settle: [100, 100], travel: [20, 20] };
    home.resting = true;
    home.timer = 100;
    run(school, 20);
    let speed = 0;
    for (let i = 0; i < school.count; i++)
      speed += Math.hypot(school.vx[i], school.vz[i]) / school.count;
    expect(speed).toBeLessThan(SARDINE.steering.restSpeed! * 1.3);
    expect(Math.max(...nearestGaps(school))).toBeLessThan(2);
  });

  it('gives each member its own pace', () => {
    const { school } = setup(60, 0.5);
    run(school, 10);
    const speeds = new Set<number>();
    for (let i = 0; i < school.count; i++)
      speeds.add(Math.round(Math.hypot(school.vx[i], school.vz[i]) * 20));
    expect(speeds.size).toBeGreaterThan(4);
  });

  function frightenedBeyondReach(fearWave?: number): number {
    const steering = {
      ...SARDINE.steering,
      threatRadius: 1.5,
      fearWave,
      startle: undefined,
    };
    const { world, school } = setup(120, 0, steering);
    run(school, 3);
    let edge = 0;
    for (let i = 1; i < school.count; i++)
      if (school.pz[i] < school.pz[edge]) edge = i;
    const at = new Vector3(
      school.px[edge],
      school.py[edge],
      school.pz[edge] - 0.5
    );
    world.player = at;
    const escaped = new Set<number>();
    for (let t = 0; t < 0.5; t += 1 / 30) {
      school.update(1 / 30);
      for (let i = 0; i < school.count; i++) {
        const d = Math.hypot(
          school.px[i] - at.x,
          school.py[i] - at.y,
          school.pz[i] - at.z
        );
        if (
          d > steering.threatRadius + 1 &&
          school.gaits.gait[i] === GAIT_ESCAPE
        )
          escaped.add(i);
      }
    }
    return escaped.size;
  }

  it('passes a fright across the school past the reach of the threat', () => {
    expect(frightenedBeyondReach(0.8)).toBeGreaterThan(10);
    expect(frightenedBeyondReach()).toBe(0);
  });

  it('balls up under a long hunt where it is, holds there, then spreads out', () => {
    const { world, school, home } = setup(60, 0.5);
    home.cycle = { settle: [0, 0], travel: [1000, 1000] };
    home.resting = false;
    home.timer = 1000;
    run(school, 3);
    const threats = new ThreatField();
    world.threats = threats;
    const at = new Vector3();
    threats.add({
      fright: 1,
      position: (out) => {
        out.copy(at);
        return true;
      },
    });
    const ball = SARDINE.steering.ball!;
    const mean = () => {
      let x = 0;
      let z = 0;
      for (let i = 0; i < school.count; i++) {
        x += school.px[i] / school.count;
        z += school.pz[i] / school.count;
      }
      return [x, z];
    };
    let t = 0;
    for (; !school.balled && t < ball.pressure + 2; t += 1 / 30) {
      at.set(school.px[0] - 1, school.py[0], school.pz[0]);
      school.update(1 / 30);
    }
    expect(school.balled).toBe(true);
    const [bx, bz] = mean();
    const { x, z } = home;
    for (let k = 0; k < 300; k++) {
      at.set(school.px[k % school.count] - 1, school.py[0], school.pz[0]);
      school.update(1 / 30);
    }
    expect(home.x).toBe(x);
    expect(home.z).toBe(z);
    const [mx, mz] = mean();
    expect(Math.hypot(mx - bx, mz - bz)).toBeLessThan(6);
    world.threats = null;
    run(school, ball.hold + 1);
    expect(school.balled).toBe(false);
  });

  it('opens a hole round a threat inside its ball', () => {
    const { world, school } = setup(100);
    world.player = new Vector3(0, -2, 12);
    run(school, 3);
    const threats = new ThreatField();
    world.threats = threats;
    const at = new Vector3();
    threats.add({
      fright: 1,
      position: (out) => {
        out.copy(at);
        return true;
      },
    });
    for (let t = 0; !school.balled && t < 10; t += 1 / 30) {
      at.set(school.px[0] - 1, school.py[0], school.pz[0]);
      school.update(1 / 30);
    }
    expect(school.balled).toBe(true);
    school.middle(at);
    run(school, 2);
    let nearest = Infinity;
    for (let i = 0; i < school.count; i++)
      nearest = Math.min(
        nearest,
        Math.hypot(
          school.px[i] - at.x,
          school.py[i] - at.y,
          school.pz[i] - at.z
        )
      );
    expect(nearest).toBeGreaterThan(SARDINE.steering.threatRadius * 0.4);
    expect(school.balled).toBe(true);
  });

  it('does not ball up from a brief fright', () => {
    const { world, school } = setup(60);
    run(school, 1);
    world.player = new Vector3(school.px[0] - 1, school.py[0], school.pz[0]);
    run(school, 1);
    world.player = null;
    run(school, 3);
    expect(school.balled).toBe(false);
    expect(school.pressure).toBeLessThan(SARDINE.steering.ball!.pressure);
  });

  it('stops when its last member is killed', () => {
    const { school } = setup(2);
    run(school, 0.1);
    school.kill(0);
    school.kill(0);
    expect(school.count).toBe(0);
    expect(() => run(school, 1)).not.toThrow();
  });

  it('lets a still player closer than a moving one', () => {
    const { startle, threatRadius } = SARDINE.steering;
    const still = threatRadius * startle!.still;
    const near = (gap: number, speed: number) => {
      const { world, school } = setup(1);
      run(school, 1);
      const at = new Vector3(school.px[0] - gap, school.py[0], school.pz[0]);
      world.player = at.clone();
      for (let t = 0; t < 0.5; t += 1 / 30) {
        at.x += speed / 30;
        world.player.copy(at);
        school.update(1 / 30);
        if (school.state === 'evade') return true;
      }
      return false;
    };
    expect(near(still * 2, 0)).toBe(false);
    expect(near(still * 0.5, 0)).toBe(true);
    expect(near(threatRadius * 0.9, startle!.speed * 1.5)).toBe(true);
  });

  it('fears a predator from its whole reach, however still', () => {
    const { world, school } = setup(1);
    run(school, 1);
    world.threats = new ThreatField();
    world.threats.add({
      fright: 1,
      position: (out) => {
        out.set(school.px[0] - 3, school.py[0], school.pz[0]);
        return true;
      },
    });
    run(school, 0.2);
    expect(school.state).toBe('evade');
  });

  it('still finds a predator behind a still player', () => {
    const { world, school } = setup(1);
    run(school, 1);
    const threats = new ThreatField();
    world.threats = threats;
    const player = new Vector3(school.px[0] - 2, school.py[0], school.pz[0]);
    threats.add({
      fright: 1,
      player: true,
      position: (out) => {
        out.copy(player);
        return true;
      },
    });
    run(school, 0.5);
    expect(school.state).toBe('cruise');
    threats.add({
      fright: 1,
      position: (out) => {
        out.set(player.x - 1, player.y, player.z);
        return true;
      },
    });
    run(school, 0.2);
    expect(school.state).toBe('evade');
  });

  it('ramps the player fright from still to full with speed', () => {
    const { school } = setup(1);
    const { startle } = SARDINE.steering;
    expect(school.playerFright(0)).toBe(startle!.still);
    expect(school.playerFright(startle!.speed)).toBe(1);
    expect(school.playerFright(startle!.speed / 2)).toBeGreaterThan(
      startle!.still
    );
  });

  it('gives the middle of its members, wherever its home is', () => {
    const { school, home } = setup(40);
    run(school, 1);
    for (let i = 0; i < school.count; i++) school.px[i] += 12;
    run(school, 0.2);
    let x = 0;
    for (let i = 0; i < school.count; i++) x += school.px[i] / school.count;
    const out = new Vector3();
    expect(school.middle(out)).toBe(true);
    expect(out.x).toBeCloseTo(x, 0);
    expect(Math.abs(out.x - home.x)).toBeGreaterThan(8);
  });

  it('finds its member nearest a point within reach', () => {
    const { school } = setup(20);
    run(school, 1);
    const out = new Vector3();
    const i = school.nearestMember(0, -4, 0, 50, out);
    expect(i).toBeGreaterThanOrEqual(0);
    const best = Math.hypot(school.px[i], school.py[i] + 4, school.pz[i]);
    for (let j = 0; j < school.count; j++)
      expect(
        Math.hypot(school.px[j], school.py[j] + 4, school.pz[j])
      ).toBeGreaterThanOrEqual(best);
    expect(out.x).toBe(school.px[i]);
    expect(school.nearestMember(0, -4, 0, best * 0.99, out)).toBe(-1);
    expect(school.nearestMember(500, -4, 0, 10, out)).toBe(-1);
  });

  it('follows a chase in place of its drift, at the chase speed', () => {
    const { school, home } = setup(30, 1);
    run(school, 1);
    school.chase = true;
    school.chaseX = 12;
    school.chaseY = -2;
    school.chaseZ = 0;
    school.chaseSpeed = 2;
    run(school, 10);
    expect(home.x).toBeCloseTo(12);
    expect(home.z).toBeCloseTo(0);
    expect(school.homeY).toBeCloseTo(-2);
    let speed = 0;
    for (let i = 0; i < school.count; i++)
      speed += Math.hypot(school.vx[i], school.vz[i]);
    expect(speed / school.count).toBeGreaterThan(1.5);
  });
});
