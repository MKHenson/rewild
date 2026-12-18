import { Vector3 } from 'rewild-common';
import { Habitat } from './Habitat';
import { DamageSource } from './Health';
import {
  Prey,
  PreyRange,
  PreySample,
  closestMember,
  createPreySample,
  inRange,
} from './Prey';
import { School } from './School';
import { SchoolHuntSettings } from './SchoolFishPresets';
import { Threat } from './Threats';

/** Seconds between looks for prey while none is near. */
export const LOOK_INTERVAL = 2;
/** Seconds between one member's picks of the prey it chases. */
export const RETARGET_INTERVAL = 0.5;

const _middle = new Vector3();
const _prey = new Vector3();

/**
 * A school hunting other schools. Rested, it looks round its home for prey;
 * then its home follows the prey member nearest its own middle, so it keeps
 * up with prey that scatters. Each member picks the prey nearest it within
 * `sight`, chases it and catches it within `reach`; a member with none in
 * sight swims for the school's chase point. The hunt ends once it is fed or
 * runs out, the prey is gone or out of its habitat, or the school takes
 * fright. While it hunts it is a threat to its prey from each of its members.
 * Far off and out of sight it chases only as a whole, and catches nothing.
 */
export class SchoolHunt {
  /** The school it chases, or null while it rests. */
  target: Prey | null = null;
  /** Prey caught in this hunt. */
  caught = 0;
  /** Seconds left of its rest. */
  resting: number;
  /** Seconds into the hunt. */
  time = 0;
  readonly threat: Threat;

  /** The prey member each member chases, or -1. */
  private readonly preyOf: Int32Array;
  private cooldown = 0;
  /** Some member has prey of its own. */
  private aimed = false;
  private cursor = 0;
  private due = 0;
  private readonly sample: PreySample = createPreySample();
  /** Where it hunts: any water its habitat lets it pass. */
  private readonly range: PreyRange;

  constructor(
    readonly settings: SchoolHuntSettings,
    readonly school: School,
    habitat: Habitat,
    private readonly source: DamageSource,
    private readonly random: () => number = Math.random
  ) {
    this.range = habitat.canPass
      ? {
          canBe: (x, z) => habitat.canPass!(x, z),
          surface: habitat.surface?.bind(habitat),
          heightRange: habitat.heightRange?.bind(habitat),
        }
      : habitat;
    this.resting = settings.rest[1] * random();
    this.preyOf = new Int32Array(Math.max(1, school.capacity)).fill(-1);
    const { prey } = settings;
    this.threat = {
      fright: settings.fright,
      frightens: (kind) => !!prey[kind],
      position: (out) => {
        if (!this.target) return false;
        out.set(school.home.x, school.homeY, school.home.z);
        return true;
      },
      nearest: (x, y, z, reach, out) =>
        !!this.target && school.nearestMember(x, y, z, reach, out) >= 0,
    };
  }

  get hunting(): boolean {
    return this.target !== null;
  }

  /** Members chasing prey of their own. */
  get chasers(): number {
    let n = 0;
    for (let i = 0; i < this.school.count; i++)
      if (this.school.aim[i] === 1) n++;
    return n;
  }

  update(dt: number): void {
    const { school, settings } = this;
    if (school.count === 0 || school.state === 'waiting') {
      this.stop();
      return;
    }
    if (!this.target) {
      this.resting -= dt;
      if (this.resting > 0 || school.state === 'evade') return;
      this.look();
      return;
    }

    const { target, sample } = this;
    this.time += dt;
    if (
      school.state === 'evade' ||
      this.time > settings.length ||
      this.caught >= settings.meal ||
      !school.middle(_middle) ||
      !closestMember(target, _middle.x, _middle.y, _middle.z, sample) ||
      !inRange(this.range, sample.x, sample.y, sample.z)
    ) {
      this.stop();
      return;
    }
    school.chase = true;
    school.chaseX = sample.x;
    school.chaseY = sample.y;
    school.chaseZ = sample.z;
    school.chaseSpeed = settings.speed;
    school.chasePull = settings.pull;
    this.cooldown -= dt;
    if (school.asPoint) {
      this.letGo();
      return;
    }
    this.retarget(target, dt);
    this.chaseEach(target);
  }

  /** Ends its rest, so it looks for prey now. */
  hurry(): void {
    if (!this.target) this.resting = 0;
  }

  /** Ends the hunt, if it hunts, and rests. */
  stop(): void {
    if (!this.target) return;
    this.target = null;
    const { school } = this;
    school.chase = false;
    this.letGo();
    const [min, max] = this.settings.rest;
    this.resting = min + this.random() * (max - min);
  }

  /** Clears every member's own prey, so the school chases only as a whole. */
  private letGo(): void {
    if (!this.aimed) return;
    this.aimed = false;
    this.school.aim.fill(0);
    this.preyOf.fill(-1);
  }

  /** Starts a hunt on the prey it wants most round its home, if any. */
  private look(): void {
    const { school, settings, sample } = this;
    const found = school.world.nearestPrey(
      school.home.x,
      school.homeY,
      school.home.z,
      settings.prey,
      settings.radius,
      sample,
      this.range
    );
    if (!found || !sample.prey) {
      this.resting = LOOK_INTERVAL;
      return;
    }
    this.target = sample.prey;
    this.time = 0;
    this.caught = 0;
    this.cooldown = 0;
    this.due = 0;
    this.preyOf.fill(-1);
  }

  /** Lets the members due pick the prey nearest them within sight, so each
   *  picks again every RETARGET_INTERVAL seconds. */
  private retarget(target: Prey, dt: number): void {
    const { school, settings, sample, preyOf } = this;
    const { count } = school;
    this.due += (count * dt) / RETARGET_INTERVAL;
    let n = Math.min(count, Math.floor(this.due));
    this.due -= n;
    while (n-- > 0) {
      if (this.cursor >= count) this.cursor = 0;
      const i = this.cursor++;
      const found = closestMember(
        target,
        school.px[i] + school.offsetX,
        school.py[i] + school.offsetY,
        school.pz[i] + school.offsetZ,
        sample
      );
      preyOf[i] =
        found && sample.distance <= settings.sight ? sample.index : -1;
    }
  }

  /** Points each member at its prey, and lets the first within reach catch
   *  it, as the school's rate allows. */
  private chaseEach(target: Prey): void {
    const { school, settings, preyOf } = this;
    this.aimed = true;
    const reach = settings.reach + (target.radius ?? 0);
    for (let i = 0; i < school.count; i++) {
      const p = preyOf[i];
      if (p < 0 || p >= target.count || !target.position(p, _prey)) {
        preyOf[i] = -1;
        school.aim[i] = 0;
        continue;
      }
      school.aim[i] = 1;
      school.aimX[i] = _prey.x - school.offsetX;
      school.aimY[i] = _prey.y - school.offsetY;
      school.aimZ[i] = _prey.z - school.offsetZ;
      if (this.cooldown > 0 || school.asPoint) continue;
      const gap = Math.hypot(
        school.px[i] - school.aimX[i],
        school.py[i] - school.aimY[i],
        school.pz[i] - school.aimZ[i]
      );
      if (gap > reach || !target.damage(p, 1, this.source)) continue;
      this.caught++;
      this.cooldown = 1 / settings.rate;
      preyOf[i] = -1;
      school.aim[i] = 0;
    }
  }
}
