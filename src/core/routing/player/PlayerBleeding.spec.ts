import {
  BLEED_BELOW,
  BLEED_EVERY_FAST,
  BLEED_EVERY_SLOW,
  PlayerBleeding,
  bleedShare,
} from './PlayerBleeding';

function clouds(health: number, seconds: number): number[] {
  const bleeding = new PlayerBleeding();
  const out: number[] = [];
  for (let t = 0; t < seconds; t += 0.05) {
    const size = bleeding.update(0.05, health, true);
    if (size > 0) out.push(size);
  }
  return out;
}

describe('bleedShare', () => {
  it('runs from 0 under BLEED_BELOW to 1 at no health', () => {
    expect(bleedShare(BLEED_BELOW)).toBe(0);
    expect(bleedShare(0)).toBe(1);
    expect(bleedShare(1)).toBe(0);
  });
});

describe('PlayerBleeding', () => {
  it('does not bleed out of the water or near full health', () => {
    const bleeding = new PlayerBleeding();
    expect(bleeding.update(0.05, 0.2, false)).toBe(0);
    expect(clouds(0.95, 10)).toEqual([]);
  });

  it('bleeds more often and more the lower its health', () => {
    const light = clouds(0.8, 10);
    const heavy = clouds(0.1, 10);
    expect(light.length).toBeGreaterThan(0);
    expect(light.length).toBeLessThanOrEqual(10 / BLEED_EVERY_SLOW + 1);
    expect(heavy.length).toBeGreaterThan(light.length * 4);
    expect(heavy.length).toBeLessThanOrEqual(10 / BLEED_EVERY_FAST + 1);
    expect(heavy[0]).toBeGreaterThan(light[0]);
  });
});
