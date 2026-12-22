import {
  HURT_APPETITE,
  PreyField,
  closestMember,
  createPreySample,
  keenness,
} from './Prey';
import { TestPrey } from './testWorld';

describe('PreyField', () => {
  it('finds the nearest prey of the kinds it wants, within the reach', () => {
    const field = new PreyField();
    field.add(new TestPrey('fish', [[8, 0, 0]]));
    field.add(new TestPrey('rock', [[1, 0, 0]]));
    field.add(new TestPrey('fish', [[3, 0, 0]]));
    const out = createPreySample();
    expect(field.nearest(0, 0, 0, { fish: 1 }, 10, out)).toBe(true);
    expect(out.x).toBe(3);
    expect(field.nearest(0, 0, 0, { fish: 1 }, 2, out)).toBe(false);
    expect(field.nearest(0, 0, 0, { bird: 1 }, 10, out)).toBe(false);
  });

  it('scales the reach by appetite', () => {
    const field = new PreyField();
    const player = new TestPrey('player', [[6, 0, 0]]);
    const fish = new TestPrey('fish', [[8, 0, 0]]);
    field.add(player);
    field.add(fish);
    const out = createPreySample();
    field.nearest(0, 0, 0, { player: 0.5, fish: 1 }, 10, out);
    expect(out.prey).toBe(fish);
    expect(field.nearest(0, 0, 0, { player: 0.5 }, 10, out)).toBe(false);
    expect(field.nearest(0, 0, 0, { player: 0.5 }, 13, out)).toBe(true);
  });

  it('wants hurt prey more, by HURT_APPETITE', () => {
    const field = new PreyField();
    const fresh = new TestPrey('fish', [[4, 0, 0]]);
    const hurt = Object.assign(new TestPrey('fish', [[8, 0, 0]]), {
      hurt: () => 0.5,
    });
    field.add(fresh);
    field.add(hurt);
    const out = createPreySample();
    field.nearest(0, 0, 0, { fish: 1 }, 10, out);
    expect(out.prey).toBe(hurt);
    expect(keenness(hurt, { fish: 1 }, null)).toBeCloseTo(
      1 + HURT_APPETITE * 0.5
    );
    expect(keenness(hurt, { bird: 1 }, null)).toBe(0);
  });

  it('measures a group to its middle', () => {
    const field = new PreyField();
    field.add(
      new TestPrey('school', [
        [4, 0, 0],
        [16, 0, 0],
      ])
    );
    const out = createPreySample();
    expect(field.nearest(0, 0, 0, { school: 1 }, 11, out)).toBe(true);
    expect(out.x).toBe(10);
    expect(out.distance).toBe(10);
  });

  it('skips prey outside the range, empty prey, and removed prey', () => {
    const field = new PreyField();
    const near = new TestPrey('fish', [[2, 0, 0]]);
    field.add(near);
    field.add(new TestPrey('fish', []));
    const out = createPreySample();
    const range = { canBe: (x: number) => x > 5 };
    expect(field.nearest(0, 0, 0, { fish: 1 }, 10, out, range)).toBe(false);
    field.remove(near);
    expect(field.nearest(0, 0, 0, { fish: 1 }, 10, out)).toBe(false);
  });
});

describe('closestMember', () => {
  it('finds the member nearest a point', () => {
    const prey = new TestPrey('school', [
      [5, 0, 0],
      [1, 0, 1],
      [-4, 0, 0],
    ]);
    const out = createPreySample();
    expect(closestMember(prey, 0, 0, 0, out)).toBe(true);
    expect(out.index).toBe(1);
    expect(out.distance).toBeCloseTo(Math.SQRT2);
    expect(closestMember(new TestPrey('school', []), 0, 0, 0, out)).toBe(false);
  });
});
