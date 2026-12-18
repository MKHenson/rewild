import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { FilterSettings } from '../CreaturePresets';
import { Jaws } from '../Grip';
import { DamageSource } from '../Health';
import { IMovementMode, MovementSystem } from '../MovementSystem';
import { Prey, closestMember, createPreySample } from '../Prey';

/** Outscores inspect, so a visit waits for a bout to end, and loses to hunt,
 *  seek, evade and an alarm. */
export const FILTER_SCORE = 1.75;
/** The overlays that open and close its mouth. */
export const MOUTH_OPEN = 'mouth-open';
export const MOUTH_CLOSE = 'mouth-close';
/** Seconds between looks for a school. */
const SEARCH_INTERVAL = 1;
/** Seconds it skims toward each point, picked in this range. */
const SKIM_LEG: [number, number] = [10, 20];
/** Points it tries for one inside its habitat. */
const SKIM_TRIES = 6;
/** Metres from its skim depth within which it opens its mouth. */
const OPEN_DEPTH = 1;
/** Metres from a school's nearest member within which it opens its mouth. */
const OPEN_NEAR = 8;

/**
 * Feeds in bouts with its mouth open. Through a bout it skims the surface
 * toward points round its home, and turns to swim through a school it feeds
 * on whenever one is near, taking the members that come within `gulp` of its
 * mouth. A bout ends on time, once it has eaten its meal, or on a fright.
 */
export class Filter implements IMovementMode {
  readonly name = 'filter';
  /** Seconds left of its bout; 0 between bouts. */
  bout = 0;
  /** Seconds until its next bout. NaN until its first step picks it. */
  wait = NaN;
  /** Members taken this bout. */
  eaten = 0;
  /** The school it swims through, if any. */
  prey: Prey | null = null;
  mouthOpen = false;

  private search = 0;
  private leg = 0;
  private goalX = 0;
  private goalZ = 0;
  /** Members it may take now, filled at `rate` a second. */
  private budget = 0;
  private skimming = false;
  private jaws: Jaws | null = null;
  private readonly sample = createPreySample();
  private readonly mouth = new Vector3();
  private readonly member = new Vector3();

  constructor(
    readonly settings: FilterSettings,
    private readonly source: DamageSource
  ) {}

  get feeding(): boolean {
    return this.bout > 0;
  }

  /** Starts a bout at its next step. */
  hurry(): void {
    this.wait = 0;
  }

  score(system: MovementSystem): number {
    const { settings } = this;
    const dt = system.dt;
    if (Number.isNaN(this.wait))
      this.wait = pick(settings.every, system.random()) * system.random();
    if (!this.feeding) {
      this.wait -= dt;
      if (this.wait > 0 || !calm(system)) return 0;
      this.start(system);
    }
    this.bout -= dt;
    if (this.bout <= 0 || this.eaten >= settings.meal || !calm(system)) {
      this.end(system);
      return 0;
    }
    return FILTER_SCORE;
  }

  enter(system: MovementSystem): void {
    system.hover = false;
    this.leg = 0;
    this.search = 0;
  }

  exit(system: MovementSystem): void {
    this.close(system);
    this.skim(system, false);
    this.prey = null;
  }

  update(dt: number, system: MovementSystem): void {
    const { settings } = this;
    this.budget = Math.min(
      Math.max(1, settings.rate),
      this.budget + settings.rate * dt
    );
    this.mouthAt(system);

    this.search -= dt;
    if (this.search <= 0) {
      this.search = SEARCH_INTERVAL;
      this.prey = this.find(system);
    }
    const { prey, sample, mouth } = this;
    if (prey && closestMember(prey, mouth.x, mouth.y, mouth.z, sample)) {
      this.skim(system, false);
      system.aimAt(sample.y);
      system.steerTo(sample.x, sample.z, settings.speed, false);
      if (sample.distance < OPEN_NEAR) this.open(system);
      else this.close(system);
      if (this.mouthOpen) this.gulp(system, prey);
      return;
    }
    this.prey = null;
    this.skim(system, true);
    this.leg -= dt;
    if (this.leg <= 0 || system.arrived) this.nextLeg(system);
    system.steerTo(this.goalX, this.goalZ, settings.speed);
    const surface = system.habitat.surface?.(system.x, system.z, system.probe);
    if (surface == null) return;
    const depth = surface - system.surfaceDepth - system.y;
    if (Math.abs(depth) < OPEN_DEPTH) this.open(system);
  }

