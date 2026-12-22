import { Vector3 } from 'rewild-common';
import { BehaviourState } from 'rewild-routing';
import { DEFAULT_SET } from '../../animation/AnimationController';
import { Attack } from '../Attack';
import { AttackSettings, HuntSettings } from '../CreaturePresets';
import { Jaws } from '../Grip';
import { DamageSource } from '../Health';
import { IMovementMode, MovementSystem, wrapAngle } from '../MovementSystem';
import type { CreatureGroup } from '../CreatureGroup';
import {
  Appetite,
  PLAYER_PREY,
  Prey,
  PreyRange,
  closestMember,
  createPreySample,
  inRange,
} from '../Prey';

/** Outscores roam and wander, and loses to seek, evade and an alarm, so a
 *  hunter that is itself hunted flees. */
export const HUNT_SCORE = 1.8;
/** Seconds between looks for prey while it rests. */
export const HUNT_SEARCH_INTERVAL = 0.5;
/** Radians off its heading it steers at most in one step, so it turns at
 *  full rate without slowing for the turn. */
const TURN_STEP = 0.5;
/** Metres ahead it steers at, past any arrival. */
const STEER_AHEAD = 10;
/** Radians off its prey it counts as facing it, and starts its run. */
const FACING = 0.2;
/** Radians off its prey within which it turns the short way to face it.
 *  Past this it turns either way by chance. */
const SHORT_TURN = Math.PI / 4;
/** Metres from its spot it counts as there. */
const AT_SPOT = 2;
/** Seconds over its move to its spot, or its turn, it allows before it
 *  gives up on it. */
const PHASE_SLACK = 2;
/** Spots round its prey it tries before it takes one outside its habitat. */
const SPOT_TRIES = 6;
/** Radians between the sides pack members take, so any number spreads
 *  round the prey without bunching. */
const PACK_SPREAD = Math.PI * (3 - Math.sqrt(5));
/** Radians either way a pack member's spot wanders from its side. */
const PACK_JITTER = Math.PI / 6;
/** Seconds a called pack member takes to answer, picked in this range. */
export const PACK_ANSWER: [number, number] = [0.5, 4];
/** Mean fullness of a pack's group under which it grows hungry, and at which
 *  it is fed again. */
export const GROUP_HUNGRY = 0.5;
export const GROUP_FULL = 0.85;
/** Metres a pack member snatches prey within on its own while its group is
 *  fed, and metres past which it lets the snatch go. */
export const SNATCH_RADIUS = 10;
const SNATCH_RELEASE = 20;
/** Share of its speed a blow it lands knocks the prey on at, and m/s at the
 *  least. */
const KNOCK_SHARE = 0.5;
const KNOCK_MIN = 1;

/** A hunt members of one group share: the prey, and the side each takes. */
export class PackHunt {
  /** Members that have joined, so the next takes the next side. */
  size = 0;

  /** The prey got away, and every member lets it go. */
  lost = false;

  constructor(
    readonly prey: Prey,
    /** Radians round the prey of the first member's side. */
    readonly side: number,
    /** Turned on what hurt a member, so it does not stop as they fill. */
    readonly defend = false
  ) {}
}

export type HuntPhase =
  | 'rest'
  | 'place'
  | 'turn'
  | 'run'
  | 'feed'
  | 'drag'
  | 'bolt';

