import {
  deserializeWaterPins,
  nextPinId,
  pinLargestArea,
  serializeWaterPins,
} from './WaterPins';

describe('WaterPins', () => {
  it('round-trips through its blob', () => {
    const pins = [
      { id: 1, x: 10.5, z: -4, flow: 0.05 },
      { id: 3, x: -200, z: 90, flow: 2 },
    ];
    expect(deserializeWaterPins(serializeWaterPins(pins))).toEqual(pins);
  });

  it('refuses a malformed blob', () => {
    const encode = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer;
    expect(() => deserializeWaterPins(encode({ version: 99, pins: [] }))).toThrow();
    expect(() =>
      deserializeWaterPins(
        encode({ version: 1, pins: [{ id: 1, x: 0, z: 0, flow: 0 }] })
      )
    ).toThrow();
  });

  it('picks an id no pin holds', () => {
    expect(nextPinId([])).toBe(1);
    expect(nextPinId([{ id: 4, x: 0, z: 0, flow: 1 }])).toBe(5);
  });

  it('grows the largest area with flow and shrinks it with evaporation', () => {
    expect(pinLargestArea(2, 1)).toBeCloseTo(2 * pinLargestArea(1, 1));
    expect(pinLargestArea(1, 2)).toBeCloseTo(pinLargestArea(1, 1) / 2);
  });
});
