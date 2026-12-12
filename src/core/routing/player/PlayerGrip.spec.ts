import { Vector3 } from 'rewild-common';
import { Captor } from '../../creatures/Grip';
import { PlayerGrip } from './PlayerGrip';

function captor(at = new Vector3(1, 2, 3)): Captor & { open: boolean } {
  const c = {
    open: false,
    mouth: (out: Vector3) => {
      if (c.open) return false;
      out.copy(at);
      return true;
    },
  };
  return c;
}

describe('PlayerGrip', () => {
  it('pulls to the mouth of what holds it, and lets go once it has', () => {
    const grip = new PlayerGrip();
    const shark = captor();
    expect(grip.hold(shark, 3)).toBe(true);
    const out = new Vector3();
    expect(grip.mouth(out)).toBe(true);
    expect(out.toArray()).toEqual([1, 2, 3]);
    shark.open = true;
    expect(grip.mouth(out)).toBe(false);
    expect(grip.held).toBe(false);
  });

  it('breaks free by its chance on each struggle', () => {
    const draws = [0.5, 0.2, 0.05];
    const grip = new PlayerGrip(() => draws.shift()!);
    const shark = captor();
    grip.hold(shark, 0.1);
    expect(grip.struggle()).toBe(false);
    expect(grip.struggle()).toBe(false);
    expect(grip.struggle()).toBe(true);
    expect(grip.holds(shark)).toBe(false);
    expect(grip.struggle()).toBe(false);
  });

  it('may never break free', () => {
    const grip = new PlayerGrip(() => 0);
    grip.hold(captor(), 0);
    for (let i = 0; i < 100; i++) expect(grip.struggle()).toBe(false);
    expect(grip.held).toBe(true);
  });

  it('is held by one at a time, and only that one lets go', () => {
    const grip = new PlayerGrip();
    const a = captor();
    const b = captor();
    grip.hold(a, 3);
    expect(grip.hold(b, 3)).toBe(false);
    grip.letGo(b);
    expect(grip.holds(a)).toBe(true);
    grip.letGo(a);
    expect(grip.held).toBe(false);
  });
});