/**
 * Hunts prey from the world's prey: after a rest it picks the prey it wants
 * most within reach and inside its habitat. Then, run by run, it moves fast to
 * a spot `standoff` metres from the prey on its own side, sweeps round to face
 * it, and charges the nearest member, attacking as it comes within reach. A
 * run ends on a bite, as it passes its target, or on time. A kill, its last
 * run or losing the prey ends the hunt and starts a rest.
 *
 * Prey that leaves a body with bites on it is eaten bite by bite: the kill
 * is the first, then it and any other hunter of that kind circle the body
 * and feed on it, each bite filling it by its share of the meal, until it is
 * full or the body is gone.
 *
 * It digests as it goes, and a kill fills it by the meal its kind makes. Past
 * its rest, each look for prey starts a hunt by a chance that grows with its
 * hunger, and the hungrier it is the further it looks. A full one does not
 * hunt.
 *
 * With `pack` set, a group hunts together: no member starts a hunt alone
 * until the group's mean fullness falls under GROUP_HUNGRY. The group is then
 * hungry until its mean reaches GROUP_FULL: each member hunts any prey it
 * finds without rest, the one that picks prey calls the members within
 * `pack` metres, and each joins a moment later by its appetite for the prey.
 * Pack members run from sides spread round the prey.
 * One out of reach of the pack does not hunt, and rejoins its group first.
 * While the group is fed, a hungry member may snatch prey within
 * SNATCH_RADIUS with a single run.
 *
 * With the attack's `grab`, a blow that does not kill may take prey that can
 * be held in its jaws. It drags it down toward a spot away from where it took
 * it, shaking its head as it goes without further harm, until it lets go on time or at the spot, or the
 * prey struggles free. Then it runs at it again.
 *
 * A blow it lands on a creature bumps both: it loses most of its speed, and
 * knocks its prey aside.
 *
 * With `nerve`, each run at the player may fail it, more likely the smaller
 * it is and the less hurt the player: it bolts off and down instead, and then
 * comes back to run again by its `bolt.back` chance, or ends its hunt. With
 * `lose`, prey far enough from it and every hunter of its pack may get away:
 * the whole pack lets it go and leaves it be a while. `wounded` and
 * `carrion` add to its appetite for hurt prey and for bodies.
 */
export class Hunt implements IMovementMode {
  readonly name = 'hunt';
  phase: HuntPhase = 'rest';
  /** Seconds left of the phase. NaN until the first rest is picked. */
  timer = NaN;
  runsLeft = 0;
  /** Members it has killed. */
  kills = 0;
  /** 0 empty to 1 full. NaN until its first step picks one at random. */
  fullness = NaN;
  prey: Prey | null = null;
  readonly attack: Attack;

  /** The group hunt it is in, if any. */
  pack: PackHunt | null = null;
  /** A pack hunt it has been called to and will join. */
  private called: PackHunt | null = null;
  /** Seconds until it answers its call. */
  private answer = 0;

  private search = 0;
  private hurried = false;
  /** This hunt is a single run at prey close by, while its group is fed. */
  snatch = false;
  /** Its turn in its pack, which sets its side. */
  private slot = 0;
  private spotX = 0;
  private spotZ = 0;
  private turnSign = 1;
  /** Metres to the nearest member at the last step of a run. */
  private lastDistance = Infinity;
  private readonly sample = createPreySample();
  private readonly centre = new Vector3();
  private wideRange: PreyRange | null = null;
  private jaws: Jaws | null = null;
  /** Seconds until the next shake of what it holds. */
  private shakeTimer = 0;
  /** Seconds until it may grab again. */
  private grabCooling = 0;
  private dragX = 0;
  private dragZ = 0;
  /** It is on its way back after a bolt, as far off as it went. */
  private returning = false;
  /** It or its pack has closed within `lose.distance` of its prey. */
  private closed = false;
  /** Prey that got away, and seconds it leaves it be for. */
  private ignored: Prey | null = null;
  private ignoreTime = 0;
  /** Its appetite at the growth it was last worked out for. */
  private sized: Appetite | null = null;
  private sizedGrowth = NaN;

  constructor(
    readonly settings: HuntSettings,
    attack: AttackSettings,
    private readonly source: DamageSource
  ) {
    this.attack = new Attack(attack);
  }

  /** 1 empty to 0 full. */
  get hunger(): number {
    return Number.isNaN(this.fullness) ? 0 : 1 - this.fullness;
  }

  /** Its appetite at its size, eased from `prey` to `grown`. */
  appetite(system: MovementSystem): Appetite {
    const { prey, grown } = this.settings;
    if (!grown) return prey;
    const growth = system.growth;
    if (this.sized && growth === this.sizedGrowth) return this.sized;
    const sized: Appetite = {};
    for (const kind in prey) sized[kind] = prey[kind];
    for (const kind in grown) {
      const small = prey[kind] ?? 0;
      sized[kind] = small + (grown[kind] - small) * growth;
    }
    this.sized = sized;
    this.sizedGrowth = growth;
    return sized;
  }

  /** Whether it is hunting `prey` now. */
  hunting(prey: Prey): boolean {
    return this.prey === prey && this.phase !== 'rest';
  }

