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
  readonly stranded: boolean;
  readonly activeMode: string | null;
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
  }

  /** `body` is a BODY_ constant; left out, it swims, or lies still while
   *  stranded. */
  update(
    dt: number,
    source: SwimSource,
    body = source.stranded ? BODY_STILL : BODY_SWIM
  ): void {
    if (dt <= 0) return;
    const turn = wrapAngle(source.heading - this.lastHeading) / dt;
    this.lastHeading = source.heading;
    const climb = (source.pitch - this.lastPitch) / dt;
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

    if (this.gaits.step(0, dt, source.speed, turn, this.length, body, climb))
      this.dash();

    this.target.setChainWave(
      this.phase,
      this.amplitude,
      this.curve,
      1,
      this.rise
    );
  }

  private dash(): void {
    const dash = this.settings.dash;
    if (dash) this.animator?.play(dash.meaning);
  }
}
