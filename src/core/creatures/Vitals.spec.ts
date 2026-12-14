import { Vector3 } from 'rewild-common';
import { CreaturePreset } from './CreaturePresets';
import { WaterHabitat } from './Habitat';
import { DamageSource, WORLD_DAMAGE } from './Health';
import { MovementSystem } from './MovementSystem';
import { Hunt } from './modes/Hunt';
import { Seek } from './modes/Seek';
import { BODY_FLAIL, BODY_LIMP, BODY_STILL, BODY_SWIM } from './SwimGaits';
import { TestPrey, TestSounds, TestWorld } from './testWorld';
import {
  BODY_FAR,
  FLOAT_DEPTH,
  BLEED_PACE,
  HURT_ACTION,
  HURT_FLEE,
  HURT_SLOW,
  hurtPace,
  LIE_CLEARANCE,
  LIE_LIFT,
  Vitals,
  VitalsAnimator,
} from './Vitals';

const DT = 1 / 30;
const LENGTH = 0.5;
/** Radians a body sways at most. */
const SWAY = 0.12;
const LIFT = LIE_LIFT * LENGTH + LIE_CLEARANCE;

const FISH: CreaturePreset = {
  driver: 'swim',
  movement: {
    walkSpeed: 1,
    runSpeed: 3,
    turnRate: 4,
    acceleration: 4,
    climbSpeed: 1,
    modes: { evade: { radius: 3, release: 6 } },
  },
  habitat: [{ type: 'water', bedMargin: 0.1, surfaceMargin: 0.1 }],
  health: 20,
  stranded: { act: 'flail', damage: 10 },
  death: { drift: 'float', despawn: 30 },
};

class Animator implements VitalsAnimator {
  calls: string[] = [];
  play(meaning: string, loop?: boolean) {
    this.calls.push(`play ${meaning}${loop ? ' loop' : ''}`);
    return true;
  }
  stop(meaning: string) {
    this.calls.push(`stop ${meaning}`);
  }
  playToEnd(meaning: string) {
    this.calls.push(`end ${meaning}`);
    return meaning === 'death';
  }
  hold() {
    this.calls.push('hold');
  }
  release() {
    this.calls.push('release');
  }
}

function setup(
  preset: CreaturePreset = FISH,
  hunts = false,
  band?: [number, number]
) {
  const world = new TestWorld();
  world.height = () => -2;
  world.depth = (x) => (x < 10 ? 2 : 0);
  const habitat = new WaterHabitat(
    {
      type: 'water',
      bedMargin: 0.1,
      surfaceMargin: 0.1,
      swim: band && { from: 'surface', band },
    },
    world
  );
  const seek = new Seek('evade', preset.movement.modes.evade!, true);
  const hunt = hunts
    ? new Hunt(
        {
          prey: {},
          radius: 10,
          release: 30,
          standoff: 4,
          speed: 2,
          runTime: 3,
          runs: 2,
          rest: [60, 60],
          meals: {},
          digest: 1000,
          eagerness: 0,
        },
        { meaning: 'bite', reach: 0.5, damage: 5, hitAt: 0.2, cooldown: 1 },
        WORLD_DAMAGE
      )
    : null;
  const movement = new MovementSystem(
    preset.movement,
    habitat,
    world,
    hunt ? [seek, hunt] : [seek],
    null,
    () => 0.5
  );
  const animator = new Animator();
  const vitals = new Vitals(preset, movement, LENGTH, animator, () => 0.9);
  movement.place(0, -1, 0, 0);
  vitals.reset();
  const run = (seconds: number) => {
    for (let t = 0; t < seconds - 1e-9; t += DT) {
      movement.update(DT);
      vitals.update(DT);
    }
  };
  return { world, movement, vitals, animator, run };
}

const atOrigin: DamageSource = {
  kind: 'player',
  position: (out: Vector3) => {
    out.set(0, -1, -1);
    return true;
  },
};

