import type { Bed, BedSpec } from 'rewild-audio';
import { DrownSound, drowningOn } from './DrownSound';
import { UNDER_WATER_CUTOFF } from './UnderWaterSound';

let spec: BedSpec | null;
let gain = 0;
let cutoff = 0;
let disposed = false;

const scope = {
  createBed(s: BedSpec): Bed {
    spec = s;
    return {
      set: (g: number, c: number) => {
        gain = g;
        cutoff = c;
      },
      dispose: () => (disposed = true),
    } as unknown as Bed;
  },
};

beforeEach(() => {
  spec = null;
  gain = 0;
  cutoff = 0;
  disposed = false;
});

describe('drowningOn', () => {
  it('plays out of air, or held under, but not held above the water', () => {
    expect(drowningOn(true, false, true)).toBe(true);
    expect(drowningOn(false, true, true)).toBe(true);
    expect(drowningOn(false, true, false)).toBe(false);
    expect(drowningOn(false, false, true)).toBe(false);
  });
});

describe('DrownSound', () => {
  it('loops the drowning bed on the player bus through a low-pass', () => {
    new DrownSound(scope);
    expect(spec!.sounds).toEqual(['drowning']);
    expect(spec!.bus).toBe('player');
    expect(spec!.filter).toBe('lowpass');
  });

  it('muffles itself with the camera under water', () => {
    const sound = new DrownSound(scope);
    sound.update(true, false, true);
    expect(gain).toBe(1);
    expect(cutoff).toBe(UNDER_WATER_CUTOFF);
    sound.update(true, false, false);
    expect(cutoff).toBeGreaterThan(UNDER_WATER_CUTOFF * 10);
    sound.update(false, false, false);
    expect(gain).toBe(0);
    sound.dispose();
    expect(disposed).toBe(true);
  });
});