  /**
   * Turns on `prey` whatever its hunger or appetite, as on what hurt it. A
   * pack hunter calls its group within `pack` metres whatever theirs. False
   * when `prey` is out of its reach.
   */
  retaliate(system: MovementSystem, prey: Prey): boolean {
    if (this.hunting(prey)) return true;
    const { centre, settings } = this;
    if (prey.count <= 0 || !prey.centre(centre)) return false;
    if (
      !inRange(
        this.range(system),
        centre.x,
        centre.y,
        centre.z,
        settings.dive ?? Infinity
      )
    )
      return false;
    this.prey = prey;
    this.pack = null;
    this.called = null;
    this.hurried = false;
    this.snatch = false;
    this.runsLeft = settings.runs;
    if (settings.pack && system.group) this.lead(system, true);
    this.startPlace(system);
    return true;
  }

  /** Ends its rest, and its next look for prey hunts whatever its hunger. */
  hurry(): void {
    if (this.phase === 'rest') this.timer = 0;
    this.search = 0;
    this.hurried = true;
  }

  score(system: MovementSystem): number {
    const dt = system.dt;
    this.grabCooling = Math.max(0, this.grabCooling - dt);
    this.ignoreTime = Math.max(0, this.ignoreTime - dt);
    if (Number.isNaN(this.fullness)) this.fullness = system.random();
    this.fullness = Math.max(0, this.fullness - dt / this.settings.digest);
    const group = this.packGroup(system);
    const hungry = !!group && groupHungry(group);
    if (this.phase === 'rest' && this.called) {
      this.answer -= dt;
      if (this.answer > 0) return 0;
      const pack = this.called;
      this.called = null;
      return this.join(system, pack) ? HUNT_SCORE : 0;
    }
    if (this.phase === 'rest') {
      if (Number.isNaN(this.timer)) this.rest(system);
      this.timer -= dt;
      this.search -= dt;
      if ((this.timer > 0 && !hungry) || this.search > 0) return 0;
      this.search = HUNT_SEARCH_INTERVAL;
      let snatch = false;
      if (!this.hurried) {
        if (!group) {
          if (!this.eager(system, this.hunger)) return 0;
        } else {
          const on = group.pack;
          const reach = this.settings.pack!;
          if (on && packActive(group.members, on)) {
            if (!packNear(group.members, on, system, reach)) return 0;
          }
          if (!hungry) {
            if (!this.eager(system, this.hunger)) return 0;
            snatch = true;
          }
        }
      }
      if (!this.pick(system, snatch)) return 0;
      this.hurried = false;
      return HUNT_SCORE;
    }
    if (!this.follow(system) || this.packFed(system)) {
      this.end(system);
      return 0;
    }
    if (this.escaped(system)) {
      this.ignored = this.prey;
      this.ignoreTime = this.settings.lose!.forget;
      this.end(system);
      return 0;
    }
    if (this.phase !== 'feed' && this.onBody()) this.startFeed(system);
    return HUNT_SCORE;
  }

  enter(system: MovementSystem): void {
    system.dive = this.settings.dive ?? Infinity;
    system.rise = Infinity;
    system.steep = true;
    system.wide = !!system.habitat.swims;
  }

  exit(system: MovementSystem): void {
    if (this.phase === 'drag') this.letGo(system, false);
    system.dive = 0;
    system.rise = 0;
    system.steep = false;
    system.wide = false;
    if (this.settings.locomotion) system.animator?.setLocomotion(DEFAULT_SET);
  }

  update(dt: number, system: MovementSystem): void {
    if (this.attack.update(dt)) this.strike(system);
    if (!this.prey) return;
    this.timer -= dt;

    if (this.phase === 'place') this.place(system);
    else if (this.phase === 'turn') this.turn(system);
    else if (this.phase === 'run') this.run(system);
    else if (this.phase === 'feed') this.feed(system);
    else if (this.phase === 'drag') this.drag(system);
    else if (this.phase === 'bolt') this.bolt(system);
  }

  serialize(): BehaviourState {
    return {
      phase: 'rest',
      timer: this.phase === 'rest' ? this.timer : 0,
      fullness: this.fullness,
    };
  }

  restore(state: BehaviourState): void {
    if (this.jaws) this.jaws.holding = false;
    this.phase = 'rest';
    this.prey = null;
    this.pack = null;
    this.called = null;
    if (typeof state.timer === 'number') this.timer = state.timer;
    if (typeof state.fullness === 'number') this.fullness = state.fullness;
  }

