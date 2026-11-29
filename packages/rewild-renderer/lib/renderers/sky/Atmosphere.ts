import { Color, smoothstep } from 'rewild-common';

/** Planet and atmosphere radii in km. Mirrored in atmosphere-common.wgsl. */
export const ATMOSPHERE_BOTTOM = 6360;
export const ATMOSPHERE_TOP = 6460;
/** Sun illuminance above the atmosphere, in the engine's HDR units: the sky is
 *  built for it and the key light starts from it, so sky and ground are lit by
 *  the same sun. Raise it to brighten both together. */
export const SKY_SUN_ILLUMINANCE = 150;
/** Mirrored in atmosphere-common.wgsl. */
const SUN_HORIZON_SOFTNESS = 0.005;
/** Mirrored in atmosphereLuts.wgsl. */
const OZONE_PEAK = 25;
const OZONE_HALF_WIDTH = 15;
const TRANSMITTANCE_STEPS = 40;

/** Steps the time-of-day haze moves in, as a share of aerosolDepth, so the
 *  medium-dependent LUTs rebuild now and then rather than every frame. */
const DIURNAL_STEP = 0.02;

/** Wavelengths, in nm, that the red, green and blue channels stand for. */
const WAVELENGTHS = [680, 550, 440] as const;
const RAYLEIGH_SCATTERING = [5.802e-3, 13.558e-3, 33.1e-3] as const;
const OZONE_ABSORPTION = [0.65e-3, 1.881e-3, 0.085e-3] as const;

/** Floats in the AtmosphereParams uniform. */
export const ATMOSPHERE_UNIFORM_FLOATS = 24;

/** What setAtmosphere can change. */
export interface AtmosphereSettings {
  /** Aerosol optical depth at 550 nm, averaged over the day: ~0.02
   *  alpine-clear, 0.1 typical, 0.3+ hazy. */
  aerosolDepth: number;
  /** How far the haze swings around aerosolDepth through the day, 0..1: the
   *  share it thins by at sunrise and thickens by at sunset. */
  aerosolDiurnal: number;
  /** Ångström exponent: how much more strongly aerosol dims blue than red. */
  aerosolAngstrom: number;
  /** Share of aerosol extinction that scatters rather than absorbs. */
  aerosolAlbedo: number;
  /** Aerosol forward scattering (Cornette–Shanks g): the size of the glow around the sun. */
  aerosolG: number;
  /** Aerosol scale height in km. */
  aerosolScaleHeight: number;
  /** Scale on Rayleigh scattering: the blue of the clear sky. */
  rayleigh: number;
  /** Scale on ozone absorption: the blue-violet of twilight. */
  ozone: number;
  /** Ground reflectance lighting the air from below. */
  groundAlbedo: number;
}

export const ATMOSPHERE_SETTING_KEYS: readonly (keyof AtmosphereSettings)[] = [
  'aerosolDepth',
  'aerosolDiurnal',
  'aerosolAngstrom',
  'aerosolAlbedo',
  'aerosolG',
  'aerosolScaleHeight',
  'rayleigh',
  'ozone',
  'groundAlbedo',
];

/**
 * The physical medium the sky is rendered from, and the CPU twin of the
 * transmittance LUT that colours the key light. Every change bumps `revision`,
 * which AtmosphereLuts watches to rebuild the medium-dependent LUTs.
 */
export class Atmosphere implements AtmosphereSettings {
  aerosolDepth = 0.08;
  aerosolDiurnal = 0.5;
  aerosolAngstrom = 1.3;
  aerosolAlbedo = 0.9;
  aerosolG = 0.8;
  aerosolScaleHeight = 1.2;
  rayleigh = 1;
  ozone = 1;
  groundAlbedo = 0.3;
  revision = 0;

  /** Scale on aerosolDepth for the time of day; see setTimeOfDay. */
  private diurnalScale = 1;
  private readonly mieExtinction = new Float32Array(3);
  private readonly extinctionScratch = new Float32Array(3);
  private zenithLuminance = 1;
  private zenithRevision = -1;

  constructor() {
    this.updateDerived();
  }

  configure(settings: Partial<AtmosphereSettings>): void {
    for (const key of ATMOSPHERE_SETTING_KEYS) {
      const value = settings[key];
      if (value !== undefined) this[key] = value;
    }
    this.updateDerived();
    this.revision++;
  }

  /** Aerosol optical depth at 550 nm for the current time of day. */
  get currentAerosolDepth(): number {
    return this.aerosolDepth * this.diurnalScale;
  }

  /**
   * Follows the sun round the day (elevation in degrees: 0 sunrise, 180
   * sunset). Haze is thinnest after the cool, still night has let it settle
   * and thickest by sunset, after a day of warm air has carried dust aloft.
   * Moves in DIURNAL_STEP steps, bumping revision only when it does.
   */
  setTimeOfDay(elevation: number): void {
    const swing = -Math.cos((elevation * Math.PI) / 180) * this.aerosolDiurnal;
    const scale = Math.round((1 + swing) / DIURNAL_STEP) * DIURNAL_STEP;
    if (scale === this.diurnalScale) return;
    this.diurnalScale = scale;
    this.updateDerived();
    this.revision++;
  }

