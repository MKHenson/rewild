import { BehaviourState } from 'rewild-routing';
import { CreatureGroup } from '../CreatureGroup';
import { RoamSettings } from '../CreaturePresets';
import { FlockPull } from '../Flocking';
import { IMovementMode, MovementSystem, wrapAngle } from '../MovementSystem';

/** Outscores wander and loses to evade and seek. */
export const ROAM_SCORE = 1.5;
/** Seconds the flock's pull acts over as it bends the heading. */
const RESPONSE = 1;
/** Seconds of travel ahead the goal is set, at the least AIM_MIN metres. */
const AIM_TIME = 2;
const AIM_MIN = 3;
/** Part of its walk speed a roaming creature never slows below. */
const MIN_SPEED_SHARE = 0.5;
/** Part of the height range a member keeps above or below the group's level. */
const DEPTH_SPREAD = 0.15;
/** Part of the height range the flock's vertical pull moves a member's level. */
const DEPTH_PULL = 0.1;
/** Seconds a member may take, at most, to notice its home start or stop. */
export const DEFAULT_ROAM_LAG = 3;
/** Part of RESPONSE a member's own response varies by either way. */
const RESPONSE_SPREAD = 0.4;
/** Parts of the spacing a follower keeps behind and beside the mate it follows. */
const FOLLOW_BACK = 0.6;
const FOLLOW_SIDE = 0.8;
/** Seconds a follower's sense of its mate's heading takes to catch up a turn. */
const FOLLOW_EASE = 3;
/** Part of the group's pace a member's own swims faster or slower by, at most. */
const PACE_SPREAD = 0.15;
/** Seconds a member keeps to one pace before picking the next. */
const PACE_HOLD: [number, number] = [3, 8];
/** Seconds a member takes to ease to a new pace. */
const PACE_EASE = 2;
/** Part of its `mill` a member's own ring is wider or narrower by, at most. */
const RING_SPREAD = 0.35;
/** Pull round its ring, and back onto it, at full weight. */
const MILL_PULL = 1;
/** Share of its alignment and cohesion it keeps on its ring, so its group
 *  strings out round it instead of bunching. */
const MILL_FLOCK = 0.2;

/**
 * Travels with the rest of its group while their home is on the move,
 * steering by spacing, alignment and cohesion with its group mates and the
 * pull of the home, as a school does. Lets go when the home stops, unless
 * `rest` keeps it milling round the home with its group. With `mill`, that
 * milling is a ring round the home the group swims the same way round,
 * strung out along it. With
 * its leap's
 * `travel`, it leaps now and then on the way, and with its tail slap's
 * `every`, it slaps its tail now and then.
 */
export class Roam implements IMovementMode {
  readonly name = 'roam';
  private readonly pull: FlockPull;
  /** Its own level above or below the group's, picked on first use. */
  private depth = NaN;
  /** Seconds its flock's pull acts over, picked on first use. */
  private response = NaN;
  /** Whether it has noticed its home on the move. */
  private moving = false;
  /** Seconds until it notices its home start or stop. NaN while it agrees. */
  private lag = NaN;
  /** The heading it thinks the mate it follows has. NaN until it follows. */
  private trail = NaN;
  /** Seconds until it leaps. NaN until it travels with a leap. */
  private leapIn = NaN;
  /** Seconds until it slaps its tail. NaN until it keeps with its group with a tail slap. */
  private slapIn = NaN;
  /** Its share of the group's pace, easing to `paceGoal`, so members do not
   *  swim as one. */
  private pace = 1;
  private paceGoal = 1;
  /** Seconds until it picks its next pace. */
  private paceIn = 0;
  /** Metres from home its ring is, picked on first use. */
  private ring = NaN;

  constructor(readonly settings: RoamSettings) {
    this.pull = new FlockPull(settings);
  }

  score(system: MovementSystem): number {
    const group = system.group;
    if (!group || group.members.length < 2) {
      this.moving = false;
      this.lag = NaN;
      return 0;
    }
    if (group.moving === this.moving) this.lag = NaN;
    else {
      if (Number.isNaN(this.lag))
        this.lag = system.random() * (this.settings.lag ?? DEFAULT_ROAM_LAG);
      this.lag -= system.dt;
      if (this.lag <= 0) {
        this.moving = group.moving;
        this.lag = NaN;
      }
    }
    return this.moving || this.rests(group) ? ROAM_SCORE : 0;
  }