describe('Vitals', () => {
  it('starts at the preset health and swims', () => {
    const { vitals, run } = setup();
    run(0.5);

    expect(vitals.health.value).toBe(20);
    expect(vitals.body).toBe(BODY_SWIM);
    expect(vitals.dead).toBe(false);
  });

  it('flees from what hurt it', () => {
    const { vitals, movement, run } = setup();
    vitals.damage(5, atOrigin);
    run(DT);

    expect(vitals.health.value).toBe(15);
    expect(vitals.health.lastSource).toBe(atOrigin);
    expect(movement.activeMode).toBe('evade');
    expect(movement.alarmZ).toBe(-1);

    run(HURT_FLEE + 0.1);
    expect(movement.alarmTime).toBe(0);
  });

  describe('turning on what hurt it', () => {
    const diver = new TestPrey('player', [[0, -1, -1]], 100);
    const fromDiver: DamageSource = { ...atOrigin, prey: diver };
    const turns = (chance: number, against = ['player']): CreaturePreset => ({
      ...FISH,
      retaliate: { chance, below: 0.3, against },
    });

    it('hunts it by chance in place of fleeing', () => {
      const { vitals, movement, run } = setup(turns(1), true);
      movement.alarm(0, -1, -1, HURT_FLEE);
      vitals.damage(5, fromDiver);
      run(DT);
      expect(movement.activeMode).toBe('hunt');
      expect(movement.alarmTime).toBe(0);
    });

    it('flees when the odds go against it', () => {
      const { vitals, movement, run } = setup(turns(0.5), true);
      vitals.damage(5, fromDiver);
      run(DT);
      expect(movement.activeMode).toBe('evade');
    });

    it('flees once badly hurt', () => {
      const { vitals, movement, run } = setup(turns(1), true);
      vitals.damage(15, fromDiver);
      run(DT);
      expect(movement.activeMode).toBe('evade');
    });

    it('flees from kinds it does not turn on, or with no hunt', () => {
      const other = setup(turns(1, ['shark']), true);
      other.vitals.damage(5, fromDiver);
      other.run(DT);
      expect(other.movement.activeMode).toBe('evade');

      const unarmed = setup(turns(1));
      unarmed.vitals.damage(5, fromDiver);
      unarmed.run(DT);
      expect(unarmed.movement.activeMode).toBe('evade');
    });
  });

  it('plays its hurt action as a blow lands, not when the world hurts it or the blow kills', () => {
    const { vitals, animator } = setup();
    vitals.damage(5, WORLD_DAMAGE);
    expect(animator.calls).not.toContain(`play ${HURT_ACTION}`);
    vitals.damage(5, atOrigin);
    expect(animator.calls).toContain(`play ${HURT_ACTION}`);
    animator.calls.length = 0;
    vitals.damage(100, atOrigin);
    expect(animator.calls).not.toContain(`play ${HURT_ACTION}`);
  });

  it('does not flee from the world', () => {
    const { vitals, movement, run } = setup();
    vitals.damage(5, WORLD_DAMAGE);
    run(DT);

    expect(movement.activeMode).toBe(null);
  });

  it('flails on its side out of the water and dies', () => {
    const { vitals, movement, run } = setup();
    movement.x = 20;
    run(1);

    expect(movement.stranded).toBe(true);
    expect(movement.y).toBeCloseTo(-2 + LIFT);
    expect(vitals.body).toBe(BODY_FLAIL);
    expect(Math.abs(movement.lie)).toBeGreaterThan(1.2);
    expect(vitals.health.value).toBeCloseTo(10, 0);

    run(1.1);
    expect(vitals.dead).toBe(true);
    expect(vitals.body).toBe(BODY_LIMP);

    run(3);
    expect(Math.abs(movement.lie)).toBeCloseTo(Math.PI / 2, 1);
    expect(movement.y).toBeCloseTo(-2 + LIFT);
  });

  it('holds its pose when the preset says so, and lets go back in the water', () => {
    const { vitals, movement, animator, run } = setup({
      ...FISH,
      driver: 'clips',
      stranded: { act: 'pose', damage: 0 },
    });
    movement.x = 20;
    run(0.5);

    expect(vitals.body).toBe(BODY_STILL);
    expect(movement.lie).toBe(0);
    expect(animator.calls).toContain('hold');

    movement.x = 0;
    movement.y = -1;
    run(DT);
    expect(animator.calls[animator.calls.length - 1]).toBe('release');
  });

  it('plays a clip while stranded when the preset says so', () => {
    const { movement, animator, run } = setup({
      ...FISH,
      stranded: { act: 'clip', clip: 'gasp', damage: 0 },
    });
    movement.x = 20;
    run(0.2);
    expect(animator.calls).toContain('play gasp loop');

    movement.x = 0;
    movement.y = -1;
    run(DT);
    expect(animator.calls).toContain('stop gasp');
  });

  it('rolls belly up and floats to the surface when it dies in the water', () => {
    const { vitals, movement, animator, run } = setup();
    vitals.damage(100, atOrigin);

    expect(vitals.dead).toBe(true);
    expect(movement.dead).toBe(true);
    expect(animator.calls).toContain('hold');

    run(10);
    expect(Math.abs(movement.lie)).toBeCloseTo(Math.PI, 0);
    expect(movement.y).toBeCloseTo(-FLOAT_DEPTH, 1);
  });

  it('rides the waves near the player once afloat', () => {
    const { world, vitals, movement, run } = setup();
    world.player = new Vector3(0, 0, 0);
    let swell = 0;
    world.wave = () => swell;
    vitals.damage(100, atOrigin);
    run(10);
    expect(world.probes).toContain(true);
    let worst = 0;
    for (let t = 0; t < 4; t += DT) {
      swell = Math.sin(t * 2) * 1.2;
      run(DT);
      worst = Math.max(worst, Math.abs(movement.y - (swell - FLOAT_DEPTH)));
    }
    expect(worst).toBeLessThan(0.3);
  });

  it('lets go of its probe away from the player and once removed', () => {
    const { world, vitals, run } = setup();
    world.player = new Vector3(0, 0, 0);
    vitals.damage(100, atOrigin);
    run(1);
    expect(world.probes).toContain(true);
    world.player = new Vector3(500, 0, 0);
    run(DT);
    expect(world.probes).not.toContain(true);
    world.player = new Vector3(0, 0, 0);
    run(DT);
    vitals.release();
    expect(world.probes).not.toContain(true);
  });

  it('plays its death clip to the end instead of holding its pose', () => {
    const { vitals, animator } = setup({
      ...FISH,
      death: { drift: 'sink', despawn: 30, clip: 'death' },
    });
    vitals.damage(100, atOrigin);

    expect(animator.calls).toContain('end death');
    expect(animator.calls).not.toContain('hold');
  });

  it('holds its pose when it has no clip for its death', () => {
    const { vitals, animator } = setup({
      ...FISH,
      death: { drift: 'sink', despawn: 30, clip: 'missing' },
    });
    vitals.damage(100, atOrigin);

    expect(animator.calls.slice(-2)).toEqual(['end missing', 'hold']);
  });

  it('sinks to the bed when the preset says so', () => {
    const { vitals, movement, run } = setup({
      ...FISH,
      death: { drift: 'sink', despawn: 30 },
    });
    vitals.damage(100, atOrigin);
    run(10);

    expect(movement.y).toBeCloseTo(-1.9, 1);
  });

  it('sinks past the bottom of its swim band to the bed', () => {
    const { vitals, movement, run } = setup(
      { ...FISH, death: { drift: 'sink', despawn: 30 } },
      false,
      [0.1, 0.5]
    );
    vitals.damage(100, atOrigin);
    run(10);

    expect(movement.y).toBeCloseTo(-1.9, 1);
  });

  it('falls through the air to the water before it sinks', () => {
    const { vitals, movement, run } = setup({
      ...FISH,
      driver: 'clips',
      death: { drift: 'sink', despawn: 30 },
    });
    movement.y = 20;
    vitals.damage(100, atOrigin);
    run(2.5);

    expect(movement.y).toBeLessThan(0);
    run(10);
    expect(movement.y).toBeCloseTo(-1.9, 1);
  });

  it('splashes once as its body drops onto the water', () => {
    const { vitals, movement, run } = setup({
      ...FISH,
      driver: 'clips',
      death: { drift: 'sink', despawn: 30 },
    });
    const sounds = new TestSounds();
    movement.sounds = sounds;
    movement.length = 2;
    movement.y = 20;
    vitals.damage(100, atOrigin);
    run(12);

    const hits = sounds.named('hitWater');
    expect(hits.length).toBe(1);
    expect(hits[0][1]).toBe(0);
    expect(hits[0][3]).toBe(2);
    expect(hits[0][4]).toBeGreaterThan(15);
  });

  it('falls to the ground on land and holds its pose upright', () => {
    const { vitals, movement, animator, run } = setup({
      ...FISH,
      driver: 'clips',
    });
    movement.x = 20;
    movement.y = 5;
    vitals.damage(100, atOrigin);
    run(2);

    expect(movement.y).toBe(-2);
    expect(movement.lie).toBe(0);
    expect(animator.calls).toContain('hold');
  });

  it('stays dead and ignores more blows', () => {
    const { vitals, movement, run } = setup();
    vitals.damage(100, atOrigin);
    const x = movement.x;
    run(1);
    vitals.damage(5, atOrigin);

    expect(vitals.health.value).toBe(0);
    expect(movement.x).toBe(x);
    expect(movement.alarmTime).toBe(0);
  });

  it('lies on the ground by its preset lift', () => {
    const { movement, run } = setup({
      ...FISH,
      stranded: { act: 'flail', damage: 0, lift: 0.2 },
    });
    movement.x = 20;
    run(1);

    expect(movement.y).toBeCloseTo(-1.8);
  });

  it('stays where it died when the preset says so', () => {
    const { vitals, movement, run } = setup({
      ...FISH,
      death: { drift: 'stay', despawn: 30 },
    });
    vitals.damage(100, atOrigin);
    run(10);

    expect(movement.y).toBe(-1);
  });

  it('holds a clip creature upright as it dies', () => {
    const { vitals, movement, run } = setup({ ...FISH, driver: 'clips' });
    vitals.damage(100, atOrigin);
    run(5);

    expect(Math.abs(movement.lie)).toBeLessThan(SWAY + 1e-6);
    expect(vitals.body).toBe(BODY_LIMP);
  });

  it('is gone after its despawn time', () => {
    const { vitals, run } = setup();
    vitals.damage(100, atOrigin);
    run(29);
    expect(vitals.gone).toBe(false);
    run(1.1);
    expect(vitals.gone).toBe(true);
  });

  it('is gone at once when the player is far away', () => {
    const { world, vitals, run } = setup();
    vitals.damage(100, atOrigin);
    world.player = new Vector3(0, 0, 10);
    run(DT);
    expect(vitals.gone).toBe(false);

    world.player.set(0, 0, BODY_FAR + 1);
    run(DT);
    expect(vitals.gone).toBe(true);
  });

  it('comes back to life on reset', () => {
    const { vitals, movement, run } = setup();
    vitals.damage(100, atOrigin);
    run(2);
    movement.place(0, -1, 0, 0);
    vitals.reset();

    expect(vitals.dead).toBe(false);
    expect(vitals.health.value).toBe(20);
    expect(movement.lie).toBe(0);
    expect(vitals.gone).toBe(false);
  });
});

describe('hurtPace', () => {
  it('slows as health runs out, and more while bleeding', () => {
    expect(hurtPace(1, false)).toBe(1);
    expect(hurtPace(0.5, false)).toBeCloseTo(1 - HURT_SLOW / 2);
    expect(hurtPace(0.5, true)).toBeCloseTo((1 - HURT_SLOW / 2) * BLEED_PACE);
    expect(hurtPace(0, true)).toBeCloseTo((1 - HURT_SLOW) * BLEED_PACE);
  });

  it('gets a surge of stamina from a wound, by its preset', () => {
    const preset: CreaturePreset = {
      ...FISH,
      movement: {
        ...FISH.movement,
        stamina: { easy: 1, sprint: 2, recover: 10, surge: 0.5 },
      },
    };
    const { vitals, movement } = setup(preset);
    movement.stamina = 0.2;
    vitals.damage(1, atOrigin);
    expect(movement.stamina).toBeCloseTo(0.7);
    vitals.damage(1, WORLD_DAMAGE);
    expect(movement.stamina).toBeCloseTo(0.7);
  });
});
