import { CHAIN_FLOP_POINTS } from 'rewild-renderer';
import { FlopSettings } from './CreaturePresets';

/** Seconds each step of the springs takes, at most. */
const MAX_STEP = 1 / 120;
/** Share of the chain's curve from its pivot to its last bone. */
const SHAPE_SHARE = 0.5;
/** Radians a point may trail its place by, at most. */
const LIMIT = 0.8;
/** Radians a body angle may build up to before the springs shift back by turns. */
const RECENTRE = Math.PI * 32;
const TWO_PI = Math.PI * 2;
/** Damping ratio of each point at no bounce and at full bounce. */
const STILL_DAMPING = 1;
const BOUNCY_DAMPING = 0.1;

/**
 * One axis of the springs: each point behind the pivot is pulled toward its
 * place beside the point in front, so a turn of the body reaches the tail late
 * and the tail swings on past it.
 */
export class FlopAxis {
  /** Radians each point trails its place by, positive while the body is
   *  ahead of it in the positive direction. */
  readonly flop = new Float32Array(CHAIN_FLOP_POINTS);
  private readonly angle = new Float64Array(CHAIN_FLOP_POINTS);
  private readonly rate = new Float64Array(CHAIN_FLOP_POINTS);
  private readonly place = new Float64Array(CHAIN_FLOP_POINTS);
  private readonly placeRate = new Float64Array(CHAIN_FLOP_POINTS);
  /** Radians the body has turned about this axis, built up. */
  body = 0;
  private bodyRate = 0;

  reset(curve: number): void {
    this.body = 0;
    this.bodyRate = 0;
    for (let j = 0; j < CHAIN_FLOP_POINTS; j++) {
      this.place[j] = placeOf(0, curve, j);
      this.angle[j] = this.place[j];
      this.rate[j] = 0;
      this.placeRate[j] = 0;
      this.flop[j] = 0;
    }
  }

  /** Steps as the body turns `turned` radians about the axis, curved `curve`
   *  radians from front to back, on springs of `stiffness` 1/s² and
   *  `damping` 1/s. */
  update(
    dt: number,
    turned: number,
    curve: number,
    stiffness: number,
    damping: number
  ): void {
    if (this.body > RECENTRE || this.body < -RECENTRE)
      this.shift(-Math.round(this.body / TWO_PI) * TWO_PI);
    const { angle, rate, place, placeRate } = this;
    const body = this.body + turned;
    this.bodyRate = turned / dt;
    for (let j = 0; j < CHAIN_FLOP_POINTS; j++)
      placeRate[j] = (placeOf(body, curve, j) - place[j]) / dt;

    const steps = Math.ceil(dt / MAX_STEP);
    const h = dt / steps;
    for (let n = 0; n < steps; n++) {
      this.body += this.bodyRate * h;
      let parent = this.body;
      let parentRate = this.bodyRate;
      let parentPlace = this.body;
      for (let j = 0; j < CHAIN_FLOP_POINTS; j++) {
        place[j] += placeRate[j] * h;
        const goal = parent + place[j] - parentPlace;
        const pull =
          stiffness * (goal - angle[j]) - damping * (rate[j] - parentRate);
        rate[j] += pull * h;
        angle[j] += rate[j] * h;
        const trail = angle[j] - place[j];
        if (trail > LIMIT || trail < -LIMIT) {
          angle[j] = place[j] + (trail > 0 ? LIMIT : -LIMIT);
          rate[j] = placeRate[j];
        }
        parent = angle[j];
        parentRate = rate[j];
        parentPlace = place[j];
      }
    }
    this.body = body;
    for (let j = 0; j < CHAIN_FLOP_POINTS; j++) {
      place[j] = placeOf(body, curve, j);
      this.flop[j] = place[j] - angle[j];
    }
  }

  private shift(by: number): void {
    this.body += by;
    for (let j = 0; j < CHAIN_FLOP_POINTS; j++) {
      this.angle[j] += by;
      this.place[j] += by;
    }
  }
}

/** Radians point `j` points at, with the body at `body` curved `curve`. */
function placeOf(body: number, curve: number, j: number): number {
  return body - (curve * SHAPE_SHARE * (j + 1)) / CHAIN_FLOP_POINTS;
}

/**
 * Springs that let the back of a swimmer's spine trail its turns, pitch and
 * roll, point by point behind its pivot, so it flops and whips as it moves.
 * Each axis is the body's own: yaw about its up, pitch nose up, roll about
 * its length. `yaw.flop`, `pitch.flop` and `roll.flop` go to the chain's flop.
 */
export class ChainFlop {
  readonly yaw = new FlopAxis();
  readonly pitch = new FlopAxis();
  readonly roll = new FlopAxis();
  private readonly stiffness: number;
  private readonly damping: number;

  constructor(readonly settings: FlopSettings) {
    const bounce = Math.max(0, Math.min(1, settings.bounce));
    const ratio = STILL_DAMPING + (BOUNCY_DAMPING - STILL_DAMPING) * bounce;
    const frequency = 1 / Math.max(1e-3, settings.delay);
    this.stiffness = frequency * frequency;
    this.damping = 2 * ratio * frequency;
  }

  reset(curve = 0, rise = 0): void {
    this.yaw.reset(curve);
    this.pitch.reset(rise);
    this.roll.reset(0);
  }

  /** Steps as the body turns by the radians given about its own axes, with
   *  the chain curved `curve` and `rise` from front to back. */
  update(
    dt: number,
    yaw: number,
    pitch: number,
    roll: number,
    curve: number,
    rise: number
  ): void {
    if (dt <= 0) return;
    const { stiffness, damping } = this;
    this.yaw.update(dt, yaw, curve, stiffness, damping);
    this.pitch.update(dt, pitch, rise, stiffness, damping);
    this.roll.update(dt, roll, 0, stiffness, damping);
  }
}
