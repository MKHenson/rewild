import { Euler, EulerRotationOrder, Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import {
  ItemInstance,
  ItemModels,
  releaseItemInstance,
} from '../../inventory/ItemModels';
import { HeldPose, ItemDef } from '../../inventory/Items';

/** Seconds an item takes to come up into view, and to go back down. */
export const RAISE_TIME = 0.25;
/** Metres below its pose a lowered item sits, and radians it tips down. */
const LOWERED_DROP = 0.45;
const LOWERED_TILT = -0.9;
/** m/s at which the item starts to tuck in, and is fully tucked. */
const TUCK_FROM = 1.5;
const TUCK_FULL = 6;
/** Seconds the tuck takes to settle. */
const TUCK_EASE = 0.15;
/** Steps a second at a walk, and at a sprint. Each step bobs the item once. */
const WALK_CADENCE = 1.7;
const RUN_CADENCE = 2.6;
/** m/s of a walk, and of a sprint. */
const WALK_SPEED = 3;
const RUN_SPEED = 10;
/** m/s below which the player stands, and the step stops. */
const STILL_SPEED = 0.2;
/** m/s at which the bob is at its full size. */
const BOB_FULL_SPEED = 3;
/** Metres the item bobs up and down, and side to side, and radians it rolls. */
const BOB_UP = 0.02;
const BOB_SIDE = 0.035;
const BOB_ROLL = 0.04;
/** How much more the item bobs at a sprint than at a walk. */
const RUN_BOB = 0.5;
/** Metres and cycles a second of the sway while standing. */
const IDLE_SWAY = 0.004;
const IDLE_RATE = 0.35;

const TWO_PI = Math.PI * 2;
const _euler = new Euler(0, 0, 0, EulerRotationOrder.XYZ);

/**
 * The item the player holds, drawn in front of the camera. Its `rig` goes on
 * the camera's transform. It rests in its pose, tucks in as the player
 * speeds up, bobs with each step, and blends to one of its actions' poses.
 * Switching items lowers the old one out of view and raises the new one.
 */
export class HeldItem {
  /** Add it to the camera's transform. */
  readonly rig = new Transform();
  /** Put away: lowered out of view, as while the assistant is open. */
  away = false;
  /** The action pose blended over the rest, and its weight from 0 to 1. */
  action: string | null = null;
  actionWeight = 0;

  private instance: ItemInstance | null = null;
  private item: ItemDef | null = null;
  private wanted: ItemDef | null = null;
  /** 0 out of view, 1 up. */
  private raised = 0;
  private tuck = 0;
  private bob = 0;
  /** 0 at a walk, 1 at a sprint. */
  private run = 0;
  private time = 0;

  constructor(private readonly models: ItemModels) {
    this.rig.name = 'held-item';
  }

  /** The item wanted in hand, or null. */
  get holding(): ItemDef | null {
    return this.wanted;
  }

  /** True while the wanted item is fully up and can act. */
  get ready(): boolean {
    return (
      this.item !== null &&
      this.item === this.wanted &&
      !this.away &&
      this.raised >= 1
    );
  }

  /** Lowers what is held, if anything, and raises `item`. */
  hold(item: ItemDef | null): void {
    this.wanted = item;
  }

  /** Drops the item out of view at once, to come up again, as a fresh one. */
  reraise(): void {
    this.raised = 0;
    this.actionWeight = 0;
    this.action = null;
  }

  /** Takes the item out of the rig at once. */
  clear(): void {
    this.wanted = null;
    this.swap();
    this.raised = 0;
  }

  /** Moves it for this frame. `speed` is how fast the player moves, in m/s. */
  update(delta: number, speed: number): void {
    this.time += delta;
    const step = delta / RAISE_TIME;
    if (this.item !== this.wanted) {
      this.raised = Math.max(0, this.raised - step);
      if (this.raised === 0 || !this.instance) this.swap();
    } else {
      const goal = this.away || !this.item ? 0 : 1;
      this.raised =
        goal > this.raised
          ? Math.min(goal, this.raised + step)
          : Math.max(goal, this.raised - step);
    }

    const tuckGoal = clamp01((speed - TUCK_FROM) / (TUCK_FULL - TUCK_FROM));
    this.tuck += (tuckGoal - this.tuck) * (1 - Math.exp(-delta / TUCK_EASE));
    this.run = clamp01((speed - WALK_SPEED) / (RUN_SPEED - WALK_SPEED));
    if (speed > STILL_SPEED) {
      const cadence = WALK_CADENCE + (RUN_CADENCE - WALK_CADENCE) * this.run;
      this.bob += cadence * Math.PI * delta;
    }

    const instance = this.instance;
    if (!instance) return;
    instance.transform.visible = this.raised > 0;
    if (this.raised <= 0) return;
    this.place(instance.transform, speed);
    this.models.moved(instance);
  }

  /** The tip's place in the world into `out`. False with no tip in view. */
  tip(out: Vector3): boolean {
    const instance = this.instance;
    if (!instance?.tip || this.raised <= 0) return false;
    instance.transform.updateWorldMatrix(true, false);
    out.copy(instance.tip).applyMatrix4(instance.transform.matrixWorld);
    return true;
  }

  /** The grip's place in the world into `out`. False with nothing in view. */
  grip(out: Vector3): boolean {
    const instance = this.instance;
    if (!instance || this.raised <= 0) return false;
    instance.transform.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(instance.transform.matrixWorld);
    return true;
  }

  dispose(): void {
    this.clear();
    this.rig.removeFromParent();
  }

  private swap(): void {
    if (this.instance) releaseItemInstance(this.instance);
    this.item = this.wanted;
    this.instance = this.item ? this.models.create(this.item, false) : null;
    if (this.instance) this.rig.addChild(this.instance.transform);
    this.action = null;
    this.actionWeight = 0;
  }

  private place(transform: Transform, speed: number): void {
    const held = this.item?.held;
    if (!held) {
      transform.position.set(0, 0, 0);
      transform.quaternion.identity();
      return;
    }
    const pose = this.action ? held.actions?.[this.action] ?? null : null;
    const w = pose ? this.actionWeight : 0;
    const settled = 1 - Math.max(0, w);
    const t = this.tuck * settled;
    const { rest, tuck } = held;
    const lowered = 1 - smooth(this.raised);
    const bob =
      Math.min(1, speed / BOB_FULL_SPEED) * (1 + RUN_BOB * this.run) * settled;
    const sway = Math.sin(this.time * IDLE_RATE * TWO_PI) * IDLE_SWAY;
    transform.position.set(
      blend(rest, tuck, pose, t, w, 0, true) +
        Math.sin(this.bob) * BOB_SIDE * bob,
      blend(rest, tuck, pose, t, w, 1, true) +
        Math.abs(Math.cos(this.bob)) * BOB_UP * bob +
        sway -
        LOWERED_DROP * lowered,
      blend(rest, tuck, pose, t, w, 2, true)
    );
    _euler.set(
      blend(rest, tuck, pose, t, w, 0, false) + LOWERED_TILT * lowered,
      blend(rest, tuck, pose, t, w, 1, false),
      blend(rest, tuck, pose, t, w, 2, false) +
        Math.sin(this.bob) * BOB_ROLL * bob,
      EulerRotationOrder.XYZ
    );
    transform.quaternion.setFromEuler(_euler, true);
  }
}

// One axis of the pose: rest toward tuck by `t`, then toward `action` by `w`.
function blend(
  rest: HeldPose,
  tuck: HeldPose,
  action: HeldPose | null,
  t: number,
  w: number,
  axis: number,
  position: boolean
): number {
  const a = position ? rest.position[axis] : rest.rotation[axis];
  const b = position ? tuck.position[axis] : tuck.rotation[axis];
  const base = a + (b - a) * t;
  if (!action) return base;
  const c = position ? action.position[axis] : action.rotation[axis];
  return base + (c - base) * w;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smooth(x: number): number {
  return x * x * (3 - 2 * x);
}
