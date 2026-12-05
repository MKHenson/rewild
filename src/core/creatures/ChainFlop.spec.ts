import { CHAIN_FLOP_POINTS } from 'rewild-renderer';
import { ChainFlop } from './ChainFlop';

const DT = 1 / 60;
const LAST = CHAIN_FLOP_POINTS - 1;

function setup(bounce = 0.6) {
  const flop = new ChainFlop({ delay: 0.08, bounce });
  flop.reset();
  return flop;
}

describe('ChainFlop', () => {
  it('keeps still with a still body, and settles through a steady turn', () => {
    const flop = setup();
    for (let t = 0; t < 1; t += DT) flop.update(DT, 0, 0, 0, 0, 0);
    expect(flop.yaw.flop[LAST]).toBe(0);

    for (let t = 0; t < 5; t += DT) flop.update(DT, 0.5 * DT, 0, 0, 0, 0);
    expect(Math.abs(flop.yaw.flop[LAST])).toBeLessThan(0.03);
  });

  it('trails a pitch up, each point later and further than the one in front, then whips past', () => {
    const flop = setup();
    const peaks = new Float32Array(CHAIN_FLOP_POINTS);
    const at = new Float32Array(CHAIN_FLOP_POINTS);
    let past = 0;
    for (let t = 0; t < 3; t += DT) {
      flop.update(DT, 0, t < 0.5 ? 1.5 * DT : 0, 0, 0, 0);
      for (let j = 0; j < CHAIN_FLOP_POINTS; j++) {
        const value = flop.pitch.flop[j];
        if (value > peaks[j]) {
          peaks[j] = value;
          at[j] = t;
        }
      }
      if (t > 0.5) past = Math.min(past, flop.pitch.flop[LAST]);
    }
    for (let j = 1; j < CHAIN_FLOP_POINTS; j++) {
      expect(peaks[j]).toBeGreaterThan(peaks[j - 1]);
      expect(at[j]).toBeGreaterThanOrEqual(at[j - 1]);
    }
    expect(peaks[LAST]).toBeGreaterThan(0.1);
    expect(past).toBeLessThan(-0.05);
    expect(Math.abs(flop.pitch.flop[LAST])).toBeLessThan(0.02);
  });

  it('swings past further the more it bounces', () => {
    const swing = (bounce: number) => {
      const flop = setup(bounce);
      let past = 0;
      for (let t = 0; t < 3; t += DT) {
        flop.update(DT, 0, t < 0.5 ? 1.5 * DT : 0, 0, 0, 0);
        if (t > 0.5) past = Math.min(past, flop.pitch.flop[LAST]);
      }
      return -past;
    };
    expect(swing(0.5)).toBeGreaterThan(swing(0));
    expect(swing(1)).toBeGreaterThan(swing(0.5));
  });

  it('trails a roll, and a change in the curve of the chain', () => {
    const flop = setup();
    flop.update(DT, 0, 0, 0.1, 0, 0);
    expect(flop.roll.flop[LAST]).toBeGreaterThan(0.05);

    const bent = setup();
    bent.update(DT, 0, 0, 0, 0, 1);
    expect(bent.pitch.flop[LAST]).toBeLessThan(-0.05);
  });

  it('turns many times round without losing its place', () => {
    const flop = setup();
    for (let t = 0; t < 60; t += DT) flop.update(DT, 4 * DT, 0, 0, 0, 0);
    for (let t = 0; t < 2; t += DT) flop.update(DT, 0, 0, 0, 0, 0);
    expect(Math.abs(flop.yaw.flop[LAST])).toBeLessThan(1e-3);
    expect(Math.abs(flop.yaw.body)).toBeLessThan(Math.PI * 33);
  });
});
