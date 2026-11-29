import { Color } from 'rewild-common';
import { Atmosphere, ATMOSPHERE_BOTTOM } from './Atmosphere';
import { atmosphereViewHeight } from './AtmosphereLuts';

const sinDegrees = (degrees: number) => Math.sin((degrees * Math.PI) / 180);

describe('Atmosphere', () => {
  const color = new Color();

  it('gives unit white sunlight with the sun overhead at the ground', () => {
    const atmosphere = new Atmosphere();
    expect(atmosphere.sunLight(0, 1, color)).toBeCloseTo(1, 5);
    expect(0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b).toBeCloseTo(1, 5);
  });

  it('transmits most light straight up and reddens it', () => {
    const atmosphere = new Atmosphere();
    atmosphere.transmittance(ATMOSPHERE_BOTTOM, 1, color);
    expect(color.r).toBeGreaterThan(0.8);
    expect(color.r).toBeGreaterThan(color.g);
    expect(color.g).toBeGreaterThan(color.b);
  });

  it('dims and reddens the sun monotonically toward the horizon', () => {
    const atmosphere = new Atmosphere();
    let lastLuminance = Infinity;
    let lastRedToBlue = 0;
    for (const degrees of [60, 20, 10, 5, 2, 0.5]) {
      const luminance = atmosphere.sunLight(0, sinDegrees(degrees), color);
      expect(luminance).toBeLessThan(lastLuminance);
      expect(color.r / color.b).toBeGreaterThan(lastRedToBlue);
      lastLuminance = luminance;
      lastRedToBlue = color.r / color.b;
    }
  });

  it('puts the sun out once the planet hides it', () => {
    const atmosphere = new Atmosphere();
    expect(atmosphere.sunLight(0, sinDegrees(-2), color)).toBe(0);
  });

  it('keeps sunlight on a high deck after the ground has lost it', () => {
    const atmosphere = new Atmosphere();
    const sun = sinDegrees(-0.8);
    expect(atmosphere.sunLight(0, sun, color)).toBe(0);
    expect(atmosphere.sunLight(6000, sun, color)).toBeGreaterThan(0);
  });

  it('dims a low sun further as aerosol thickens', () => {
    const atmosphere = new Atmosphere();
    const clear = atmosphere.sunLight(0, sinDegrees(3), color);
    const revision = atmosphere.revision;
    atmosphere.configure({ aerosolDepth: 0.4 });
    expect(atmosphere.revision).toBe(revision + 1);
    expect(atmosphere.sunLight(0, sinDegrees(3), color)).toBeLessThan(clear);
  });

  it('thins the haze at sunrise and thickens it by sunset', () => {
    const atmosphere = new Atmosphere();
    atmosphere.setTimeOfDay(0);
    expect(atmosphere.currentAerosolDepth).toBeCloseTo(0.04, 5);
    atmosphere.setTimeOfDay(180);
    expect(atmosphere.currentAerosolDepth).toBeCloseTo(0.12, 5);
    atmosphere.setTimeOfDay(90);
    expect(atmosphere.currentAerosolDepth).toBeCloseTo(0.08, 5);
  });

  it('rebuilds the LUTs only when the haze moves a step', () => {
    const atmosphere = new Atmosphere();
    atmosphere.setTimeOfDay(90);
    const revision = atmosphere.revision;
    atmosphere.setTimeOfDay(90.3);
    expect(atmosphere.revision).toBe(revision);
    atmosphere.setTimeOfDay(120);
    expect(atmosphere.revision).toBe(revision + 1);
  });

  it('clamps the view height inside the atmosphere', () => {
    expect(atmosphereViewHeight(-50)).toBeCloseTo(ATMOSPHERE_BOTTOM + 0.001, 6);
    expect(atmosphereViewHeight(2000)).toBeCloseTo(ATMOSPHERE_BOTTOM + 2, 6);
    expect(atmosphereViewHeight(1e9)).toBeLessThan(6460);
  });
});