  /** Whether this look for prey starts a hunt: at `eagerness` a second,
   *  scaled by `hunger`. */
  private eager(system: MovementSystem, hunger: number): boolean {
    const rate = this.settings.eagerness * hunger;
    return system.random() < 1 - Math.exp(-rate * HUNT_SEARCH_INTERVAL);
  }

  /**
   * Where it may hunt: for a swimmer, any water its habitat lets it pass, so
   * only water too shallow to swim in stops it; else its habitat.
   */
  private range(system: MovementSystem): PreyRange {
    const { habitat } = system;
    if (!habitat.swims || !habitat.canPass) return habitat;
    if (!this.wideRange)
      this.wideRange = {
        canBe: (x, z) => habitat.canPass!(x, z),
        surface: habitat.surface?.bind(habitat),
        heightRange: habitat.heightRange?.bind(habitat),
      };
    return this.wideRange;
  }

  /** Its group, when it hunts with one. */
  private packGroup(system: MovementSystem) {
    const { group } = system;
    return this.settings.pack && group && group.members.length > 1
      ? group
      : null;
  }

  /** Whether its pack's group has eaten its fill, so the hunt stops. */
  private packFed(system: MovementSystem): boolean {
    const { pack } = this;
    if (!pack || pack.defend || !system.group) return false;
    return groupFullness(system.group.members) >= GROUP_FULL;
  }

  /** Picks prey to hunt, only within SNATCH_RADIUS for a `snatch`. False
   *  when none is near. */
  private pick(system: MovementSystem, snatch = false): boolean {
    const { sample, settings } = this;
    const radius = snatch
      ? SNATCH_RADIUS
      : settings.radius +
        this.hunger *
          ((settings.starvingRadius ?? settings.radius) - settings.radius);
    if (
      !system.world.nearestPrey(
        system.x,
        system.y,
        system.z,
        this.appetite(system),
        radius,
        sample,
        this.range(system),
        this.settings.dive ?? Infinity,
        this.settings
      )
    )
      return false;
    if (this.ignores(sample.prey)) return false;
    this.prey = sample.prey;
    this.centre.set(sample.x, sample.y, sample.z);
    this.snatch = snatch;
    this.runsLeft = snatch ? 1 : settings.runs;
    if (!snatch && settings.pack && system.group) this.lead(system);
    this.startPlace(system);
    return true;
  }

