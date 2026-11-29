import { WEATHER_CLIMATES } from './ClimateProfiles';
import { dawnMistWeight, deriveKnobs } from './WeatherDerivation';
import { WeatherKnobs } from './WeatherTypes';

const knobs = (): WeatherKnobs => ({
  cloudiness: 0,
  windiness: 0,
  precipitation: 0,
  fog: 0,
  temperature: 0,
});

describe('dawn mist', () => {
  it('peaks around sunrise and is gone by midmorning', () => {
    expect(dawnMistWeight(5)).toBeCloseTo(1, 5);
    expect(dawnMistWeight(340)).toBeGreaterThan(0);
    expect(dawnMistWeight(60)).toBe(0);
    expect(dawnMistWeight(90)).toBe(0);
    expect(dawnMistWeight(180)).toBe(0);
  });

  it('fogs a damp, still dawn more than the same air at noon', () => {
    const climate = { ...WEATHER_CLIMATES.temperate, baseWind: 0 };
    const drivers = { pressure: 0.9, moisture: 0.6, instability: 0 };
    const dawn = deriveKnobs(drivers, climate, 0, 0, 5, knobs()).fog;
    const noon = deriveKnobs(drivers, climate, 0, 0, 90, knobs()).fog;
    expect(dawn).toBeGreaterThan(noon + 0.1);
  });

  it('leaves dry air clear at dawn', () => {
    const climate = { ...WEATHER_CLIMATES.temperate, baseWind: 0 };
    const drivers = { pressure: 0.9, moisture: 0.1, instability: 0 };
    expect(deriveKnobs(drivers, climate, 0, 0, 5, knobs()).fog).toBe(0);
  });
});