  /** Mie extinction per km at the ground, per channel. */
  private updateDerived(): void {
    for (let c = 0; c < 3; c++) {
      this.mieExtinction[c] =
        (this.currentAerosolDepth / this.aerosolScaleHeight) *
        Math.pow(WAVELENGTHS[c] / 550, -this.aerosolAngstrom);
    }
  }

  /** Fills AtmosphereParams in atmosphereLuts.wgsl. */
  writeUniforms(
    out: Float32Array,
    sunX: number,
    sunY: number,
    sunZ: number,
    viewHeight: number
  ): void {
    for (let c = 0; c < 3; c++) {
      out[c] = RAYLEIGH_SCATTERING[c] * this.rayleigh;
      out[4 + c] = this.mieExtinction[c] * this.aerosolAlbedo;
      out[8 + c] = this.mieExtinction[c];
      out[12 + c] = OZONE_ABSORPTION[c] * this.ozone;
      out[20 + c] = SKY_SUN_ILLUMINANCE;
    }
    out[3] = 8;
    out[7] = this.aerosolScaleHeight;
    out[11] = this.aerosolG;
    out[15] = this.groundAlbedo;
    out[16] = sunX;
    out[17] = sunY;
    out[18] = sunZ;
    out[19] = viewHeight;
    out[23] = 0;
  }

  /** Extinction per km at radius r, into extinctionScratch. */
  private extinctionAt(r: number): Float32Array {
    const h = Math.max(r - ATMOSPHERE_BOTTOM, 0);
    const rayleighDensity = Math.exp(-h / 8);
    const mieDensity = Math.exp(-h / this.aerosolScaleHeight);
    const ozoneDensity = Math.max(
      0,
      1 - Math.abs(h - OZONE_PEAK) / OZONE_HALF_WIDTH
    );
    const out = this.extinctionScratch;
    for (let c = 0; c < 3; c++) {
      out[c] =
        RAYLEIGH_SCATTERING[c] * this.rayleigh * rayleighDensity +
        this.mieExtinction[c] * mieDensity +
        OZONE_ABSORPTION[c] * this.ozone * ozoneDensity;
    }
    return out;
  }

  /**
   * Transmittance from radius r (km) to the top of the atmosphere along zenith
   * cosine mu, into `out`. Same integral as transmittanceMain; mu is clamped to
   * the horizon, so the planet's shadow is left to the caller.
   */
  transmittance(r: number, mu: number, out: Color): Color {
    const sinHorizon = ATMOSPHERE_BOTTOM / r;
    const cosHorizon = -Math.sqrt(Math.max(1 - sinHorizon * sinHorizon, 0));
    mu = Math.max(mu, cosHorizon);
    const b = r * mu;
    const tMax = Math.max(
      -b +
        Math.sqrt(Math.max(b * b - r * r + ATMOSPHERE_TOP * ATMOSPHERE_TOP, 0)),
      0
    );
    const dt = tMax / TRANSMITTANCE_STEPS;
    let depthR = 0;
    let depthG = 0;
    let depthB = 0;
    for (let i = 0; i < TRANSMITTANCE_STEPS; i++) {
      const t = (i + 0.5) * dt;
      const extinction = this.extinctionAt(
        Math.sqrt(r * r + t * t + 2 * r * mu * t)
      );
      depthR += extinction[0] * dt;
      depthG += extinction[1] * dt;
      depthB += extinction[2] * dt;
    }
    return out.setRGB(Math.exp(-depthR), Math.exp(-depthG), Math.exp(-depthB));
  }

  /**
   * Sunlight reaching `altitude` metres relative to the sun overhead at the
   * ground: `out` gets its chromaticity (unit Rec.709 luminance) and the return
   * value is its luminance, zero once the planet hides the sun.
   */
  sunLight(altitude: number, sunDotUp: number, out: Color): number {
    const r = ATMOSPHERE_BOTTOM + Math.max(altitude, 0) * 0.001;
    const sinHorizon = ATMOSPHERE_BOTTOM / r;
    const cosHorizon = -Math.sqrt(Math.max(1 - sinHorizon * sinHorizon, 0));
    const visible = smoothstep(
      sunDotUp,
      cosHorizon - SUN_HORIZON_SOFTNESS,
      cosHorizon + SUN_HORIZON_SOFTNESS
    );

    if (this.zenithRevision !== this.revision) {
      this.transmittance(ATMOSPHERE_BOTTOM, 1, out);
      this.zenithLuminance = luminance(out);
      this.zenithRevision = this.revision;
    }

    this.transmittance(r, sunDotUp, out);
    const lum = luminance(out);
    out.setRGB(out.r / lum, out.g / lum, out.b / lum);
    return (visible * lum) / this.zenithLuminance;
  }
}

function luminance(c: Color): number {
  return Math.max(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, 1e-12);
}