  /** Whether it keeps with its group at this rest, by its `rest` chance. The
   *  roll comes from where the home rests, so its group agrees. */
  private rests(group: CreatureGroup): boolean {
    const { rest } = this.settings;
    if (typeof rest !== 'number') return !!rest;
    const roll =
      Math.sin(group.homeX * 12.9898 + group.homeZ * 78.233) * 43758.5453;
    return roll - Math.floor(roll) < rest;
  }

  enter(): void {
    this.trail = NaN;
  }

  exit(): void {}

  update(dt: number, system: MovementSystem): void {
    this.drift(dt, system);
    this.travelLeap(dt, system);
    this.slapNowAndThen(dt, system);
    const group = system.group!;
    if (this.settings.follow) {
      const index = group.members.indexOf(system);
      if (index > 0) {
        this.follow(dt, system, group.members[(index - 1) >> 1], index);
        return;
      }
    }
    const { pull, settings } = this;
    const movement = system.settings;
    const sin = Math.sin(system.heading);
    const cos = Math.cos(system.heading);

    pull.begin();
    // A leader goes where its home goes, and does not wait for those behind.
    const { members } = group;
    for (let i = 0; i < members.length && !settings.follow; i++) {
      const mate = members[i];
      if (mate === system) continue;
      pull.neighbour(
        mate.x - system.x,
        mate.y - system.y,
        mate.z - system.z,
        Math.sin(mate.heading) * mate.speed,
        0,
        Math.cos(mate.heading) * mate.speed
      );
    }
    // Aligned to its mates' heading, not steered by its own velocity's
    // difference from it, which overshoots at this shove and makes it twitch.
    // Their climb is left out: through the level it feeds itself, and the
    // whole group bobs as one.
    const milling = !this.moving && !!settings.mill;
    pull.gather(0, 0, 0, milling ? MILL_FLOCK : 1);
    const hx = group.homeX - system.x;
    const hz = group.homeZ - system.z;
    if (milling) this.mill(system, hx, hz);
    else pull.home(hx, 0, hz);

    if (Number.isNaN(this.response))
      this.response =
        RESPONSE * (1 + (system.random() * 2 - 1) * RESPONSE_SPREAD);
    const base = Math.max(system.speed, movement.walkSpeed * MIN_SPEED_SHARE);
    const shove = movement.acceleration * this.response;
    const dx = sin * base + pull.x * shove;
    const dz = cos * base + pull.z * shove;
    const length = Math.hypot(dx, dz) || 1;
    const ahead = Math.max(AIM_MIN, system.speed * AIM_TIME);

    // Keeps up with the home, and hurries to catch it up from past homeRadius.
    const behind = Math.max(0, Math.hypot(hx, hz) - settings.homeRadius);
    const speed = milling
      ? settings.cruiseSpeed * this.pace
      : Math.min(
          settings.maxSpeed ?? movement.runSpeed,
          Math.max(
            movement.walkSpeed * MIN_SPEED_SHARE,
            (group.speed +
              (behind / settings.homeRadius) * movement.walkSpeed) *
              this.pace
          )
        );
    system.steerTo(
      system.x + (dx / length) * ahead,
      system.z + (dz / length) * ahead,
      speed,
      false
    );
    if (Number.isNaN(this.depth))
      this.depth = (system.random() * 2 - 1) * DEPTH_SPREAD;
    system.goalLevel = Math.max(
      0,
      Math.min(1, group.level + this.depth + pull.y * DEPTH_PULL)
    );
  }

