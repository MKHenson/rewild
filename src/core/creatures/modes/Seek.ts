import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { DEFAULT_SET } from '../../animation/AnimationController';
import { SeekSettings } from '../CreaturePresets';
import { IMovementMode, MovementSystem, PLAYER_ID } from '../MovementSystem';
import { createThreatSample } from '../Threats';

/** Metres ahead an evading creature aims, away from the player. */
export const EVADE_LOOKAHEAD = 5;
/** Seconds the player's measured speed takes to settle, so one jolt does not startle. */
const SPEED_SMOOTHING = 0.2;
/** Above the player's pull, so an alarm wins over seek and evade alike. */
const ALARM_SCORE = 3;
/** Release radii out to which it looks for threats, so a land creature, which
 *  measures flat, still sees one above or below it. */
const THREAT_QUERY = 2;

/**
 * Runs toward the player inside a radius, or, when `flee` is set (evade), away
 * from the threat that frightens it most, the player or a predator, whose
 * fright scales the radii. A swimmer that flees also heads for the depth
 * furthest from it, or by `surface`'s chance for the surface. With `startle`, it only takes control while what it
 * watches moves. Lets go past the release radius. Evade also flees from the
 * system's alarm while it lasts, as a hurt creature does.
 */
export class Seek implements IMovementMode {
  readonly name: string;
  engaged = false;

  private readonly settings: SeekSettings;
  private readonly flee: boolean;
  /** The player, or the threat it flees. */
  private readonly watched = new Vector3();
  private readonly threat = createThreatSample();
  /** What it runs to or flees from this frame. */
  private readonly target = new Vector3();
  private readonly last = new Vector3();
  /** m/s what it watches has been moving at, smoothed. */
  private watchedSpeed = 0;
  private seen = false;
  /** It flees up to the surface this time, whatever is after it. */
  private rising = false;

  constructor(name: string, settings: SeekSettings, flee: boolean) {
    this.name = name;
    this.settings = settings;
    this.flee = flee;
  }

  score(system: MovementSystem): number {
    if (this.flee && system.alarmTime > 0) {
      this.engaged = true;
      this.target.set(system.alarmX, system.alarmY, system.alarmZ);
      if (this.findThreat(system)) this.track(system.dt);
      return ALARM_SCORE;
    }
    const found = this.flee
      ? this.findThreat(system)
      : system.world.playerPosition(this.watched);
    if (!found) {
      this.engaged = false;
      this.seen = false;
      return 0;
    }
    const { watched } = this;
    this.track(system.dt);
    const distance =
      system.distanceTo(watched.x, watched.y, watched.z) / this.threat.fright;
    const { radius, release, startle } = this.settings;
    if (this.engaged) this.engaged = distance < release;
    else
      this.engaged =
        distance < radius &&
        (startle === undefined || this.watchedSpeed > startle);
    this.target.copy(watched);
    return this.engaged ? 2 : 0;
  }

  /** Puts the threat that frightens it most into `watched`. A new threat
   *  starts its speed afresh. */
  private findThreat(system: MovementSystem): boolean {
    const { threat } = this;
    const before = threat.threat;
    threat.fright = 1;
    const found = system.world.nearestThreat(
      system.x,
      system.y,
      system.z,
      this.settings.release * THREAT_QUERY,
      threat,
      system.threat,
      system.kind,
      this.settings.player === false
    );
    if (!found) return false;
    if (threat.threat !== before) {
      this.seen = false;
      this.watchedSpeed = 0;
    }
    this.watched.set(threat.x, threat.y, threat.z);
    return true;
  }

  /** Eases `watchedSpeed` toward how fast `watched` moved since last time,
   *  and any jolt of the threat. */
  private track(dt: number): void {
    const { watched, last } = this;
    if (this.seen && dt > 0) {
      const jolt = this.flee ? this.threat.threat?.jolt ?? 0 : 0;
      const moved =
        Math.hypot(watched.x - last.x, watched.y - last.y, watched.z - last.z) /
          dt +
        jolt;
      this.watchedSpeed +=
        (moved - this.watchedSpeed) * (1 - Math.exp(-dt / SPEED_SMOOTHING));
    }
    last.copy(watched);
    this.seen = true;
  }

  enter(system: MovementSystem): void {
    if (this.settings.locomotion)
      system.animator?.setLocomotion(this.settings.locomotion);
    this.rising = system.random() < (this.settings.surface ?? 0);
  }

  exit(system: MovementSystem): void {
    if (this.settings.locomotion) system.animator?.setLocomotion(DEFAULT_SET);
  }

  update(_dt: number, system: MovementSystem): void {
    const player = this.target;
    const speed = this.settings.speed ?? system.settings.runSpeed;
    if (!this.flee) {
      system.steerTo(player.x, player.z, speed);
      return;
    }

    if (system.habitat.swims)
      system.goalLevel = this.rising || player.y <= system.y ? 1 : 0;
    const dx = system.x - player.x;
    const dz = system.z - player.z;
    const distance = Math.hypot(dx, dz);
    const scale = distance > 1e-6 ? EVADE_LOOKAHEAD / distance : 0;
    const x =
      scale > 0
        ? system.x + dx * scale
        : system.x + Math.sin(system.heading) * EVADE_LOOKAHEAD;
    const z =
      scale > 0
        ? system.z + dz * scale
        : system.z + Math.cos(system.heading) * EVADE_LOOKAHEAD;
    system.steerTo(x, z, speed, false);
  }

  serialize(): BehaviourState {
    return { target: PLAYER_ID, engaged: this.engaged };
  }

  restore(state: BehaviourState): void {
    if (typeof state.engaged === 'boolean') this.engaged = state.engaged;
  }
}
