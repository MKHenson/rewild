import type { PlayOptions } from 'rewild-audio';
import { ItemSound } from './ItemSound';

let played: { name: string; bus?: string; at?: number[] }[];
let sound: ItemSound;

const sink = {
  play(name: string, options?: PlayOptions): boolean {
    const at = options?.at;
    played.push({
      name,
      bus: options?.bus,
      at: at ? [at.x, at.y, at.z] : undefined,
    });
    return true;
  },
};

beforeEach(() => {
  played = [];
  sound = new ItemSound(sink);
});

describe('ItemSound', () => {
  it('plays the bag and the spear in 2D on the player bus', () => {
    sound.bagOpen();
    sound.bagClose();
    sound.pickUp();
    sound.eat();
    sound.shuffle();
    sound.equip();
    sound.unequip();
    sound.thrust();
    sound.throw();
    sound.hit();
    expect(played).toEqual([
      { name: 'bag-open', bus: 'player', at: undefined },
      { name: 'bag-close', bus: 'player', at: undefined },
      { name: 'item-pick-up', bus: 'player', at: undefined },
      { name: 'eat', bus: 'player', at: undefined },
      { name: 'item-shuffle', bus: 'player', at: undefined },
      { name: 'equip', bus: 'player', at: undefined },
      { name: 'unequip', bus: 'player', at: undefined },
      { name: 'spear-thrust', bus: 'player', at: undefined },
      { name: 'spear-throw', bus: 'player', at: undefined },
      { name: 'spear-hit', bus: 'player', at: undefined },
    ]);
  });

  it('plays a thrown spear hit where it lands, on the effects bus', () => {
    sound.hitAt(1, 2, 3);
    expect(played).toEqual([
      { name: 'spear-hit', bus: 'effects', at: [1, 2, 3] },
    ]);
  });
});
