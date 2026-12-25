import { DayPeriod } from './WeatherTypes';

const MIN_SHARE = 0.05;
const MAX_TWILIGHT_HOLD = 0.9;
const TWO_PI = Math.PI * 2;

/**
 * Moves the sun. Elevation is in degrees and unwrapped: 0 to 180 is day, 180
 * to 360 night. `dayShare` is the part of the cycle the sun is up, so the sun
 * crosses the sky and the night at different speeds when it is not a half.
 * `twilightHold` slows the sun near the horizon and quickens it near noon and
 * midnight, so dawn and dusk last longer without changing the cycle's length.
 */
export class DayNightCycle {
  elevation = 80;
  /** Seconds for one full day and night. */
  cycleSeconds = 1200;
  dayShare = 0.5;
  /** 0 moves the sun evenly; towards 0.9 it lingers at the horizon. At the
   *  horizon the sun moves at `1 - twilightHold` of its even speed. */
  twilightHold = 0.6;
  paused = false;
  /** Scale on the cycle's speed, for tuning. */
  timeScale = 1;

  advance(deltaSeconds: number): void {
    if (this.paused) return;
    this.elevation = this.elevationAfter(deltaSeconds * this.timeScale);
  }

  /** The elevation `seconds` from now, with the cycle running. */
  elevationAfter(seconds: number): number {
    const hold = this.hold();
    let elevation = this.elevation;
    let remaining = seconds;
    for (let i = 0; i < 64 && remaining > 0; i++) {
      const phase = wrapDegrees(elevation);
      const local = phase < 180 ? phase : phase - 180;
      const halfSeconds = this.halfSeconds(phase);
      const t = unwarp(local / 180, hold);
      const toBoundary = (1 - t) * halfSeconds;
      if (remaining < toBoundary)
        return elevation - local + 180 * warp(t + remaining / halfSeconds, hold);
      elevation += 180 - local;
      remaining -= toBoundary;
    }
    return elevation;
  }

  /** Degrees per second at the current elevation; 0 while paused. */
  get degreesPerSecond(): number {
    if (this.paused) return 0;
    const hold = this.hold();
    const phase = wrapDegrees(this.elevation);
    const local = phase < 180 ? phase : phase - 180;
    const t = unwarp(local / 180, hold);
    return ((180 * warpSlope(t, hold)) / this.halfSeconds(phase)) * this.timeScale;
  }

  private hold(): number {
    return Math.min(MAX_TWILIGHT_HOLD, Math.max(0, this.twilightHold));
  }

  private halfSeconds(phase: number): number {
    const share = Math.min(1 - MIN_SHARE, Math.max(MIN_SHARE, this.dayShare));
    const part = phase < 180 ? share : 1 - share;
    return Math.max(1, this.cycleSeconds) * part;
  }
}

/** Fraction of a half-cycle's arc covered after fraction `t` of its time. */
function warp(t: number, hold: number): number {
  return t - (hold * Math.sin(TWO_PI * t)) / TWO_PI;
}

function warpSlope(t: number, hold: number): number {
  return 1 - hold * Math.cos(TWO_PI * t);
}

/** Inverse of `warp`, by bracketed Newton. */
function unwarp(u: number, hold: number): number {
  if (hold === 0 || u <= 0 || u >= 1) return u;
  let lo = 0;
  let hi = 1;
  let t = u;
  for (let i = 0; i < 32; i++) {
    const error = warp(t, hold) - u;
    if (Math.abs(error) < 1e-13) break;
    if (error > 0) hi = t;
    else lo = t;
    const next = t - error / warpSlope(t, hold);
    t = next > lo && next < hi ? next : (lo + hi) * 0.5;
  }
  return t;
}

export function wrapDegrees(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

export function dayPeriod(elevation: number): DayPeriod {
  const phase = wrapDegrees(elevation);
  if (phase < 90) return 'morning';
  if (phase < 180) return 'afternoon';
  if (phase < 270) return 'evening';
  return 'night';
}

export function isDawn(elevation: number): boolean {
  const phase = wrapDegrees(elevation);
  return phase >= 340 || phase < 20;
}

export function isDusk(elevation: number): boolean {
  const phase = wrapDegrees(elevation);
  return phase >= 160 && phase < 200;
}

/** -1 at the nadir, 0 at the horizon, 1 at the zenith. */
export function sunHeight(elevation: number): number {
  return Math.sin((elevation * Math.PI) / 180);
}
