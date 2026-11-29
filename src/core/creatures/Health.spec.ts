import { DamageSource, Health, WORLD_DAMAGE } from './Health';

const PLAYER: DamageSource = { kind: 'player', position: () => false };

describe('Health', () => {
  it('starts full', () => {
    const health = new Health(40);
    expect(health.value).toBe(40);
    expect(health.share).toBe(1);
    expect(health.dead).toBe(false);
  });

  it('remembers what hurt it and when', () => {
    const health = new Health(40);
    health.update(5);
    health.damage(10, PLAYER);

    expect(health.value).toBe(30);
    expect(health.lastSource).toBe(PLAYER);
    expect(health.sinceHurt).toBe(0);
    health.update(2);
    expect(health.sinceHurt).toBe(2);
  });

  it('says which blow kills, and stops at zero', () => {
    const health = new Health(40);
    expect(health.damage(30, WORLD_DAMAGE)).toBe(false);
    expect(health.damage(30, PLAYER)).toBe(true);
    expect(health.value).toBe(0);
    expect(health.dead).toBe(true);
    expect(health.damage(30, PLAYER)).toBe(false);
  });

  it('heals up to its maximum, and not once dead', () => {
    const health = new Health(40);
    health.damage(10, WORLD_DAMAGE);
    health.heal(50);
    expect(health.value).toBe(40);

    health.damage(40, WORLD_DAMAGE);
    health.heal(10);
    expect(health.value).toBe(0);

    health.reset();
    expect(health.value).toBe(40);
    expect(health.lastSource).toBe(null);
  });
});