  serialize(): BehaviourState {
    return { wait: this.feeding ? 0 : this.wait };
  }

  restore(state: BehaviourState): void {
    this.bout = 0;
    this.prey = null;
    this.mouthOpen = false;
    if (typeof state.wait === 'number') this.wait = state.wait;
  }

  private start(system: MovementSystem): void {
    this.bout = pick(this.settings.length, system.random());
    this.eaten = 0;
    this.budget = 0;
  }

  private end(system: MovementSystem): void {
    this.bout = 0;
    this.eaten = 0;
    this.prey = null;
    this.wait = pick(this.settings.every, system.random());
  }

  /** The school it feeds on nearest it, for its appetite, inside its
   *  habitat. */
  private find(system: MovementSystem): Prey | null {
    const { settings, sample } = this;
    const found = system.world.nearestPrey(
      system.x,
      system.y,
      system.z,
      settings.prey,
      settings.radius,
      sample,
      system.habitat
    );
    return found ? sample.prey : null;
  }

  /** Takes the members within `gulp` of its mouth, as `budget` allows. */
  private gulp(system: MovementSystem, prey: Prey): void {
    const { mouth, member } = this;
    const reach = this.settings.gulp * system.scale;
    for (let i = prey.count - 1; i >= 0 && this.budget >= 1; i--) {
      if (!prey.position(i, member)) continue;
      if (member.distanceTo(mouth) > reach) continue;
      if (!prey.damage(i, 1, this.source)) continue;
      this.eaten++;
      this.budget--;
    }
  }

  /** Picks a point round its home inside its habitat to skim toward. */
  private nextLeg(system: MovementSystem): void {
    const { roam } = this.settings;
    this.leg = pick(SKIM_LEG, system.random());
    for (let i = 0; i < SKIM_TRIES; i++) {
      const angle = system.random() * Math.PI * 2;
      const distance = roam * Math.sqrt(system.random());
      const x = system.homeX + Math.sin(angle) * distance;
      const z = system.homeZ + Math.cos(angle) * distance;
      if (!system.habitat.canBe(x, z)) continue;
      this.goalX = x;
      this.goalZ = z;
      return;
    }
    this.goalX = system.homeX;
    this.goalZ = system.homeZ;
  }

  /** Keeps its pivot at its skim depth, or lets go of it. */
  private skim(system: MovementSystem, on: boolean): void {
    if (on) system.surfaceDepth = this.settings.skim * system.scale;
    else if (this.skimming) system.surfaceDepth = NaN;
    this.skimming = on;
  }

  private mouthAt(system: MovementSystem): void {
    const { settings } = this;
    const jaws = (this.jaws ??= new Jaws(
      system,
      settings.mouth,
      settings.drop,
      this.name
    ));
    jaws.at(this.mouth);
  }

  private open(system: MovementSystem): void {
    if (this.mouthOpen) return;
    this.mouthOpen = true;
    system.animator?.overlay?.(MOUTH_OPEN, true);
  }

  private close(system: MovementSystem): void {
    if (!this.mouthOpen) return;
    this.mouthOpen = false;
    system.animator?.overlay?.(MOUTH_CLOSE);
  }
}

/** Not frightened, and in the water. */
function calm(system: MovementSystem): boolean {
  return system.alarmTime <= 0 && !system.stranded;
}

function pick([min, max]: [number, number], t: number): number {
  return min + t * (max - min);
}

/** The filter mode of a movement system, if it has one. */
export function filterOf(system: MovementSystem): Filter | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Filter) return modes[i] as Filter;
  return null;
}
