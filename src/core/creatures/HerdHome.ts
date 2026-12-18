import { Habitat } from './Habitat';
import { wrapAngle } from './MovementSystem';

/** Radians a drifting home's heading wanders per square root of a second, at
 *  most. Scaling by the root keeps the path alike at any update rate. */
export const DRIFT_TURN = 0.4;
/** Metres ahead a drifting home checks that it stays in the habitat. */
export const DRIFT_PROBE = 3;
/** Places tried, furthest first, as a disturbed home moves clear of a threat. */
const CLEAR_STEPS = 4;
/** rad/s a home turns at as it comes away from the edge of its habitat. */
export const EDGE_TURN = 0.5;
/** m/s a home moves at, at most, as it follows its group's hunt. */
export const FOLLOW_SPEED = 8;

/** Seconds a home rests, then seconds it travels, each picked in its range. */
export interface HomeCycle {
  settle: [number, number];
  travel: [number, number];
}

/**
 * The home a group of creatures wanders round. A drifting home moves slowly
 * along a wandering heading, so the group moves together. It goes anywhere
 * inside the habitat, and turns away from its edge over a few seconds. With
 * a `cycle` it rests and travels by turns, resting first unless `joinCycle`
 * puts it elsewhere.
 */
export class HerdHome {
  x: number;
  z: number;
  heading: number;
  cycle: HomeCycle | null = null;
  /** Resting, in its cycle. */
  resting = false;
  /** Seconds left of the current rest or travel. */
  timer = 0;
  /** Radians left of its turn away from the edge of its habitat. */
  private turn = 0;
  /** Followed a hunt out of its habitat. */
  private away = false;
  /** Where it last was inside its habitat, to head back to after a hunt. */
  private backX: number;
  private backZ: number;

  constructor(
    readonly originX: number,
    readonly originZ: number,
    heading: number,
    /** m/s. 0 keeps the home at its origin. */
    readonly speed: number,
    private readonly habitat: Habitat,
    private readonly random: () => number = Math.random
  ) {
    this.x = this.backX = originX;
    this.z = this.backZ = originZ;
    this.heading = heading;
  }

  /**
   * Puts the home at a random point of its cycle: resting or travelling in
   * proportion to how long each lasts, partway through. For a group the player
   * comes across, which has been going for some time already.
   */
  joinCycle(): void {
    const { cycle } = this;
    if (!cycle) return;
    const settle = (cycle.settle[0] + cycle.settle[1]) / 2;
    const travel = (cycle.travel[0] + cycle.travel[1]) / 2;
    this.resting = this.random() * (settle + travel) < settle;
    const [min, max] = this.resting ? cycle.settle : cycle.travel;
    this.timer = (min + this.random() * (max - min)) * this.random();
  }

  /**
   * Turns away from a threat at (x, z) and, if resting, ends the rest and
   * travels, so a spooked group moves on. A home within `clear` metres of the
   * threat moves out to that distance, as far as the habitat allows, so the
   * group does not head back past the threat once it has fled. Call it once
   * as the group takes fright, not each frame, so the habitat can still turn it.
   */
  disturb(x: number, z: number, clear = 0): void {
    if (this.speed <= 0) return;
    const awayX = this.x - x;
    const awayZ = this.z - z;
    this.heading = Math.atan2(awayX, awayZ);
    this.turn = 0;
    const distance = Math.hypot(awayX, awayZ);
    if (distance < clear) {
      const sin = Math.sin(this.heading);
      const cos = Math.cos(this.heading);
      for (let step = CLEAR_STEPS; step > 0; step--) {
        const reach = distance + ((clear - distance) * step) / CLEAR_STEPS;
        const toX = x + sin * reach;
        const toZ = z + cos * reach;
        if (!this.habitat.canBe(toX, toZ)) continue;
        this.x = toX;
        this.z = toZ;
        break;
      }
    }
    const { cycle } = this;
    if (!cycle || !this.resting) return;
    this.resting = false;
    const [min, max] = cycle.travel;
    this.timer = min + this.random() * (max - min);
  }

  /**
   * Moves toward (x, z) at FOLLOW_SPEED, in place of its own drift, so the
   * group's home goes with its hunt. A swimmer's home goes anywhere it can
   * pass, and heads back into its habitat once the hunt ends; any other stays
   * inside its habitat.
   */
  follow(x: number, z: number, dt: number): void {
    const dx = x - this.x;
    const dz = z - this.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= 0 || dt <= 0) return;
    const step = Math.min(distance, FOLLOW_SPEED * dt) / distance;
    const toX = this.x + dx * step;
    const toZ = this.z + dz * step;
    const { habitat } = this;
    const wide = habitat.swims && habitat.canPass;
    if (!(wide ? habitat.canPass!(toX, toZ) : habitat.canBe(toX, toZ))) return;
    if (habitat.canBe(this.x, this.z)) {
      this.backX = this.x;
      this.backZ = this.z;
    }
    this.x = toX;
    this.z = toZ;
    this.away = !habitat.canBe(toX, toZ);
  }

  /** Whether it is moving now. */
  get moving(): boolean {
    return this.speed > 0 && !this.resting;
  }

  update(dt: number): void {
    if (this.speed <= 0 || dt <= 0) return;
    if (this.away) {
      this.goBack(dt);
      return;
    }
    const { cycle } = this;
    if (cycle) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.resting = !this.resting;
        const [min, max] = this.resting ? cycle.settle : cycle.travel;
        this.timer = min + this.random() * (max - min);
      }
      if (this.resting) return;
    }

    if (this.turn !== 0) {
      const step =
        Math.sign(this.turn) * Math.min(Math.abs(this.turn), EDGE_TURN * dt);
      this.heading = wrapAngle(this.heading + step);
      this.turn -= step;
    } else
      this.heading = wrapAngle(
        this.heading + (this.random() * 2 - 1) * DRIFT_TURN * Math.sqrt(dt)
      );

    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    if (
      !this.habitat.canBe(
        this.x + sin * DRIFT_PROBE,
        this.z + cos * DRIFT_PROBE
      )
    ) {
      if (this.turn === 0)
        this.turn =
          (this.random() < 0.5 ? -1 : 1) *
          Math.PI *
          (0.5 + this.random() * 0.5);
      return;
    }

    const step = this.speed * dt;
    this.x += sin * step;
    this.z += cos * step;
  }

  /** Heads back at its speed to where it left its habitat. */
  private goBack(dt: number): void {
    const dx = this.backX - this.x;
    const dz = this.backZ - this.z;
    const distance = Math.hypot(dx, dz);
    const step =
      distance > 0 ? Math.min(distance, this.speed * dt) / distance : 0;
    this.heading = Math.atan2(dx, dz);
    this.turn = 0;
    this.x += dx * step;
    this.z += dz * step;
    this.away = step < 1 && !this.habitat.canBe(this.x, this.z);
  }
}
