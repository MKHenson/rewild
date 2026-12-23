import { LocomotionSetName } from 'models';
import { Vector3 } from 'rewild-common';
import { WaterQuerySample } from 'rewild-renderer';
import { CreatureSounds } from './CreatureSounds';
import { CreatureWorld } from './Habitat';
import type { Captor } from './Grip';
import { DamageSource } from './Health';
import {
  Appetite,
  Prey,
  PreyField,
  PreyRange,
  PreySample,
  Taste,
} from './Prey';
import { Threat, ThreatField, ThreatSample } from './Threats';
import { ICreatureAnimator } from './MovementSystem';

/** A stub world for specs: heights, water depth and shore distance as
 *  functions of (x, z). */
export class TestWorld implements CreatureWorld {
  height: (x: number, z: number) => number | null = () => 0;
  depth: (x: number, z: number) => number = () => 0;
  shore: (x: number, z: number) => number = () => 0;
  /** Metres the waves lift the surface over its level, where a probe reads them. */
  wave: (x: number, z: number) => number = () => 0;
  /** Metres the troughs fall below the rest level. */
  trough = 0;
  /** Probes taken, by index; true while taken. */
  probes: boolean[] = [];
  /** Water type names by palette index. All the water is the first type. */
  palette: string[] = ['lake'];
  player: Vector3 | null = null;
  morning = false;
  threats: ThreatField | null = null;
  prey = new PreyField();

  isMorning(): boolean {
    return this.morning;
  }

  sampleHeight(x: number, z: number): number | null {
    return this.height(x, z);
  }

  sampleWater(
    x: number,
    z: number,
    out: WaterQuerySample,
    probe = -1
  ): boolean {
    const ground = this.height(x, z);
    if (ground === null) return false;
    const depth = this.depth(x, z);
    out.wet = depth > 0;
    out.ground = ground;
    out.depth = depth;
    out.level = depth > 0 ? ground + depth : -Infinity;
    out.shore = depth > 0 ? this.shore(x, z) : 0;
    out.waveHeight = depth > 0 && this.probes[probe] ? this.wave(x, z) : 0;
    out.surface = out.level + out.waveHeight;
    out.typeWeights.fill(0);
    out.typeWeights[0] = 1;
    return true;
  }

  troughDepth(): number {
    return this.trough;
  }

  acquireProbe(): number {
    const free = this.probes.indexOf(false);
    const probe = free < 0 ? this.probes.length : free;
    this.probes[probe] = true;
    return probe;
  }

  releaseProbe(probe: number): void {
    if (probe >= 0) this.probes[probe] = false;
  }

  waterTypeIndex(name: string): number {
    return this.palette.indexOf(name);
  }

  playerPosition(out: Vector3): boolean {
    if (!this.player) return false;
    out.copy(this.player);
    return true;
  }

  playerSeen(out: Vector3): boolean {
    return this.playerPosition(out);
  }

  /** The player, as the one threat, unless `threats` is set. */
  nearestThreat(
    x: number,
    y: number,
    z: number,
    reach: number,
    out: ThreatSample,
    ignore: Threat | null = null,
    kind: string | null = null,
    predatorsOnly = false
  ): boolean {
    if (this.threats)
      return this.threats.nearest(
        x,
        y,
        z,
        reach,
        out,
        ignore,
        kind,
        predatorsOnly
      );
    if (!this.player || predatorsOnly) return false;
    const distance = Math.hypot(
      this.player.x - x,
      this.player.y - y,
      this.player.z - z
    );
    if (distance >= reach) return false;
    out.x = this.player.x;
    out.y = this.player.y;
    out.z = this.player.z;
    out.distance = distance;
    out.fright = 1;
    out.threat = null;
    return true;
  }

  nearestPrey(
    x: number,
    y: number,
    z: number,
    appetite: Appetite,
    reach: number,
    out: PreySample,
    range: PreyRange | null = null,
    dive = 0,
    taste: Taste | null = null
  ): boolean {
    return this.prey.nearest(x, y, z, appetite, reach, out, range, dive, taste);
  }
}

/** Prey for specs: members at points, each killed once its health runs out. */
export class TestPrey implements Prey {
  readonly members: Vector3[];
  readonly health: number[];
  /** Bites left on each member's body once dead. */
  readonly food: number[];
  /** Blows dealt, as their amounts. */
  readonly blows: number[] = [];
  /** Shares of a body each bite took. */
  readonly eaten: number[] = [];
  /** Knocks taken, as [dirX, dirZ, speed]. */
  readonly knocks: number[][] = [];

