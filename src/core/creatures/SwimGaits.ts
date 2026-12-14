import { SwimSettings } from './CreaturePresets';

/** m/s below which a fish hovers. */
export const HOVER_SPEED = 0.2;
/** Part of the cruise amplitude a hovering fish beats with. */
export const HOVER_SHARE = 0.25;
/** How much harder a burst or an escape beats than a steady cruise, in amplitude and rate. */
export const BURST_GAIN = 1.3;
/** Seconds the body takes to snap into its escape C. */
export const ESCAPE_SNAP = 0.05;
/** Seconds the body takes to spring back out of it. */
export const ESCAPE_SPRING = 0.1;
/** Seconds of each flailing burst, picked at random in this range. */
export const FLAIL_BURST: [number, number] = [0.25, 0.7];
/** Seconds of rest between flailing bursts, picked at random in this range. */
export const FLAIL_REST: [number, number] = [0.3, 1.4];
/** Part of the cruise amplitude a flailing burst swings, at most. */
export const FLAIL_GAIN = 1.6;
/** Part of the turn curve a flailing burst bends into. */
const FLAIL_BEND = 0.6;
/** Radians a dead body's spine relaxes into. */
export const LIMP_CURL = 0.15;
/** Seconds a dead body's wave takes to fade and its spine to relax. */
const LIMP_SMOOTHING = 0.6;
/** Seconds the amplitude takes to settle on a new gait. */
const AMPLITUDE_SMOOTHING = 0.15;
/** Seconds the turn curve takes to settle. */
const CURVE_SMOOTHING = 0.2;

const TWO_PI = Math.PI * 2;

export const GAIT_HOVER = 0;
export const GAIT_CRUISE = 1;
export const GAIT_BURST = 2;
export const GAIT_COAST = 3;
export const GAIT_ESCAPE = 4;
export const GAIT_FLAIL = 5;
export const GAIT_LIMP = 6;

export type SwimGait =
  | 'hover'
  | 'cruise'
  | 'burst'
  | 'coast'
  | 'escape'
  | 'flail'
  | 'limp';
export const GAIT_NAMES: readonly SwimGait[] = [
  'hover',
  'cruise',
  'burst',
  'coast',
  'escape',
  'flail',
  'limp',
];

/** Swims by its speed and turn. */
export const BODY_SWIM = 0;
/** Out of the water, lying still. */
export const BODY_STILL = 1;
/** Out of the water, beating in fast, uneven bursts. */
export const BODY_FLAIL = 2;
/** Dead: the wave fades and the spine relaxes to a slight curl. */
export const BODY_LIMP = 3;

/**
 * The body waves of many fish of one kind, in flat arrays by member. Each
 * step turns a member's speed and turn rate into how fast its tail beats, how
 * far it swings and how its spine curves. The phase builds up step by step,
 * so a change in speed never makes the tail jump. Cruising members burst and
 * coast by turns when the settings say so, and `escape` snaps one into a C.
 */
export class SwimGaits {
  readonly gait: Uint8Array;
  /** Radians, 0 to 2π. */
  readonly phase: Float32Array;
  /** Radians the tail swings either side. */
  readonly amplitude: Float32Array;
  /** Radians the spine curves from front to back, positive into a turn toward +X. */
  readonly curve: Float32Array;
  /** Radians the spine curves from front to back, positive as it pulls up. */
  readonly rise: Float32Array;
  /** Tail beats a second. */
  readonly frequency: Float32Array;

  private readonly timer: Float64Array;
  private readonly beatsLeft: Int16Array;
  private readonly escapeSign: Int8Array;
  /** Part of the cruise amplitude the current flailing burst swings; 0 at rest. */
  private readonly flail: Float32Array;
  private dashed = false;
  /** The step `dt` the eases below were worked out for. */
  private easeDt = NaN;
  private amplitudeEase = 0;
  private curveEase = 0;
  private limpEase = 0;

