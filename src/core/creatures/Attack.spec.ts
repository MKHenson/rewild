import { Attack } from './Attack';

const BITE = {
  meaning: 'bite',
  reach: 1,
  damage: 10,
  hitAt: 0.25,
  cooldown: 2,
};

describe('Attack', () => {
  it('plays its action and lands its blow hitAt seconds in', () => {
    const attack = new Attack(BITE);
    const played: string[] = [];
    expect(attack.start({ play: (m) => played.push(m) > 0 })).toBe(true);
    expect(played).toEqual(['bite']);
    expect(attack.attacking).toBe(true);
    expect(attack.update(0.2)).toBe(false);
    expect(attack.update(0.1)).toBe(true);
    expect(attack.attacking).toBe(false);
    expect(attack.update(0.1)).toBe(false);
  });

  it('waits out its cooldown from the start of the last attack', () => {
    const attack = new Attack(BITE);
    attack.start(null);
    expect(attack.start(null)).toBe(false);
    attack.update(1);
    expect(attack.ready).toBe(false);
    attack.update(1);
    expect(attack.ready).toBe(true);
    expect(attack.start(null)).toBe(true);
  });
});
