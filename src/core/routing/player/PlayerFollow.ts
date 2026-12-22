import {
  Euler,
  EulerRotationOrder,
  Quaternion,
  Vector3,
} from 'rewild-common';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import { Creature } from '../Creature';
import { SchoolAsset } from '../SchoolAsset';
import type { Player } from './Player';

/** A lone creature, or a school followed as a whole. */
export type FollowTarget = Creature | SchoolAsset;

/** Orbit distance per metre of the target's size, when it is first followed. */
const DISTANCE_PER_SIZE = 3;
const MIN_DISTANCE = 1.5;
const MAX_DISTANCE = 300;
const START_MIN_DISTANCE = 4;
const START_MAX_DISTANCE = 80;
/** Wheel pixels that zoom the orbit by a factor of e. */
const ZOOM_PIXELS = 1000;
/** Pixels a line of wheel scroll counts as. */
const LINE_PIXELS = 33;
/** Metres the camera keeps above the ground. */
const GROUND_CLEARANCE = 0.5;
/** Per second the orbit centre closes on a school's middle, and on a
 *  creature's body middle from its pivot, so neither jitters. */
const CENTRE_RATE = 8;
/** Seconds the camera takes to settle by default; see `PlayerFollow.ease`. */
export const FOLLOW_EASE = 0.5;

/** The orbit's pitch at most, up or down, as the look's. */
const PITCH_LIMIT = Math.PI / 2 - 0.01;

const _euler = new Euler(0, 0, 0, EulerRotationOrder.YXZ);
const _turn = new Quaternion();

function alive(target: FollowTarget): boolean {
  if (target instanceof SchoolAsset)
    return SchoolAsset.live.has(target) && (target.school?.count ?? 0) > 0;
  return Creature.live.has(target);
}

function available(target: FollowTarget): boolean {
  if (target instanceof SchoolAsset) return alive(target);
  return alive(target) && !!target.vitals && !target.dead;
}


function locate(target: FollowTarget, out: Vector3): boolean {
  if (target instanceof SchoolAsset) return target.centre(out);
  out.copy(target.transform.position);
  return true;
}

function size(target: FollowTarget): number {
  if (target instanceof SchoolAsset) return target.spread;
  return Math.max(target.movement?.length ?? 0, target.transform.scale.x, 1);
}

/**
 * An orbit camera round a creature or a whole school. The look's yaw and
 * pitch turn the camera about the target, and the wheel zooms. The camera
 * eases after the look, the zoom and the target.
 */
export class PlayerFollow {
  target: FollowTarget | null = null;
  /** Metres from the orbit centre to the camera, as the wheel asks. */
  distance = 10;
  /** Seconds the camera takes to close most of the way on the look, the zoom
   *  and the target. 0 follows them exactly. */
  ease = FOLLOW_EASE;
  private yaw = 0;
  private pitch = 0;
  private shownDistance = 10;
  private readonly centre = new Vector3();
  private readonly goal = new Vector3();
  /** From a creature's pivot to the middle of its body. */
  private readonly offset = new Vector3();
  /** The camera's turn as following began, and the share of the way it has
   *  turned from it to the orbit's. */
  private readonly startTurn = new Quaternion();
  private turned = 1;
  private readonly from = new Vector3();
  /** Followed since following began, so each pick finds a new one. */
  private readonly seen = new Set<FollowTarget>();

  constructor(private readonly player: Player) {}

  private get input() {
    return this.player.input;
  }

  get active(): boolean {
    return this.target !== null;
  }

  /**
   * Follows the available creature or school nearest the one followed now,
   * or the camera, that has not been followed yet. Once every one has, it
   * starts over. Null when there is none.
   */
  next(): FollowTarget | null {
    const current = this.target;
    const camera = this.player.cameraController.camera.transform.position;
    this.from.copy(current ? this.centre : camera);
    let target = this.nearest(current);
    if (!target && this.seen.size > 0) {
      this.seen.clear();
      target =
        this.nearest(current) ??
        (current && available(current) ? current : null);
    }
    if (!target) return null;
    this.target = target;
    this.seen.add(target);
    this.distance = Math.min(
      START_MAX_DISTANCE,
      Math.max(START_MIN_DISTANCE, size(target) * DISTANCE_PER_SIZE)
    );
    this.shownDistance = this.distance;
    this.offset.set(0, 0, 0);
    if (target instanceof SchoolAsset) {
      if (!target.centre(this.centre)) this.centre.copy(camera);
    } else {
      target.skinned.bodyCentre(this.centre);
      this.offset.subVectors(this.centre, target.transform.position);
    }
    if (!current) this.join();
    return target;
  }