  /** With `food`, a killed member leaves a body of that many bites. */
  constructor(
    readonly kind: string,
    points: number[][],
    readonly full = 1,
    readonly bodyFood = 0
  ) {
    const health = full;
    this.members = points.map(([x, y, z]) => new Vector3(x, y, z));
    this.health = points.map(() => health);
    this.food = points.map(() => bodyFood);
  }

  get count(): number {
    return this.members.length;
  }

  position(i: number, out: Vector3): boolean {
    out.copy(this.members[i]);
    return true;
  }

  distance(i: number, x: number, y: number, z: number): number {
    const m = this.members[i];
    return Math.hypot(m.x - x, m.y - y, m.z - z);
  }

  centre(out: Vector3): boolean {
    if (!this.count) return false;
    out.set(0, 0, 0);
    for (const m of this.members) out.add(m);
    out.multiplyScalar(1 / this.count);
    return true;
  }

  damage(i: number, amount: number, _source: DamageSource): boolean {
    this.blows.push(amount);
    this.health[i] -= amount;
    if (this.health[i] > 0) return false;
    if (!this.bodyFood) this.remove(i);
    return true;
  }

  hurt(i: number): number {
    return 1 - Math.max(0, this.health[i]) / this.full;
  }

  knock(_i: number, dirX: number, dirZ: number, speed: number): void {
    this.knocks.push([dirX, dirZ, speed]);
  }

  bites(i: number): number {
    return this.health[i] <= 0 ? this.food[i] : 0;
  }

  eat(i: number): number {
    if (this.bites(i) <= 0) return 0;
    this.eaten.push(1 / this.bodyFood);
    if (--this.food[i] <= 0) this.remove(i);
    return 1 / this.bodyFood;
  }

  private remove(i: number): void {
    this.members.splice(i, 1);
    this.health.splice(i, 1);
    this.food.splice(i, 1);
  }
}

/** Records what movement modes ask the animation controller for. */
/** Prey that can be held: `follow` carries it at the captor's mouth. */
export class TestHeldPrey extends TestPrey {
  captor: Captor | null = null;
  /** Chance each struggle breaks it free. */
  chance = 0;

  grab(_i: number, captor: Captor, struggle: number): boolean {
    if (this.captor) return false;
    this.captor = captor;
    this.chance = struggle;
    return true;
  }

  holdOn(_i: number, captor: Captor): boolean {
    return this.grab(0, captor, 1);
  }

  holds(_i: number, captor: Captor): boolean {
    return this.captor === captor;
  }

  letGo(_i: number, captor: Captor): void {
    if (this.captor === captor) this.captor = null;
  }

  /** Moves to the captor's mouth, and lets go once it has. */
  follow(): void {
    if (this.captor && !this.captor.mouth(this.members[0])) this.captor = null;
  }
}

export class TestAnimator implements ICreatureAnimator {
  calls: string[] = [];
  locomotion: LocomotionSetName = 'normal';

  play(meaning: string): boolean {
    this.calls.push(`play ${meaning}`);
    return true;
  }

  stop(meaning: string): void {
    this.calls.push(`stop ${meaning}`);
  }

  setLocomotion(name: LocomotionSetName): void {
    this.locomotion = name;
    this.calls.push(`set ${name}`);
  }

  overlay(meaning: string, hold = false): boolean {
    this.calls.push(`overlay ${meaning}${hold ? ' hold' : ''}`);
    return true;
  }
}

/** Records the creature sounds asked for, as `name` plus its arguments. */
export class TestSounds implements CreatureSounds {
  readonly calls: { name: string; args: number[] }[] = [];

  splash(x: number, y: number, z: number, length: number): void {
    this.calls.push({ name: 'splash', args: [x, y, z, length] });
  }

  hitWater(
    x: number,
    y: number,
    z: number,
    length: number,
    speed: number
  ): void {
    this.calls.push({ name: 'hitWater', args: [x, y, z, length, speed] });
  }

  bite(x: number, y: number, z: number): void {
    this.calls.push({ name: 'bite', args: [x, y, z] });
  }

  sting(x: number, y: number, z: number): void {
    this.calls.push({ name: 'sting', args: [x, y, z] });
  }

  named(name: string): number[][] {
    return this.calls.filter((c) => c.name === name).map((c) => c.args);
  }

  blow(x: number, y: number, z: number, size: number): void {
    this.calls.push({ name: 'blow', args: [x, y, z, size] });
  }

  call(sound: string, x: number, y: number, z: number, size: number): void {
    this.calls.push({ name: `call ${sound}`, args: [x, y, z, size] });
  }
}
