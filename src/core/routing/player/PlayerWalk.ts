import { gustField, gustShare } from 'rewild-renderer';
import type { WindState } from 'rewild-renderer/lib/renderers/sky/WindState';
import { easeGustPush, gustPushSpeed, headwindSpeedShare } from './Headwind';
import { EYE_ABOVE_FEET } from './PlayerBody';
import type { PlayerInput } from './PlayerInput';
import { Stamina } from './Stamina';
import { SWIM_SPEED_SHARE, wadeSpeedShare } from './Swimming';

// Per dt (two seconds' worth of delta): walking is 3 m/s.
export const MOVE_SPEED: f32 = 1.5;
export const RUN_MULTIPLIER: f32 = 4.0;
// Sprint speed falls with stamina from the run to the jog.
const JOG_MULTIPLIER: f32 = 1.8;
const SWIM_JOG_MULTIPLIER: f32 = 1.3;
const SWIM_RUN_MULTIPLIER: f32 = 2.5;
const CROUCH_SPEED_MULTIPLIER: f32 = 0.5;
// An overweight player moves at this share of their speed, and cannot sprint.
const OVERWEIGHT_SPEED_SHARE: f32 = 0.5;
// Seconds the push takes to reach ~63% of the pace asked for, and to lose
// ~63% of it once the keys are let go.
const WALK_SPEED_UP: f32 = 0.05;
const WALK_STOP: f32 = 0.1;

/** What the walk reads about the player and the world for one frame. */
export interface WalkState {
  input: PlayerInput;
  stamina: Stamina;
  overweight: boolean;
  swimming: boolean;
  crouching: boolean;
  /** Metres of water over the feet. */
  immersion: f32;
  wind: WindState | null;
  /** Where the player stands. */
  x: f32;
  z: f32;
}

/**
 * The player's push along the ground or through the water: from the keys and
 * the stick, at the pace that sprinting, crouching, the load, wading and
 * swimming allow, held back by a headwind and shoved by its gusts.
 */
export class PlayerWalk {
  /** Metres along x and z the player pushes this frame. */
  moveX: f32 = 0;
  moveZ: f32 = 0;
  /** Whether the player sprints this frame. */
  sprinting = false;
  // Metres a second the wind's gusts shove the player downwind.
  private _gustPush: f32 = 0;
  // The push along x and z per dt, easing toward the keys and the stick.
  private _pushX: f32 = 0;
  private _pushZ: f32 = 0;

  /** Drops the push at once, e.g. after a teleport. */
  stop(): void {
    this._pushX = 0;
    this._pushZ = 0;
  }

  /** Works out this frame's push. `dt` is two seconds' worth of `delta`. */
  step(state: WalkState, dt: f32, delta: f32): void {
    const { input, stamina, swimming } = state;
    const sinYaw = Math.sin(input.yaw);
    const cosYaw = Math.cos(input.yaw);
    const sprintHeld = input.sprintHeld && !state.overweight;
    this.sprinting = sprintHeld && stamina.canSprint;
    const sprintShare = stamina.sprintShare;
    stamina.update(this.sprinting && input.pushing, delta);
    const jog = swimming ? SWIM_JOG_MULTIPLIER : JOG_MULTIPLIER;
    const run = swimming ? SWIM_RUN_MULTIPLIER : RUN_MULTIPLIER;
    const pace =
      MOVE_SPEED *
      (sprintHeld ? jog + (run - jog) * sprintShare : 1.0) *
      (state.crouching && !swimming ? CROUCH_SPEED_MULTIPLIER : 1.0) *
      (state.overweight ? OVERWEIGHT_SPEED_SHARE : 1.0) *
      (swimming
        ? SWIM_SPEED_SHARE
        : wadeSpeedShare(state.immersion, EYE_ABOVE_FEET));

    // The keys push at full pace. The left stick pushes at its tilt, so a
    // light push walks slowly.
    const forward =
      (input.movingForward ? 1 : 0) -
      (input.movingBackward ? 1 : 0) -
      input.padMoveY;
    const right =
      (input.movingRight ? 1 : 0) - (input.movingLeft ? 1 : 0) + input.padMoveX;
    const ease = forward !== 0 || right !== 0 ? WALK_SPEED_UP : WALK_STOP;
    const t = 1 - Math.exp(-delta / ease);
    this._pushX +=
      ((cosYaw * right - sinYaw * forward) * pace - this._pushX) * t;
    this._pushZ +=
      ((-sinYaw * right - cosYaw * forward) * pace - this._pushZ) * t;
    let moveX = this._pushX * dt;
    let moveZ = this._pushZ * dt;

    // A gale holds back a player walking into it, and its gusts shove them
    // downwind, arriving with the gusts the trees around them bend to.
    const wind = state.wind;
    if (wind && !swimming) {
      const wx = wind.vec[0];
      const wz = wind.vec[1];
      const strength = wind.vec[2];
      const share = headwindSpeedShare(moveX, moveZ, wx, wz, strength);
      moveX *= share;
      moveZ *= share;
      const gust = gustShare(gustField(state.x, state.z, wind.gustDrift));
      this._gustPush = easeGustPush(
        this._gustPush,
        gustPushSpeed(gust, strength),
        delta
      );
      moveX += wx * this._gustPush * delta;
      moveZ += wz * this._gustPush * delta;
    } else {
      this._gustPush = 0;
    }
    this.moveX = moveX;
    this.moveZ = moveZ;
  }
}