  /**
   * Starts the orbit where the camera is, when the target is near enough,
   * and turns the view onto the target from where it looked.
   */
  private join(): void {
    const { input } = this;
    const camera = this.player.cameraController.camera.transform;
    const { centre } = this;
    const dx = centre.x - camera.position.x;
    const dy = centre.y - camera.position.y;
    const dz = centre.z - camera.position.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < MIN_DISTANCE || d > START_MAX_DISTANCE) {
      this.yaw = input.yaw;
      this.pitch = input.pitch;
      this.turned = 1;
      return;
    }
    const pitch = Math.asin(dy / d);
    input.yaw = Math.atan2(-dx, -dz);
    input.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
    this.yaw = input.yaw;
    this.pitch = input.pitch;
    this.distance = this.shownDistance = d;
    this.startTurn.copy(camera.quaternion);
    this.turned = 0;
  }

  stop(): void {
    this.target = null;
    this.seen.clear();
  }

  /** Zooms by a wheel event's scroll. */
  zoom(e: WheelEvent): void {
    const pixels =
      e.deltaMode === WheelEvent.DOM_DELTA_PIXEL
        ? e.deltaY
        : e.deltaY * LINE_PIXELS;
    this.distance = Math.min(
      MAX_DISTANCE,
      Math.max(MIN_DISTANCE, this.distance * Math.exp(pixels / ZOOM_PIXELS))
    );
  }

  /**
   * Puts the camera on its orbit round the target. False once the target is
   * gone from the game.
   */
  update(delta: number, terrain: TerrainRenderer | null): boolean {
    const target = this.target;
    if (!target || !alive(target)) return false;
    const { centre, goal, offset, input } = this;
    const t = this.ease > 0 ? 1 - Math.exp(-delta / this.ease) : 1;
    const c = 1 - Math.exp(-CENTRE_RATE * delta);
    if (target instanceof SchoolAsset) {
      if (target.centre(goal)) {
        centre.x += (goal.x - centre.x) * c;
        centre.y += (goal.y - centre.y) * c;
        centre.z += (goal.z - centre.z) * c;
      }
    } else {
      const pivot = target.transform.position;
      target.skinned.bodyCentre(goal);
      offset.x += (goal.x - pivot.x - offset.x) * c;
      offset.y += (goal.y - pivot.y - offset.y) * c;
      offset.z += (goal.z - pivot.z - offset.z) * c;
      centre.addVectors(pivot, offset);
    }
    this.yaw += (input.yaw - this.yaw) * t;
    this.pitch += (input.pitch - this.pitch) * t;
    this.shownDistance += (this.distance - this.shownDistance) * t;

    const { yaw, pitch } = this;
    const cosPitch = Math.cos(pitch);
    const d = this.shownDistance;
    const x = centre.x + Math.sin(yaw) * cosPitch * d;
    const z = centre.z + Math.cos(yaw) * cosPitch * d;
    const y = centre.y - Math.sin(pitch) * d;
    const ground = terrain?.sampleHeight(x, z);
    const floor = ground == null ? -Infinity : ground + GROUND_CLEARANCE;

    const camera = this.player.cameraController.camera;
    const turn = camera.transform.quaternion;
    if (y < floor) {
      camera.transform.position.set(x, floor, z);
      camera.lookAt(centre.x, centre.y, centre.z);
    } else {
      camera.transform.position.set(x, y, z);
      _euler.set(pitch, yaw, 0, EulerRotationOrder.YXZ);
      turn.setFromEuler(_euler, true);
    }
    if (this.turned < 1) {
      this.turned = t >= 1 ? 1 : this.turned + (1 - this.turned) * t;
      if (this.turned > 0.999) this.turned = 1;
      _turn.copy(turn);
      turn.copy(this.startTurn).slerp(_turn, this.turned);
    }
    return true;
  }

  private nearest(skip: FollowTarget | null): FollowTarget | null {
    const { from, goal, seen } = this;
    let best: FollowTarget | null = null;
    let bestDistance = Infinity;
    const consider = (target: FollowTarget) => {
      if (target === skip || seen.has(target) || !available(target)) return;
      if (!locate(target, goal)) return;
      const distance = goal.distanceTo(from);
      if (distance >= bestDistance) return;
      bestDistance = distance;
      best = target;
    };
    for (const creature of Creature.live) consider(creature);
    for (const school of SchoolAsset.live) consider(school);
    return best;
  }
}