  /**
   * Keeps behind and to one side of `mate`, measured along a heading that
   * catches up the mate's slowly, so it turns some time after the mate does,
   * as a whale in a pod follows the one ahead. Odd members keep to one side,
   * even ones to the other.
   */
  private follow(
    dt: number,
    system: MovementSystem,
    mate: MovementSystem,
    index: number
  ) {
    const { spacing } = this.settings;
    const movement = system.settings;
    if (Number.isNaN(this.trail)) this.trail = mate.heading;
    this.trail = wrapAngle(
      this.trail +
        wrapAngle(mate.heading - this.trail) * (1 - Math.exp(-dt / FOLLOW_EASE))
    );
    const ux = Math.sin(this.trail);
    const uz = Math.cos(this.trail);
    const side = (index & 1 ? -1 : 1) * spacing * FOLLOW_SIDE;
    const back = spacing * FOLLOW_BACK;
    const aimX = mate.x - ux * back + uz * side;
    const aimZ = mate.z - uz * back - ux * side;
    const gapX = aimX - system.x;
    const gapZ = aimZ - system.z;
    const gap = Math.hypot(gapX, gapZ);
    const slowest = movement.walkSpeed * MIN_SPEED_SHARE;
    const ahead =
      gapX * Math.sin(system.heading) + gapZ * Math.cos(system.heading);

    if (ahead < 0) {
      system.steerTo(
        system.x + Math.sin(mate.heading) * AIM_MIN,
        system.z + Math.cos(mate.heading) * AIM_MIN,
        Math.max(slowest, mate.speed * 0.8),
        false
      );
    } else {
      const speed = Math.min(
        this.settings.maxSpeed ?? movement.runSpeed,
        Math.max(
          slowest,
          (mate.speed + (gap / spacing) * movement.walkSpeed) * this.pace
        )
      );
      system.steerTo(aimX, aimZ, speed, false);
    }
    if (Number.isNaN(this.depth))
      this.depth = (system.random() * 2 - 1) * DEPTH_SPREAD;
    system.goalLevel = Math.max(0, Math.min(1, mate.goalLevel + this.depth));
  }

  /** Pulls it round its ring about the home, `hx`, `hz` from it, and back
   *  onto the ring. The way round is the home's, so its group agrees. */
  private mill(system: MovementSystem, hx: number, hz: number): void {
    const group = system.group!;
    if (Number.isNaN(this.ring))
      this.ring =
        this.settings.mill! * (1 + (system.random() * 2 - 1) * RING_SPREAD);
    const distance = Math.hypot(hx, hz) || 1;
    const outX = -hx / distance;
    const outZ = -hz / distance;
    const sign =
      (Math.floor(group.homeX) + Math.floor(group.homeZ)) & 1 ? 1 : -1;
    const out = Math.max(-1, Math.min(1, (this.ring - distance) / this.ring));
    this.pull.x += (sign * outZ + outX * out) * MILL_PULL;
    this.pull.z += (-sign * outX + outZ * out) * MILL_PULL;
  }

  /** Eases its pace to a new one picked every few seconds. */
  private drift(dt: number, system: MovementSystem): void {
    this.paceIn -= dt;
    if (this.paceIn <= 0) {
      const [min, max] = PACE_HOLD;
      this.paceIn = min + system.random() * (max - min);
      this.paceGoal = 1 + (system.random() * 2 - 1) * PACE_SPREAD;
    }
    this.pace += (this.paceGoal - this.pace) * (1 - Math.exp(-dt / PACE_EASE));
  }

  /** Leaps once its time comes, if it swims at its walk speed or faster. */
  private travelLeap(dt: number, system: MovementSystem): void {
    const every = system.leap?.settings.travel;
    if (!every) return;
    const [min, max] = every;
    if (Number.isNaN(this.leapIn))
      this.leapIn = (min + system.random() * (max - min)) * system.random();
    this.leapIn -= dt;
    if (this.leapIn > 0) return;
    this.leapIn = min + system.random() * (max - min);
    if (system.speed >= system.settings.walkSpeed) system.perform(system.leap);
  }

  private slapNowAndThen(dt: number, system: MovementSystem): void {
    const every = system.tailSlap?.settings.every;
    if (!every) return;
    const [min, max] = every;
    if (Number.isNaN(this.slapIn))
      this.slapIn = (min + system.random() * (max - min)) * system.random();
    this.slapIn -= dt;
    if (this.slapIn > 0) return;
    this.slapIn = min + system.random() * (max - min);
    system.perform(system.tailSlap);
  }

  serialize(): BehaviourState {
    return {};
  }

  restore(): void {}
}
