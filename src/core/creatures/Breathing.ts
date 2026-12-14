import { Vector3 } from 'rewild-common';
import { BreathSettings } from './CreaturePresets';
import { MovementSystem, WAVES_BREATH } from './MovementSystem';

/** Metres from its place at the surface within which it counts as up. */
export const AT_SURFACE = 0.3;
/** Seconds it tries to reach the surface before it gives up for now. */
export const RISE_LIMIT = 30;
/** Seconds it waits after giving up before it tries again. */
const RETRY = 5;
/** Seconds after reaching the surface before its first blow. */
const FIRST_BLOW = 0.4;

export type BreathPhase = 'under' | 'rising' | 'up';

/**
 * Brings a creature up to breathe, as a whale does: under water for a while,
 * then up until its pivot sits `depth` under the surface, its blows there,
 * and down again. It does not go up while it hunts, flees or lies stranded,
 * and turns back down if it starts to on the way. It
 * asks for the waves while up, so it rides them near the player.
 *
 * With `hold`, it has a breath that runs down under water, filled by each
 * blow and by each leap. Out of air, it goes up whatever it is doing, blows,
 * and goes on with it; a hunt keeps steering it as it goes.
 */
export class Breathing {
  phase: BreathPhase = 'under';
  /** Seconds left of the current phase, or until the next blow while up. */
  timer: number;
  /** Where the last blow rose from. */
  readonly blowAt = new Vector3();
  private blowsLeft = 0;
  /** 0 to 1: the breath it holds. */
  air = 1;

  constructor(
    readonly settings: BreathSettings,
    /** Scale it is drawn at, which sizes its depth and blowhole. */
    private readonly scale = 1,
    private readonly random: () => number = Math.random
  ) {
    this.timer = this.pick(settings.every) * random();
  }

  /** Steps it, steering `system`'s height. True when it blows. Waits while
   *  an action has its body. */
  update(dt: number, system: MovementSystem): boolean {
    this.breathe(dt, system);
    if (system.action) return false;
    this.timer -= dt;
    const busy = this.busy(system) && this.air > 0;
    if (this.phase === 'under') {
      if (this.timer > 0 || busy) return false;
      this.phase = 'rising';
      this.timer = RISE_LIMIT;
    } else if (this.phase === 'rising' && busy) {
      this.dive(system, RETRY);
      return false;
    }

    system.surfaceDepth = this.settings.depth * this.scale;
    system.wantWaves(WAVES_BREATH, true);

    if (this.phase === 'rising') {
      const surface = system.habitat.surface?.(
        system.x,
        system.z,
        system.probe
      );
      if (surface == null) {
        this.dive(system, RETRY);
        return false;
      }
      if (Math.abs(system.y - (surface - system.surfaceDepth)) < AT_SURFACE) {
        this.phase = 'up';
        this.timer = FIRST_BLOW;
        this.blowsLeft = Math.round(this.pick(this.settings.breaths));
      } else if (this.timer <= 0 && this.air > 0) this.dive(system, RETRY);
      return false;
    }

    if (this.timer > 0) return false;
    this.blow(system);
    if (--this.blowsLeft <= 0)
      this.dive(system, this.pick(this.settings.every));
    else this.timer = this.pick(this.settings.gap);
    return true;
  }

  /** Runs its breath down under water until it blows; a leap fills it. */
  private breathe(dt: number, system: MovementSystem): void {
    const { hold } = this.settings;
    if (!hold) return;
    if (system.stranded || (system.action && system.leap?.phase === 'air')) {
      this.air = 1;
      return;
    }
    if (this.phase === 'up') return;
    this.air = Math.max(0, this.air - dt / hold);
    if (this.air <= 0 && this.phase === 'under') this.timer = 0;
  }

  /** Hunting, fleeing or stranded, when it does not go up to breathe. */
  private busy(system: MovementSystem): boolean {
    const mode = system.activeMode;
    return (
      system.stranded ||
      system.alarmTime > 0 ||
      mode === 'hunt' ||
      mode === 'evade'
    );
  }

  /** Lets go of the surface and its probe, as it dies or leaves. */
  stop(system: MovementSystem): void {
    if (this.phase !== 'under')
      this.dive(system, this.pick(this.settings.every));
    else system.wantWaves(WAVES_BREATH, false);
  }

  private blow(system: MovementSystem): void {
    this.air = 1;
    const forward = this.settings.blowhole * this.scale;
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    this.blowAt.set(
      system.x + Math.sin(system.heading) * forward,
      surface ?? system.y + system.surfaceDepth,
      system.z + Math.cos(system.heading) * forward
    );
  }

  private dive(system: MovementSystem, wait: number): void {
    this.phase = 'under';
    this.timer = wait;
    system.surfaceDepth = NaN;
    system.wantWaves(WAVES_BREATH, false);
  }

  private pick([min, max]: [number, number]): number {
    return min + this.random() * (max - min);
  }
}
