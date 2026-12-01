import { sightToColumn } from './PlayerTargets';

// An eye 1.6 m up at the origin, looking along -z and down at `drop` per metre.
function sight(drop: number, px: number, pz: number, height = 0.7) {
  const length = Math.hypot(1, drop);
  return sightToColumn(
    0,
    1.6,
    0,
    0,
    -drop / length,
    -1 / length,
    2.5,
    px,
    0,
    pz,
    height
  );
}

describe('sightToColumn', () => {
  it('meets a column the view passes through, short of the ground behind it', () => {
    // Looking at the flower's head, 1.2 m ahead: the view meets the ground
    // about 1.8 m out, past the plant.
    const { miss, along } = sight(0.9 / 1.2, 0, -1.2);
    expect(miss).toBeLessThan(0.01);
    expect(along).toBeGreaterThan(1.4);
    expect(along).toBeLessThan(1.6);
  });

  it('measures how far to the side the view passes', () => {
    expect(sight(0.75, 0.15, -1.2).miss).toBeCloseTo(0.15, 2);
  });

  it('passes above the top of a column', () => {
    // Looking level, 1.6 m up, over a 0.7 m plant: it passes 0.9 m above.
    expect(sight(0, 0, -1.5).miss).toBeCloseTo(0.9, 2);
  });

  it('meets the base of a column straight below', () => {
    const { miss } = sightToColumn(0, 1.6, 0, 0, -1, 0, 2.5, 0, 0, 0, 0.7);
    expect(miss).toBeCloseTo(0, 5);
  });

  it('finds no column past the end of the sight', () => {
    expect(sight(0, 0, -4).miss).toBeGreaterThan(1);
  });
});