  /** Joins its group's pack hunt if one is on near it, else starts one and
   *  calls the members within `pack` metres: by their appetite, or all of
   *  them to `defend` it. */
  private lead(system: MovementSystem, defend = false): void {
    const group = system.group!;
    const on = group.pack;
    const reach = this.settings.pack!;
    if (
      on &&
      on.prey.count > 0 &&
      (!defend || on.prey === this.prey) &&
      packNear(group.members, on, system, reach)
    ) {
      this.enterPack(on);
      this.prey = on.prey;
      on.prey.centre(this.centre);
      return;
    }
    const { centre } = this;
    const pack = new PackHunt(
      this.prey!,
      Math.atan2(system.x - centre.x, system.z - centre.z),
      defend
    );
    group.pack = pack;
    this.enterPack(pack);
    const { members } = group;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      if (member === system) continue;
      const hunt = huntOf(member);
      if (!hunt || hunt.phase !== 'rest' || hunt.called) continue;
      if (member.distanceTo(system.x, system.y, system.z) > reach) continue;
      const appetite = hunt.appetite(member)[pack.prey.kind] ?? 0;
      if (!defend && member.random() >= Math.min(1, appetite)) continue;
      hunt.call(member, pack);
    }
  }

  /** Calls it to a pack hunt, which it joins a moment later. */
  call(system: MovementSystem, pack: PackHunt): void {
    this.called = pack;
    const [min, max] = PACK_ANSWER;
    this.answer = min + system.random() * (max - min);
  }

  /** Answers a pack mate's call: hunts its prey from the next side. False
   *  once the prey is gone. */
  join(system: MovementSystem, pack: PackHunt): boolean {
    if (this.ignores(pack.prey)) return false;
    if (pack.prey.count <= 0 || !pack.prey.centre(this.centre)) return false;
    this.prey = pack.prey;
    this.runsLeft = this.settings.runs;
    this.hurried = false;
    this.snatch = false;
    this.enterPack(pack);
    this.startPlace(system);
    return true;
  }

  private enterPack(pack: PackHunt): void {
    this.pack = pack;
    this.slot = pack.size++;
  }

  /** Reads where the prey is. False once it is gone, out of reach, or has
   *  left where it can follow, as the player climbing out of the sea. */
  private follow(system: MovementSystem): boolean {
    const { prey, centre } = this;
    if (!prey || prey.count <= 0 || !prey.centre(centre)) return false;
    if (
      !inRange(
        this.range(system),
        centre.x,
        centre.y,
        centre.z,
        this.settings.dive ?? Infinity
      )
    )
      return false;
    if (this.phase === 'bolt' || this.returning) return true;
    const distance =
      prey.count === 1
        ? prey.distance(0, system.x, system.y, system.z)
        : system.distanceTo(centre.x, centre.y, centre.z);
    return distance < (this.snatch ? SNATCH_RELEASE : this.settings.release);
  }

  private place(system: MovementSystem): void {
    const { spotX, spotZ } = this;
    system.aimAt(this.centre.y);
    this.head(system, this.bearing(system, spotX, spotZ), this.settings.speed);
    const there = Math.hypot(system.x - spotX, system.z - spotZ) < AT_SPOT;
    if (there || this.timer <= 0) this.startTurn(system);
  }

  private turn(system: MovementSystem): void {
    const { centre } = this;
    const bearing = this.bearing(system, centre.x, centre.z);
    if (Math.abs(bearing) < FACING || this.timer <= 0) {
      this.startRun(system);
      return;
    }
    system.aimAt(centre.y);
    this.head(system, this.turnSign * Math.PI, this.settings.speed);
  }

  /** Charges the nearest member without slowing, and starts its attack so
   *  the blow lands as the gap, closing at the rate measured, reaches its
   *  reach. */
  private run(system: MovementSystem): void {
    const { sample, attack } = this;
    if (!closestMember(this.prey!, system.x, system.y, system.z, sample)) {
      this.end(system);
      return;
    }
    const dt = system.dt;
    const closing =
      dt > 0 && this.lastDistance < Infinity
        ? Math.max(
            0,
            Math.min(system.speed, (this.lastDistance - sample.distance) / dt)
          )
        : 0;
    this.lastDistance = sample.distance;
    const bearing = this.bearing(system, sample.x, sample.z);
    system.aimAt(sample.y);
    this.head(system, bearing, system.settings.runSpeed);
    const reach = this.reach(system);
    if (
      attack.ready &&
      sample.distance - closing * attack.settings.hitAt <= reach
    )
      attack.start(system.animator);
    const passed = Math.abs(bearing) > Math.PI / 2 && sample.distance > reach;
    if ((passed || this.timer <= 0) && !attack.attacking)
      this.startPlace(system);
  }

  /** Whether its prey has got away: once closed on, further than
   *  `lose.distance` from it and every hunter of its pack, by `lose.chance` a
   *  second. It and its pack let it go together. */
  private escaped(system: MovementSystem): boolean {
    const { lose } = this.settings;
    const { prey, pack, phase } = this;
    if (!lose || !prey || phase === 'feed' || phase === 'drag') return false;
    if (pack?.lost) return true;
    if (this.gap(system, prey) < lose.distance) {
      this.closed = true;
      return false;
    }
    if (!this.closed) return false;
    if (system.random() >= 1 - Math.exp(-lose.chance * system.dt)) return false;
    if (pack) pack.lost = true;
    return true;
  }

  /** Metres from `prey` to the nearest of it and its pack's hunters. */
  private gap(system: MovementSystem, prey: Prey): number {
    let best = preyDistance(prey, system, this.centre);
    const { pack } = this;
    const members = system.group?.members;
    if (!pack || !members) return best;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      if (member === system || huntOf(member)?.pack !== pack) continue;
      best = Math.min(best, preyDistance(prey, member, this.centre));
    }
    return best;
  }

  private ignores(prey: Prey | null): boolean {
    return !!prey && prey === this.ignored && this.ignoreTime > 0;
  }

  /** Metres its blow reaches, grown with its scale if `scaled`. */
  private reach(system: MovementSystem): number {
    const { reach, scaled } = this.attack.settings;
    return scaled ? reach * system.scale : reach;
  }

  /** The blow lands on the member nearest, if it is still within reach. */
  private strike(system: MovementSystem): void {
    const { prey, sample } = this;
    if (!prey) return;
    const { damage, scaled } = this.attack.settings;
    if (!closestMember(prey, system.x, system.y, system.z, sample)) return;
    if (sample.distance > this.reach(system)) return;
    system.sounds?.bite(sample.x, sample.y, sample.z);
    const { index } = sample;
    if ((prey.bites?.(index) ?? 0) > 0) {
      this.eat(system, prey, index);
      return;
    }
    this.bump(system, prey, index);
    if (
      prey.damage(index, scaled ? damage * system.scale : damage, this.source)
    ) {
      this.kills++;
      this.eat(system, prey, index);
    } else if (!this.grab(system, prey, index)) this.startPlace(system);
  }

  /** Its blow lands: it loses most of its speed and knocks member `i` on
   *  from it. */
  private bump(system: MovementSystem, prey: Prey, i: number): void {
    const { sample } = this;
    prey.knock?.(
      i,
      sample.x - system.x,
      sample.z - system.z,
      Math.max(KNOCK_MIN, system.speed * KNOCK_SHARE)
    );
    system.bump();
  }

  /** Takes member `i` in its jaws by its `grab` chance, and starts to drag
   *  it off. False when it does not. */
  private grab(system: MovementSystem, prey: Prey, i: number): boolean {
    const grab = this.attack.settings.grab;
    if (!grab || this.grabCooling > 0 || !prey.grab) return false;
    if (grab.size && system.scale < grab.size) return false;
    if (system.random() >= grab.chance) return false;
    const jaws = (this.jaws ??= new Jaws(
      system,
      grab.mouth,
      grab.drop ?? 0,
      this.name
    ));
    if (!prey.grab(i, jaws, grab.struggle)) return false;
    jaws.holding = true;
    const [near, far] = grab.distance;
    for (let t = 0; t < SPOT_TRIES; t++) {
      const angle = system.random() * Math.PI * 2;
      const distance = near + system.random() * (far - near);
      this.dragX = system.x + Math.sin(angle) * distance;
      this.dragZ = system.z + Math.cos(angle) * distance;
      if (this.range(system).canBe(this.dragX, this.dragZ)) break;
    }
    this.phase = 'drag';
    this.timer = pick(system, grab.hold);
    this.shakeTimer = pick(system, grab.every);
    return true;
  }

  /** Drags what it holds down toward its spot, shaking it, and lets go on
   *  time, at the spot, or once it struggles free. */
  private drag(system: MovementSystem): void {
    const { prey, jaws, sample } = this;
    const grab = this.attack.settings.grab!;
    if (!prey || !jaws || !prey.holds?.(0, jaws)) {
      this.letGo(system, true);
      return;
    }
    const { dragX, dragZ } = this;
    const there = Math.hypot(system.x - dragX, system.z - dragZ) < AT_SPOT;
    if (this.timer <= 0 || there) {
      this.letGo(system, true);
      return;
    }
    system.aimAt(-Infinity);
    this.head(system, this.bearing(system, dragX, dragZ), grab.speed);
    this.shakeTimer -= system.dt;
    if (this.shakeTimer > 0) return;
    this.shakeTimer = pick(system, grab.every);
    system.animator?.play(this.attack.settings.meaning);
    if (closestMember(prey, system.x, system.y, system.z, sample))
      system.sounds?.bite(sample.x, sample.y, sample.z);
  }

  /** Lets go of what it holds. With `again`, it runs at it again once its
   *  grab has cooled. */
  private letGo(system: MovementSystem, again: boolean): void {
    const { jaws, prey } = this;
    if (jaws?.holding) {
      jaws.holding = false;
      if (prey) prey.letGo?.(0, jaws);
    }
    this.grabCooling = this.attack.settings.grab?.cooldown ?? 0;
    if (this.phase === 'drag') this.phase = 'run';
    if (again) this.startPlace(system);
  }

  /** Takes a bite of member `i`'s body, the whole of it for prey that leaves
   *  none, and feeds on what is left unless it is full. */
  private eat(system: MovementSystem, prey: Prey, i: number): void {
    const share = (prey.bites?.(i) ?? 0) > 0 ? prey.eat!(i) : 1;
    const meal =
      this.settings.meals[prey.kind] ?? this.settings.carrion?.meal ?? 0;
    this.fullness = Math.min(1, this.fullness + meal * share);
    if (
      this.fullness >= 1 ||
      (prey.bites?.(i) ?? 0) <= 0 ||
      this.packFed(system)
    )
      this.end(system);
    else if (this.phase !== 'feed') this.startFeed(system);
  }

  /** Whether its prey is a body with bites left on it. */
  private onBody(): boolean {
    const { prey } = this;
    return !!prey && prey.count === 1 && (prey.bites?.(0) ?? 0) > 0;
  }

  private startFeed(system: MovementSystem): void {
    if (this.phase === 'run' && this.settings.locomotion)
      system.animator?.setLocomotion(DEFAULT_SET);
    this.phase = 'feed';
  }

  /** Circles the body at its hunting speed, biting as it comes within reach. */
  private feed(system: MovementSystem): void {
    const { sample, attack } = this;
    if (!closestMember(this.prey!, system.x, system.y, system.z, sample)) {
      this.end(system);
      return;
    }
    system.aimAt(sample.y);
    this.head(
      system,
      this.bearing(system, sample.x, sample.z),
      this.settings.speed
    );
    if (attack.ready && sample.distance <= this.reach(system))
      attack.start(system.animator);
  }

  /** Radians from its heading to (x, z), positive toward its +X. */
  private bearing(system: MovementSystem, x: number, z: number): number {
    return wrapAngle(Math.atan2(x - system.x, z - system.z) - system.heading);
  }

  /** Turns toward `bearing` at its full turn rate, keeping `speed`. */
  private head(system: MovementSystem, bearing: number, speed: number): void {
    const step = Math.max(-TURN_STEP, Math.min(TURN_STEP, bearing));
    const heading = system.heading + step;
    system.steerTo(
      system.x + Math.sin(heading) * STEER_AHEAD,
      system.z + Math.cos(heading) * STEER_AHEAD,
      speed,
      false
    );
  }

  /** Picks a spot `standoff` from its prey on its own side, inside its
   *  habitat if it can, and heads for it. Ends the hunt after its last run. */
  private startPlace(system: MovementSystem): void {
    if (this.settings.locomotion) system.animator?.setLocomotion(DEFAULT_SET);
    if (this.runsLeft <= 0) {
      this.end(system);
      return;
    }
    const { centre, settings, pack } = this;
    const side = pack
      ? pack.side + this.slot * PACK_SPREAD
      : Math.atan2(system.x - centre.x, system.z - centre.z);
    const spread = pack ? PACK_JITTER * 2 : Math.PI;
    for (let i = 0; i < SPOT_TRIES; i++) {
      const angle = side + (system.random() - 0.5) * spread;
      this.spotX = centre.x + Math.sin(angle) * settings.standoff;
      this.spotZ = centre.z + Math.cos(angle) * settings.standoff;
      if (this.range(system).canBe(this.spotX, this.spotZ)) break;
    }
    const distance = Math.hypot(system.x - this.spotX, system.z - this.spotZ);
    this.phase = 'place';
    this.timer = distance / settings.speed + PHASE_SLACK;
  }

  /** Turns the short way when its prey is near ahead, else either way by
   *  chance. */
  private startTurn(system: MovementSystem): void {
    const { centre } = this;
    const bearing = this.bearing(system, centre.x, centre.z);
    this.turnSign =
      Math.abs(bearing) < SHORT_TURN
        ? Math.sign(bearing) || 1
        : system.random() < 0.5
        ? -1
        : 1;
    this.phase = 'turn';
    this.timer = (Math.PI * 2) / system.settings.turnRate + PHASE_SLACK;
  }

  private startRun(system: MovementSystem): void {
    this.runsLeft--;
    this.returning = false;
    if (this.settings.locomotion)
      system.animator?.setLocomotion(this.settings.locomotion);
    if (this.losesNerve(system)) {
      this.phase = 'bolt';
      this.timer = pick(system, this.settings.bolt?.time ?? [2, 4]);
      return;
    }
    this.phase = 'run';
    this.timer = this.settings.runTime;
    this.lastDistance = Infinity;
  }

  /** Whether its nerve fails it on this run at the player: the larger it is
   *  and the more hurt they are, the less likely. */
  private losesNerve(system: MovementSystem): boolean {
    const { nerve } = this.settings;
    const { prey } = this;
    if (!nerve || !prey || prey.kind !== PLAYER_PREY) return false;
    const [small, large] = nerve;
    const base = small + (large - small) * system.growth;
    const hurt = prey.hurt?.(0) ?? 0;
    return system.random() >= base + (1 - base) * hurt;
  }

  /** Swims off from its prey flat out and down, then comes back by its
   *  `bolt.back` chance or ends its hunt. */
  private bolt(system: MovementSystem): void {
    const { centre } = this;
    if (this.timer > 0) {
      const away = Math.atan2(system.x - centre.x, system.z - centre.z);
      system.aimAt(-Infinity);
      this.head(
        system,
        wrapAngle(away - system.heading),
        system.settings.runSpeed
      );
      return;
    }
    if (system.random() >= (this.settings.bolt?.back ?? 0)) {
      this.end(system);
      return;
    }
    this.returning = true;
    this.runsLeft++;
    this.startPlace(system);
  }

  private end(system: MovementSystem): void {
    if (this.phase === 'drag') this.letGo(system, false);
    this.returning = false;
    this.closed = false;
    if (
      (this.phase === 'run' || this.phase === 'bolt') &&
      this.settings.locomotion
    )
      system.animator?.setLocomotion(DEFAULT_SET);
    this.prey = null;
    this.pack = null;
    this.snatch = false;
    this.rest(system);
  }

  private rest(system: MovementSystem): void {
    const [min, max] = this.settings.rest;
    this.phase = 'rest';
    this.timer = min + system.random() * (max - min);
    this.search = 0;
  }
}