  constructor(
    readonly settings: SwimSettings,
    count: number,
    private readonly random: () => number = Math.random
  ) {
    const n = Math.max(1, count);
    this.gait = new Uint8Array(n);
    this.phase = new Float32Array(n);
    this.amplitude = new Float32Array(n);
    this.curve = new Float32Array(n);
    this.rise = new Float32Array(n);
    this.frequency = new Float32Array(n);
    this.timer = new Float64Array(n);
    this.beatsLeft = new Int16Array(n);
    this.escapeSign = new Int8Array(n);
    this.flail = new Float32Array(n);
    for (let i = 0; i < n; i++) this.phase[i] = random() * TWO_PI;
  }

  /** Member `i` at rest, hovering, keeping its phase. */
  reset(i: number): void {
    this.gait[i] = GAIT_HOVER;
    this.amplitude[i] = 0;
    this.curve[i] = 0;
    this.rise[i] = 0;
    this.frequency[i] = 0;
  }

  /** Copies member `from` over member `to`. */
  move(from: number, to: number): void {
    this.gait[to] = this.gait[from];
    this.phase[to] = this.phase[from];
    this.amplitude[to] = this.amplitude[from];
    this.curve[to] = this.curve[from];
    this.rise[to] = this.rise[from];
    this.frequency[to] = this.frequency[from];
    this.timer[to] = this.timer[from];
    this.beatsLeft[to] = this.beatsLeft[from];
    this.escapeSign[to] = this.escapeSign[from];
    this.flail[to] = this.flail[from];
  }

  /**
   * Snaps member `i` into its escape C, bending into a turn of sign `turn`,
   * or either way by chance when 0. False when the settings have no escape.
   */
  escape(i: number, turn: number): boolean {
    if (!this.settings.escape) return false;
    this.gait[i] = GAIT_ESCAPE;
    this.timer[i] = 0;
    this.escapeSign[i] =
      turn > 0 ? 1 : turn < 0 ? -1 : this.random() < 0.5 ? -1 : 1;
    return true;
  }

  /**
   * Steps member `i`, `length` metres long, moving at `speed` m/s, turning
   * at `turn` rad/s and pitching up at `climb` rad/s, with its body in state
   * `body` (a BODY_ constant). `beat`, when set, holds its tail beats a
   * second while it swims. True when a burst starts and the settings' dash
   * chance comes up.
   */
  step(
    i: number,
    dt: number,
    speed: number,
    turn: number,
    length: number,
    body: number,
    climb = 0,
    beat = NaN
  ): boolean {
    const { settings } = this;
    this.dashed = false;
    if (dt !== this.easeDt) {
      this.easeDt = dt;
      this.amplitudeEase = ease(dt, AMPLITUDE_SMOOTHING);
      this.curveEase = ease(dt, CURVE_SMOOTHING);
      this.limpEase = ease(dt, LIMP_SMOOTHING);
    }
    const cruiseBeat = Math.max(settings.hoverBeat, speed / settings.stride);
    let amplitude = settings.amplitude;
    let frequency = cruiseBeat;
    // The arc the path takes over the body's length, so the body lies along it.
    const limit = settings.turnCurve;
    const arc = length / Math.max(speed, HOVER_SPEED);
    let curve = Math.max(-limit, Math.min(limit, arc * turn));
    const rise =
      body === BODY_SWIM ? Math.max(-limit, Math.min(limit, arc * climb)) : 0;
    let snapCurve = false;
    let amplitudeEase = this.amplitudeEase;

    if (body === BODY_LIMP) {
      if (this.gait[i] !== GAIT_LIMP) {
        this.gait[i] = GAIT_LIMP;
        this.escapeSign[i] = this.random() < 0.5 ? -1 : 1;
      }
      amplitude = 0;
      frequency = this.frequency[i] * (1 - this.limpEase);
      curve = LIMP_CURL * this.escapeSign[i];
      amplitudeEase = this.limpEase;
    } else if (body === BODY_FLAIL) {
      if (this.gait[i] !== GAIT_FLAIL) {
        this.gait[i] = GAIT_FLAIL;
        this.flail[i] = 0;
        this.timer[i] = 0;
      }
      this.timer[i] -= dt;
      if (this.timer[i] <= 0) this.nextFlail(i);
      const bursting = this.flail[i] > 0;
      amplitude = settings.amplitude * this.flail[i];
      frequency = bursting ? settings.maxBeat : settings.hoverBeat;
      curve = bursting ? limit * FLAIL_BEND * this.escapeSign[i] : 0;
    } else if (body === BODY_STILL) {
      this.gait[i] = GAIT_HOVER;
      amplitude = 0;
      frequency = 0;
      curve = 0;
    } else if (this.gait[i] === GAIT_ESCAPE) {
      this.timer[i] += dt;
      const t = this.timer[i];
      const bend = settings.escape! * this.escapeSign[i];
      amplitude *= BURST_GAIN;
      frequency *= BURST_GAIN;
      snapCurve = true;
      if (t < ESCAPE_SNAP) curve = (bend * t) / ESCAPE_SNAP;
      else if (t < ESCAPE_SNAP + ESCAPE_SPRING)
        curve = bend * (1 - (t - ESCAPE_SNAP) / ESCAPE_SPRING);
      else {
        snapCurve = false;
        this.startMoving(i, false);
      }
    } else if (speed < HOVER_SPEED) {
      this.gait[i] = GAIT_HOVER;
      amplitude *= settings.hoverShare ?? HOVER_SHARE;
      frequency = settings.hoverBeat;
    } else {
      if (this.gait[i] === GAIT_HOVER) this.startMoving(i, true);
      // Slower than its hover beat carries it, it strokes only as hard as it goes.
      const full = settings.hoverBeat * settings.stride;
      if (speed < full) {
        const hover = settings.hoverShare ?? HOVER_SHARE;
        amplitude *= hover + ((1 - hover) * speed) / full;
      }
      if (this.gait[i] === GAIT_BURST) {
        amplitude *= BURST_GAIN;
        frequency *= BURST_GAIN;
      } else if (this.gait[i] === GAIT_COAST) {
        amplitude = 0;
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) this.startBurst(i, true);
      }
    }

