import { Bleeding } from './Bleeding';
import { BleedSettings } from './CreaturePresets';
import { DamageSource, WORLD_DAMAGE } from './Health';

const SETTINGS: BleedSettings = {
  effect: 'blood',
  size: 1,
  below: 0.5,
  every: [1, 1],
  trickle: 0.5,
};

const BITE: DamageSource = { kind: 'creature', position: () => false };

/** Clouds it bleeds over `seconds`. */
function clouds(
  bleeding: Bleeding,
  seconds: number,
  share: number,
  dead = false
): number {
  let count = 0;
  for (let t = 0; t < seconds; t += 0.25)
    if (bleeding.update(0.25, share, dead)) count++;
  return count;
}

describe('Bleeding', () => {
  it('bleeds from a wound, not from the world', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    expect(bleeding.hurt(WORLD_DAMAGE)).toBe(false);
    expect(bleeding.hurt(BITE)).toBe(true);
  });

  it('flows only once wounded and below its share', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    expect(bleeding.flowing(0.2)).toBe(false);
    bleeding.hurt(BITE);
    expect(bleeding.flowing(0.8)).toBe(false);
    expect(bleeding.flowing(0.2)).toBe(true);
  });

  it('stops after the wound while only lightly hurt', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    bleeding.hurt(BITE);
    expect(clouds(bleeding, 5, 0.8)).toBe(0);
  });

  it('keeps bleeding while badly hurt', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    bleeding.hurt(BITE);
    expect(clouds(bleeding, 5, 0.3)).toBe(5);
  });

  it('bleeds on once dead of its wounds', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    bleeding.hurt(BITE);
    expect(clouds(bleeding, 3, 0, true)).toBe(3);
  });

  it('does not bleed dead without a wound', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    bleeding.hurt(WORLD_DAMAGE);
    expect(clouds(bleeding, 5, 0, true)).toBe(0);
  });

  it('heals with a reset', () => {
    const bleeding = new Bleeding(SETTINGS, () => 0);
    bleeding.hurt(BITE);
    bleeding.reset();
    expect(clouds(bleeding, 5, 0.3)).toBe(0);
  });
});
