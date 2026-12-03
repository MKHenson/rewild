import {
  DRAW_TIME,
  MAX_SPREAD,
  SPREAD_GROW,
  STEADY_TIME,
  SpearAction,
  THRUST_BACK,
  THRUST_COOLDOWN,
  THRUST_HOLD,
  THRUST_OUT,
  THRUST_TIME,
  THRUST_WIND,
} from './SpearAction';

const run = (spear: SpearAction, seconds: number, aiming: boolean) => {
  let threw = false;
  const step = 1 / 120;
  for (let t = 0; t < seconds; t += step)
    threw = spear.update(step, aiming) || threw;
  return threw;
};

describe('SpearAction', () => {
  it('draws back, reaches out, holds, comes back, and waits out the cooldown', () => {
    const spear = new SpearAction();
    expect(spear.thrust()).toBe(true);
    run(spear, THRUST_WIND / 2, false);
    expect(spear.weight).toBeLessThan(0);
    expect(spear.striking).toBe(false);
    run(spear, THRUST_WIND / 2 + 0.01, false);
    expect(spear.striking).toBe(true);
    expect(spear.jolt).toBeGreaterThan(0);
    run(spear, THRUST_OUT, false);
    expect(spear.striking).toBe(false);
    expect(spear.weight).toBe(1);
    run(spear, THRUST_HOLD + THRUST_BACK, false);
    expect(spear.state).toBe('idle');
    expect(spear.thrust()).toBe(false);
    run(spear, THRUST_COOLDOWN - THRUST_TIME, false);
    expect(spear.thrust()).toBe(true);
  });

  it('strikes once a thrust', () => {
    const spear = new SpearAction();
    spear.thrust();
    run(spear, THRUST_WIND + 0.01, false);
    spear.struck = true;
    expect(spear.striking).toBe(false);
  });

  it('throws on letting go once drawn', () => {
    const spear = new SpearAction();
    expect(run(spear, DRAW_TIME + 0.05, true)).toBe(false);
    expect(spear.state).toBe('aim');
    expect(spear.pose).toBe('aim');
    expect(spear.update(1 / 60, false)).toBe(true);
    expect(spear.state).toBe('idle');
  });

  it('lowers without a throw when let go early', () => {
    const spear = new SpearAction();
    run(spear, DRAW_TIME / 2, true);
    expect(spear.state).toBe('draw');
    expect(run(spear, DRAW_TIME, false)).toBe(false);
    expect(spear.lift).toBe(0);
  });

  it('holds steady, then the spread grows to its widest', () => {
    const spear = new SpearAction();
    run(spear, DRAW_TIME + 0.05, true);
    run(spear, STEADY_TIME - 0.1, true);
    expect(spear.spread).toBe(0);
    run(spear, SPREAD_GROW / 2, true);
    expect(spear.spread).toBeGreaterThan(0);
    expect(spear.spread).toBeLessThan(MAX_SPREAD);
    run(spear, SPREAD_GROW, true);
    expect(spear.spread).toBeCloseTo(MAX_SPREAD);
  });

  it('cannot thrust while drawn', () => {
    const spear = new SpearAction();
    run(spear, DRAW_TIME + 0.05, true);
    expect(spear.thrust()).toBe(false);
  });
});
