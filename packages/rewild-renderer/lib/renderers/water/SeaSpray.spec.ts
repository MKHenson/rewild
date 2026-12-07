import {
  DEFAULT_SPRAY,
  UNKNOWN_GROUND,
  seaDepthAt,
  sprayShapeAt,
  spendImpact,
} from './SeaSpray';

describe('SeaSpray', () => {
  it('lets an impact through only while its own kind holds a whole one', () => {
    const budgets = [1.5, 0.9];
    expect(spendImpact(budgets, 0)).toBe(true);
    expect(spendImpact(budgets, 0)).toBe(false);
    expect(spendImpact(budgets, 1)).toBe(false);
    expect(spendImpact(budgets, 2)).toBe(false);
    expect(budgets[0]).toBeCloseTo(0.5, 6);
    expect(budgets[1]).toBeCloseTo(0.9, 6);
  });

  it('takes the moderate shape up to windiness 0.7 and the storm shape at 1', () => {
    expect(sprayShapeAt(DEFAULT_SPRAY, 0.5)).toEqual(DEFAULT_SPRAY.moderate);
    expect(sprayShapeAt(DEFAULT_SPRAY, 0.7)).toEqual(DEFAULT_SPRAY.moderate);
    expect(sprayShapeAt(DEFAULT_SPRAY, 1)).toEqual(DEFAULT_SPRAY.storm);
    const half = sprayShapeAt(DEFAULT_SPRAY, 0.85);
    expect(half.size).toBeCloseTo(
      (DEFAULT_SPRAY.moderate.size + DEFAULT_SPRAY.storm.size) / 2,
      9
    );
  });

  it('measures the sea from the sea level, none on land, unknown unloaded', () => {
    expect(seaDepthAt(0, -12)).toBe(12);
    expect(seaDepthAt(0, 3)).toBe(0);
    expect(seaDepthAt(0, null)).toBe(UNKNOWN_GROUND);
  });
});
