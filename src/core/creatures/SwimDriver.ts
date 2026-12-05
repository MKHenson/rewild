import { ChainFlop } from './ChainFlop';
import { SwimSettings } from './CreaturePresets';
import { wrapAngle } from './MovementSystem';
import {
  BODY_STILL,
  BODY_SWIM,
  GAIT_NAMES,
  SwimGait,
  SwimGaits,
} from './SwimGaits';

export {
  BODY_FLAIL,
  BODY_LIMP,
  BODY_STILL,
  BODY_SWIM,
  BURST_GAIN,
  ESCAPE_SNAP,
  ESCAPE_SPRING,
  HOVER_SHARE,
  HOVER_SPEED,
} from './SwimGaits';
export type { SwimGait } from './SwimGaits';

/** The movement values the driver reads. MovementSystem is one. */
export interface SwimSource {
  readonly speed: number;
  readonly heading: number;
  /** Radians, positive nose up. */
  readonly pitch: number;
  /** Radians it rolls about its length, and lies over as it dies or strands. */
  readonly roll?: number;
  readonly lie?: number;
  readonly stranded: boolean;
  readonly activeMode: string | null;
  /** Share of its stroke it beats. Left out, all of it. */
  readonly strokeGain?: number;
  /** Radians its spine curves up, in place of the curve of its climb. Left
   *  out or NaN, its climb sets it. */
  readonly bend?: number;
  /** Tail beats a second it holds to. Left out or NaN, its gait sets it. */
  readonly beat?: number;
}

/** What the driver bends. SkinnedInstance is one. */
export interface SwimTarget {
  setChainWave(
    phase: number,
    amplitude: number,
    curve: number,
    weight: number,
    rise: number
  ): void;
  /** Radians the chain turns at each flop point behind its pivot, positive
   *  turning the back toward +X, up, and rolling it as the body rolls. */
  setChainFlop?(
    yaw: ArrayLike<number>,
    pitch: ArrayLike<number>,
    roll: ArrayLike<number>
  ): void;
}

/** Plays the driver's one-shot actions. AnimationController is one. */
export interface SwimAnimator {
  play(meaning: string): boolean;
}

/**
 * Turns one fish's movement into a body wave through `SwimGaits`, and bends
 * its spine with it. It snaps into its escape C as it starts to evade.
 */
export class SwimDriver {
  private readonly gaits: SwimGaits;
  private readonly settings: SwimSettings;
  private readonly length: number;
  private readonly target: SwimTarget;
  private readonly animator: SwimAnimator | null;
  private lastHeading = 0;
  private lastPitch = 0;
  private lastMode: string | null = null;
  private readonly flop: ChainFlop | null;
  private lastRoll = 0;

  /** `length` is the bent chain's length in metres. */
  constructor(
    settings: SwimSettings,
    length: number,
    target: SwimTarget,
    animator: SwimAnimator | null = null,
    random: () => number = Math.random
  ) {
    this.settings = settings;
    this.length = length;
    this.target = target;
    this.animator = animator;
    this.gaits = new SwimGaits(settings, 1, random);
    this.flop = settings.flop ? new ChainFlop(settings.flop) : null;
  }

  get gait(): SwimGait {
    return GAIT_NAMES[this.gaits.gait[0]];
  }

  /** Radians, 0 to 2π. */
  get phase(): number {
    return this.gaits.phase[0];
  }

  /** Radians the tail swings either side. */
  get amplitude(): number {
    return this.gaits.amplitude[0];
  }

  /** Radians the spine curves from front to back, positive into a turn toward +X. */
  get curve(): number {
    return this.gaits.curve[0];
  }

  /** Tail beats a second. */
  get frequency(): number {
    return this.gaits.frequency[0];
  }

  /** Radians the spine curves from front to back, positive as it pulls up. */
  get rise(): number {
    return this.gaits.rise[0];
  }

  /** Starts again from rest, facing `heading` and pitched `pitch`. */
  reset(heading: number, pitch = 0): void {
    this.lastHeading = heading;
    this.lastPitch = pitch;
    this.lastMode = null;
    this.gaits.reset(0);
    this.lastRoll = 0;
    this.flop?.reset();
  }

  /** `body` is a BODY_ constant; left out, it swims, or lies still while
   *  stranded. */
  update(
    dt: number,
    source: SwimSource,
    body = source.stranded ? BODY_STILL : BODY_SWIM
  ): void {
    if (dt <= 0) return;
    const turned = wrapAngle(source.heading - this.lastHeading);
    const turn = turned / dt;
    this.lastHeading = source.heading;
    const pitched = source.pitch - this.lastPitch;
    const climb = pitched / dt;
    this.lastPitch = source.pitch;

    const mode = source.activeMode;
    if (
      mode === 'evade' &&
      this.lastMode !== 'evade' &&
      body === BODY_SWIM &&
      this.gaits.escape(0, turn)
    )
      this.dash();
    this.lastMode = mode;

    const beat = source.beat ?? NaN;
    if (
      this.gaits.step(0, dt, source.speed, turn, this.length, body, climb, beat)
    )
      this.dash();

    const bend = source.bend ?? NaN;
    const rise = Number.isNaN(bend) ? this.rise : bend;
    this.target.setChainWave(
      this.phase,
      this.amplitude * (source.strokeGain ?? 1),
      this.curve,
      1,
      rise
    );

    if (this.flop) this.flopBy(dt, source, turned, pitched, rise);
  }

  /** Turns the change in heading, pitch and roll into turns about the body's
   *  own axes, and steps the flop by them. */
  private flopBy(
    dt: number,
    source: SwimSource,
    turned: number,
    pitched: number,
    rise: number
  ): void {
    const flop = this.flop!;
    const roll = (source.roll ?? 0) + (source.lie ?? 0);
    const rolled = wrapAngle(roll - this.lastRoll);
    this.lastRoll = roll;
    const cosPitch = Math.cos(source.pitch);
    const sinPitch = Math.sin(source.pitch);
    const cosRoll = Math.cos(roll);
    const sinRoll = Math.sin(roll);
    const up = cosRoll * pitched - sinRoll * cosPitch * turned;
    const round = sinRoll * pitched + cosRoll * cosPitch * turned;
    const along = sinPitch * turned + rolled;
    flop.update(dt, round, up, along, this.curve, rise);
    this.target.setChainFlop?.(flop.yaw.flop, flop.pitch.flop, flop.roll.flop);
  }

  private dash(): void {
    const dash = this.settings.dash;
    if (dash) this.animator?.play(dash.meaning);
  }
}