    if (body === BODY_SWIM && !Number.isNaN(beat)) frequency = beat;
    this.frequency[i] = Math.min(frequency, settings.maxBeat);
    this.amplitude[i] += (amplitude - this.amplitude[i]) * amplitudeEase;
    this.curve[i] = snapCurve
      ? curve
      : this.curve[i] +
        (curve - this.curve[i]) *
          (body === BODY_LIMP ? this.limpEase : this.curveEase);

    this.rise[i] += (rise - this.rise[i]) * this.curveEase;

    let phase = this.phase[i] + TWO_PI * this.frequency[i] * dt;
    if (phase >= TWO_PI) {
      phase %= TWO_PI;
      if (this.gait[i] === GAIT_BURST && --this.beatsLeft[i] <= 0)
        this.startCoast(i);
    }
    this.phase[i] = phase;
    return this.dashed;
  }

  /** Starts member `i`'s next flailing burst, or the rest after one. */
  private nextFlail(i: number): void {
    const resting = this.flail[i] > 0;
    const [min, max] = resting ? FLAIL_REST : FLAIL_BURST;
    this.timer[i] = min + this.random() * (max - min);
    if (resting) {
      this.flail[i] = 0;
      return;
    }
    this.flail[i] = FLAIL_GAIN * (0.5 + 0.5 * this.random());
    this.escapeSign[i] = this.random() < 0.5 ? -1 : 1;
  }

  private startMoving(i: number, mayDash: boolean): void {
    if (this.settings.burst) this.startBurst(i, mayDash);
    else this.gait[i] = GAIT_CRUISE;
  }

  private startBurst(i: number, mayDash: boolean): void {
    const [min, max] = this.settings.burst!.beats;
    this.gait[i] = GAIT_BURST;
    this.beatsLeft[i] = Math.round(min + this.random() * (max - min));
    const dash = this.settings.dash;
    if (mayDash && dash && this.random() < dash.chance) this.dashed = true;
  }

  private startCoast(i: number): void {
    const [min, max] = this.settings.burst!.coast;
    this.gait[i] = GAIT_COAST;
    this.timer[i] = min + this.random() * (max - min);
  }
}

function ease(dt: number, smoothing: number): number {
  return 1 - Math.exp(-dt / smoothing);
}
