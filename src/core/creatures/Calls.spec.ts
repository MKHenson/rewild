import { Calls } from './Calls';

describe('Calls', () => {
  it('calls once in each interval', () => {
    const calls = new Calls({ sound: 'call', every: [10, 10] }, () => 0.5);
    let count = 0;
    for (let t = 0; t < 30; t += 0.1) if (calls.update(0.1)) count++;
    expect(count).toBe(3);
  });

  it('starts part way through an interval', () => {
    const calls = new Calls({ sound: 'call', every: [10, 10] }, () => 0.2);
    expect(calls.timer).toBeCloseTo(2);
  });
});
