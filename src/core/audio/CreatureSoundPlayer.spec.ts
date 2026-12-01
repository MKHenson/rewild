import type { PlayOptions } from 'rewild-audio';
import {
  BIG_BODY,
  CreatureSoundPlayer,
  LOUD_HIT,
  hitWaterSound,
} from './CreatureSoundPlayer';

let played: { name: string; bus?: string; gain?: number; at: number[] }[];
let player: CreatureSoundPlayer;

const sink = {
  play(name: string, options?: PlayOptions): boolean {
    const at = options?.at;
    played.push({
      name,
      bus: options?.bus,
      gain: options?.gain,
      at: at ? [at.x, at.y, at.z] : [],
    });
    return true;
  },
};

beforeEach(() => {
  played = [];
  player = new CreatureSoundPlayer(sink);
});

describe('CreatureSoundPlayer', () => {
  it('plays each sound in 3D on the effects bus', () => {
    player.splash(1, 2, 3, 0.2);
    player.hitWater(4, 5, 6, 0.5, LOUD_HIT);
    player.bite(7, 8, 9);
    player.sting(1, 1, 1);
    expect(played.map((p) => p.name)).toEqual([
      'fish-splash',
      'body-splash-small',
      'creature-bite',
      'jelly-sting',
    ]);
    expect(played.every((p) => p.bus === 'effects')).toBe(true);
    expect(played[0].at).toEqual([1, 2, 3]);
    expect(played[2].at).toEqual([7, 8, 9]);
    expect(played[3].at).toEqual([1, 1, 1]);
  });

  it('sizes a splash by the fish and a hit by its speed', () => {
    player.splash(0, 0, 0, 0);
    player.splash(0, 0, 0, 3);
    player.hitWater(0, 0, 0, 0.5, LOUD_HIT / 2);
    player.hitWater(0, 0, 0, 0.5, LOUD_HIT * 2);
    expect(played[0].gain).toBeLessThan(played[1].gain!);
    expect(played[1].gain).toBe(1);
    expect(played[2].gain).toBeCloseTo(0.5);
    expect(played[3].gain).toBe(1);
  });
});

describe('hitWaterSound', () => {
  it('picks the big splash for a big body', () => {
    expect(hitWaterSound(BIG_BODY - 0.1)).toBe('body-splash-small');
    expect(hitWaterSound(BIG_BODY)).toBe('body-splash-big');
  });
});
