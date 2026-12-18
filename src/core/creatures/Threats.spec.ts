import { Vector3 } from 'rewild-common';
import { Threat, ThreatField, createThreatSample } from './Threats';

function threat(x: number, fright = 1, present = true): Threat {
  return {
    fright,
    position: (out: Vector3) => {
      out.set(x, 0, 0);
      return present;
    },
  };
}

describe('ThreatField', () => {
  it('finds nothing with no threats', () => {
    expect(new ThreatField().nearest(0, 0, 0, 10, createThreatSample())).toBe(
      false
    );
  });

  it('finds the nearest threat inside the reach', () => {
    const field = new ThreatField();
    field.add(threat(8));
    field.add(threat(3));
    const out = createThreatSample();
    expect(field.nearest(0, 0, 0, 10, out)).toBe(true);
    expect(out.x).toBe(3);
    expect(out.distance).toBe(3);
  });

  it('asks a spread threat for its point nearest the one asking', () => {
    const field = new ThreatField();
    const reaches: number[] = [];
    field.add({
      ...threat(50, 2),
      nearest: (x, _y, _z, reach, out) => {
        reaches.push(reach);
        out.set(x + 4, 0, 0);
        return true;
      },
    });
    const out = createThreatSample();
    expect(field.nearest(10, 0, 0, 3, out)).toBe(true);
    expect(out.x).toBe(14);
    expect(reaches).toEqual([6]);
  });

  it('skips a spread threat with no point in reach', () => {
    const field = new ThreatField();
    field.add({ ...threat(1), nearest: () => false });
    expect(field.nearest(0, 0, 0, 10, createThreatSample())).toBe(false);
  });

  it('skips a threat that does not frighten the kind asking', () => {
    const field = new ThreatField();
    field.add({ ...threat(3), frightens: (kind) => kind === 'sardine' });
    const out = createThreatSample();
    expect(field.nearest(0, 0, 0, 10, out, null, 'tuna')).toBe(false);
    expect(field.nearest(0, 0, 0, 10, out, null, 'sardine')).toBe(true);
    expect(field.nearest(0, 0, 0, 10, out)).toBe(true);
  });

  it('skips the player when only predators are asked for', () => {
    const field = new ThreatField();
    field.add({ ...threat(2), player: true });
    field.add(threat(6));
    const out = createThreatSample();
    field.nearest(0, 0, 0, 10, out, null, null, true);
    expect(out.x).toBe(6);
    field.nearest(0, 0, 0, 10, out);
    expect(out.x).toBe(2);
  });

  it('scales the reach by fright', () => {
    const field = new ThreatField();
    field.add(threat(12, 2));
    const out = createThreatSample();
    expect(field.nearest(0, 0, 0, 5, out)).toBe(false);
    expect(field.nearest(0, 0, 0, 7, out)).toBe(true);
    expect(out.fright).toBe(2);
  });

  it('prefers the threat that frightens most for its distance', () => {
    const field = new ThreatField();
    field.add(threat(3));
    field.add(threat(4, 4));
    const out = createThreatSample();
    field.nearest(0, 0, 0, 10, out);
    expect(out.x).toBe(4);
  });

  it('skips threats that are nowhere, and removed ones', () => {
    const field = new ThreatField();
    const gone = threat(1);
    field.add(threat(2, 1, false));
    field.add(gone);
    field.remove(gone);
    expect(field.nearest(0, 0, 0, 10, createThreatSample())).toBe(false);
  });
});