/** Metres from `system` to a lone prey's body, or to a group's `centre`. */
function preyDistance(
  prey: Prey,
  system: MovementSystem,
  centre: Vector3
): number {
  return prey.count === 1
    ? prey.distance(0, system.x, system.y, system.z)
    : system.distanceTo(centre.x, centre.y, centre.z);
}

function pick(system: MovementSystem, [min, max]: [number, number]): number {
  return min + system.random() * (max - min);
}

/** The hunt mode of a movement system, if it has one. */
export function huntOf(system: MovementSystem): Hunt | null {
  const { modes } = system;
  for (let i = 0; i < modes.length; i++)
    if (modes[i] instanceof Hunt) return modes[i] as Hunt;
  return null;
}

/** Whether any of `members` within `reach` metres of `system` still hunts
 *  in `pack`. */
function packNear(
  members: MovementSystem[],
  pack: PackHunt,
  system: MovementSystem,
  reach: number
): boolean {
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    if (member === system || huntOf(member)?.pack !== pack) continue;
    if (member.distanceTo(system.x, system.y, system.z) <= reach) return true;
  }
  return false;
}

/** Whether any of `members` still hunts in `pack`. */
function packActive(members: MovementSystem[], pack: PackHunt): boolean {
  for (let i = 0; i < members.length; i++) {
    const hunt = huntOf(members[i]);
    if (hunt?.pack === pack && hunt.phase !== 'rest') return true;
  }
  return false;
}

