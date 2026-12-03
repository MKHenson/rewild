import { Vector3 } from 'rewild-common';
import { PreyField } from '../../creatures/Prey';
import { TestPrey } from '../../creatures/testWorld';
import { createSpearHit, spearHit } from './SpearHit';

const ORIGIN = new Vector3(0, 0, 0);
const AHEAD = new Vector3(0, 0, -2);

describe('spearHit', () => {
  it('meets the member nearest the start of the stroke', () => {
    const field = new PreyField();
    const fish = new TestPrey('fish', [
      [0, 0, -2],
      [0, 0, -1],
      [0, 0, -5],
    ]);
    field.add(fish);
    const out = createSpearHit();
    expect(spearHit(field, ORIGIN, new Vector3(0, 0, -3), 0.1, out)).toBe(true);
    expect(out.prey).toBe(fish);
    expect(out.index).toBe(1);
  });

  it('misses a member past its reach and body', () => {
    const field = new PreyField();
    field.add(new TestPrey('fish', [[0.3, 0, -1]]));
    const out = createSpearHit();
    expect(spearHit(field, ORIGIN, AHEAD, 0.1, out)).toBe(false);
  });

  it('counts the body radius', () => {
    const field = new PreyField();
    const shark = Object.assign(new TestPrey('shark', [[0.3, 0, -1]]), {
      radius: 0.25,
    });
    field.add(shark);
    const out = createSpearHit();
    expect(spearHit(field, ORIGIN, AHEAD, 0.1, out)).toBe(true);
  });

  it('lets prey that tests its body refuse a stroke inside its radius', () => {
    const field = new PreyField();
    const crab = Object.assign(new TestPrey('crab', [[0, 0, -1]]), {
      radius: 1,
      hit: (): number => -1,
    });
    field.add(crab);
    const out = createSpearHit();
    expect(spearHit(field, ORIGIN, AHEAD, 0.1, out)).toBe(false);
    crab.hit = () => 0.4;
    expect(spearHit(field, ORIGIN, AHEAD, 0.1, out)).toBe(true);
    expect(out.along).toBe(0.4);
  });

  it('never meets the player', () => {
    const field = new PreyField();
    field.add(new TestPrey('player', [[0, 0, -1]]));
    const out = createSpearHit();
    expect(spearHit(field, ORIGIN, AHEAD, 0.1, out)).toBe(false);
  });
});
