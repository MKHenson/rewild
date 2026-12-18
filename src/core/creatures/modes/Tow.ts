import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { TowSettings } from '../CreaturePresets';
import { Captor, Jaws } from '../Grip';
import { IMovementMode, MovementSystem } from '../MovementSystem';
import { Prey } from '../Prey';

/** Outscores every mode but an alarm, which makes it let go. */
export const TOW_SCORE = 2.5;
/** Metres ahead it steers at as it tows. */
const AHEAD = 10;
/** Seconds after a tow it ignores the player's touch, so letting go does not
 *  startle it. */
export const TOW_TOUCH_GRACE = 3;

export type TowPhase = 'calm' | 'dive';

/**
 * Carries the player who holds on to it: calmly at its skim depth for a
 * while, then down, until it shakes them off. They may let go whenever they
 * like, and any struggle does. A fright, or anything else taking its body,
 * makes it let go.
 */
export class Tow implements IMovementMode, Captor {
  readonly name = 'tow';
  phase: TowPhase = 'calm';
  /** Seconds left of the phase. */
  timer = 0;
  /** Seconds before it lets the player hold on again. */
  cooling = 0;
  /** Who holds on, if anyone. */
  holder: Prey | null = null;

  private system: MovementSystem | null = null;
  private hold: Jaws | null = null;
  /** Taken and not yet given its body, so the hold lasts until it is. */
  private pending = false;
  private skimming = false;

  constructor(readonly settings: TowSettings) {}

  /** Where the player holds on, held or not, into `out`. */
  holdAt(system: MovementSystem, out: Vector3): Vector3 {
    return this.holdFor(system).at(out);
  }

  /** Whether the player can take hold now. */
  canTake(system: MovementSystem): boolean {
    return (
      !this.holder &&
      this.cooling <= 0 &&
      !system.dead &&
      !system.stranded &&
      !system.action &&
      system.alarmTime <= 0
    );
  }

  /** `prey` takes hold of it. False when it cannot now. */
  take(system: MovementSystem, prey: Prey): boolean {
    if (!this.canTake(system) || !prey.holdOn) return false;
    this.system = system;
    if (!prey.holdOn(0, this)) return false;
    this.holder = prey;
    this.pending = true;
    system.untouched = TOW_TOUCH_GRACE;
    this.phase = 'calm';
    this.timer = pick(this.settings.calm, system.random());
    return true;
  }

  mouth(out: Vector3): boolean {
    const { system } = this;
    if (!this.holder || !system || system.dead || system.stranded) return false;
    if (!this.pending && system.activeMode !== this.name) return false;
    this.holdFor(system).at(out);
    return true;
  }

  score(system: MovementSystem): number {
    this.cooling = Math.max(0, this.cooling - system.dt);
    const { holder } = this;
    if (!holder) return 0;
    if (!holder.holds?.(0, this) || system.alarmTime > 0) {
      this.letGo(system);
      return 0;
    }
    return TOW_SCORE;
  }

  enter(system: MovementSystem): void {
    this.pending = false;
    system.keepClear = false;
    system.hover = false;
  }

  exit(system: MovementSystem): void {
    this.letGo(system);
    this.skim(system, false);
  }

  update(dt: number, system: MovementSystem): void {
    const { settings } = this;
    this.timer -= dt;
    system.untouched = TOW_TOUCH_GRACE;
    if (this.phase === 'calm') {
      this.skim(system, true);
      this.ahead(system, settings.speed);
      if (this.timer > 0) return;
      this.phase = 'dive';
      this.timer = pick(settings.dive, system.random());
      return;
    }
    this.skim(system, false);
    system.aimAt(-Infinity);
    this.ahead(system, settings.diveSpeed);
    if (this.timer <= 0) this.letGo(system);
  }

  serialize(): BehaviourState {
    return {};
  }

  restore(): void {
    this.holder = null;
    this.pending = false;
  }

  /** Lets go of whoever holds on, and cools before it lets them again. */
  private letGo(system: MovementSystem): void {
    const { holder } = this;
    if (!holder) return;
    this.holder = null;
    this.pending = false;
    holder.letGo?.(0, this);
    this.cooling = this.settings.cooldown;
    system.untouched = TOW_TOUCH_GRACE;
  }

  private ahead(system: MovementSystem, speed: number): void {
    system.steerTo(
      system.x + Math.sin(system.heading) * AHEAD,
      system.z + Math.cos(system.heading) * AHEAD,
      speed,
      false
    );
  }

  private skim(system: MovementSystem, on: boolean): void {
    if (on) system.surfaceDepth = this.settings.skim * system.scale;
    else if (this.skimming) system.surfaceDepth = NaN;
    this.skimming = on;
  }

  private holdFor(system: MovementSystem): Jaws {
    const { settings } = this;
    return (this.hold ??= new Jaws(
      system,
      settings.hold,
      settings.drop,
      this.name,
      settings.side
    ));
  }
}

function pick([min, max]: [number, number], t: number): number {
  return min + t * (max - min);
}

/** The tow mode of a movement system, if it has one. */
export function towOf(system: MovementSystem): Tow | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Tow) return modes[i] as Tow;
  return null;
}