/** Whether the group is hungry: from its mean fullness falling under
 *  GROUP_HUNGRY until it reaches GROUP_FULL. */
export function groupHungry(group: CreatureGroup): boolean {
  const full = groupFullness(group.members);
  if (full < GROUP_HUNGRY) group.hungry = true;
  else if (full >= GROUP_FULL) group.hungry = false;
  return group.hungry;
}

/** Mean fullness of the `members` that hunt, 1 when none has picked one yet. */
export function groupFullness(members: MovementSystem[]): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < members.length; i++) {
    const fullness = huntOf(members[i])?.fullness;
    if (fullness === undefined || Number.isNaN(fullness)) continue;
    sum += fullness;
    count++;
  }
  return count ? sum / count : 1;
}

/**
 * Puts the middle of the prey `group` hunts as a pack into `out`, for its home
 * to follow. False while no pack hunt is on or every hunter rests.
 */
export function packPrey(group: CreatureGroup, out: Vector3): boolean {
  const { pack, members } = group;
  if (!pack || pack.prey.count <= 0) return false;
  let hunting = false;
  for (let i = 0; i < members.length && !hunting; i++) {
    const hunt = huntOf(members[i]);
    hunting = hunt?.pack === pack && hunt.phase !== 'rest';
  }
  return hunting && pack.prey.centre(out);
}
