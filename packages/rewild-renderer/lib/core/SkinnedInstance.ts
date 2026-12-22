import { Matrix4, Vector3 } from 'rewild-common';
import { Renderer } from '../Renderer';
import { ChainShape } from '../renderers/skinning/ChainLayer';
import { SkinnedModel } from '../renderers/skinning/SkinnedModel';
import {
  CAPSULE_STRIDE,
  closest,
  segmentsClosest,
} from '../renderers/skinning/HitCapsules';
import { SkinnedMesh } from './SkinnedMesh';
import { Transform } from './Transform';

const _joint = new Matrix4();
const _skin = new Matrix4();
const _start = new Vector3();
const _end = new Vector3();

/**
 * One placed copy of a skinned glTF model: its pose, and a SkinnedMesh per
 * primitive drawn in that pose. Place it through `transform` like any object.
 *
 * A single-primitive model puts its mesh on `transform` itself; a model with
 * several materials hangs one child transform per primitive under it.
 */
export class SkinnedInstance {
  readonly modelId: string;
  readonly transform: Transform;
  readonly meshes: SkinnedMesh[] = [];

  private readonly model: SkinnedModel;
  private handle: number;

  constructor(
    private readonly renderer: Renderer,
    modelId: string,
    transform: Transform = new Transform()
  ) {
    this.modelId = modelId;
    this.transform = transform;
    this.model = renderer.skinnedModels.acquire(renderer, modelId);
    this.handle = this.model.poses.add();

    const { primitives } = this.model;
    if (primitives.length === 1) {
      const { geometry, pass } = primitives[0];
      this.meshes.push(new SkinnedMesh(geometry, pass, this, transform));
      return;
    }

    primitives.forEach(({ geometry, pass }, i) => {
      const mesh = new SkinnedMesh(geometry, pass, this);
      mesh.transform.name = `${modelId}[${i}]`;
      transform.addChild(mesh.transform);
      this.meshes.push(mesh);
    });
  }

  /** The pose's slot in the model's PoseStore. Changes as others are removed. */
  get slot(): number {
    return this.model.poses.slotOf(this.handle);
  }

  /** Names of the model's clips. */
  get clipNames(): string[] {
    return this.model.player.clips.map((clip) => clip.name);
  }

  hasClip(clip: string): boolean {
    return this.model.player.hasClip(clip);
  }

  /** The clip's length in seconds, or −1 if the model has no such clip. */
  clipDuration(clip: string): number {
    return this.model.player.duration(clip);
  }

  /** Crossfades to `clip` over `fade` seconds. False if the model lacks it. */
  play(clip: string, fade = 0, loop = true): boolean {
    return this.model.player.play(this.handle, clip, fade, loop);
  }

  /** Fades one clip to `weight` over `fade` seconds, leaving the others. */
  fadeTo(clip: string, weight: number, fade = 0, loop = true): boolean {
    return this.model.player.fadeTo(this.handle, clip, weight, fade, loop);
  }

  stop(clip: string, fade = 0): void {
    this.model.player.stop(this.handle, clip, fade);
  }

  stopAll(fade = 0): void {
    this.model.player.stopAll(this.handle, fade);
  }

  /** Plays `clip` over the others on `bones` only, for every instance of the
   *  model. */
  setOverlay(clip: string, bones: string[]): void {
    this.model.player.setOverlay(clip, bones);
  }

  setClipRate(clip: string, rate: number): void {
    this.model.player.setRate(this.handle, clip, rate);
  }

  setClipTime(clip: string, seconds: number): void {
    this.model.player.setTime(this.handle, clip, seconds);
  }

  /** Seconds into the clip, or −1 when it is not playing. */
  clipTime(clip: string): number {
    return this.model.player.timeOf(this.handle, clip);
  }

  clipWeight(clip: string): number {
    return this.model.player.weightOf(this.handle, clip);
  }

  /** The joint's index for `jointMatrix`, or −1 if the model has none by that name. */
  jointIndex(name: string): number {
    return this.model.poses.skeleton.names.indexOf(name);
  }

  /**
   * A joint's matrix in model space, in the pose the renderer last built.
   * Multiply by `transform.matrixWorld` for world space.
   */
  jointMatrix(joint: number, out: Matrix4): Matrix4 {
    return this.model.poses.jointModelMatrix(this.slot, joint, out);
  }

  /**
   * The middle of the body's mass in world space, in the pose the renderer
   * last built, wherever the model's pivot.
   */
  bodyCentre(out: Vector3): Vector3 {
    const { jointMatrices, jointCount } = this.model.poses;
    if (jointCount === 0) return this.transform.getWorldPosition(out);
    const centre = this.model.massCentre;
    _skin.multiplyMatrices(
      this.transform.matrixWorld,
      _joint.fromArray(
        jointMatrices,
        (this.slot * jointCount + centre.joint) * 16
      )
    );
    return out.set(centre.x, centre.y, centre.z).applyMatrix4(_skin);
  }

  /**
   * How far along the world stroke from `a` to `b`, 0 to 1, it first comes within
   * `reach` metres of the body, or −1 when it misses. The body is a capsule
   * per bone, in the pose the renderer last built.
   */
  strokeHit(a: Vector3, b: Vector3, reach: number): number {
    const capsules = this.model.hitCapsules;
    const { jointMatrices, jointCount } = this.model.poses;
    const base = this.slot * jointCount * 16;
    const world = this.transform.matrixWorld;
    let best = Infinity;
    for (let j = 0; j < jointCount; j++) {
      const c = j * CAPSULE_STRIDE;
      const radius = capsules[c + 6];
      if (radius <= 0) continue;
      _skin.multiplyMatrices(
        world,
        _joint.fromArray(jointMatrices, base + j * 16)
      );
      _start.set(capsules[c], capsules[c + 1], capsules[c + 2]);
      _end.set(capsules[c + 3], capsules[c + 4], capsules[c + 5]);
      _start.applyMatrix4(_skin);
      _end.applyMatrix4(_skin);
      const touch = radius * _skin.getMaxScaleOnAxis() + reach;
      segmentsClosest(a, b, _start, _end);
      if (closest.distanceSq <= touch * touch && closest.s < best)
        best = closest.s;
    }
    return best < Infinity ? best : -1;
  }

  /** Names the bones the body wave bends, parent first. One chain per model. */
  setChain(bones: string[], shape: ChainShape): void {
    this.model.chain.setChain(bones, shape);
  }

  /** The chain's rest length in model space. 0 without a chain. */
  get chainLength(): number {
    return this.model.chain.length;
  }

  /**
   * Bends the chain over the clips. `phase` and `amplitude` in radians;
   * `curve` in radians from the first bone to the last, positive turning
   * the front toward +X; `rise` the same up and down, positive turning the
   * front up. Weight 0 skips it.
   */
  setChainWave(
    phase: number,
    amplitude: number,
    curve: number,
    weight: number,
    rise = 0
  ): void {
    this.model.chain.set(this.slot, phase, amplitude, curve, weight, rise);
  }

  /**
   * Flops the chain behind its pivot: radians it turns at each of
   * CHAIN_FLOP_POINTS, positive turning the back toward +X and up, and
   * rolling it back against a body's roll.
   */
  setChainFlop(
    yaw: ArrayLike<number>,
    pitch: ArrayLike<number>,
    roll: ArrayLike<number>
  ): void {
    this.model.chain.setFlop(this.slot, yaw, pitch, roll);
  }

  /** Names the bones look-at turns, parent first. One chain per model. */
  setLookChain(bones: string[]): void {
    this.model.lookAt.setChain(bones);
  }

  /** The chain's last bone in the rest pose, in model space. Do not change. */
  get lookOrigin(): Vector3 {
    return this.model.lookAt.origin;
  }

  /**
   * Turns the look-at chain over the clips, in radians from model forward.
   * Positive yaw turns toward +X and positive pitch turns up. Weight 0 skips it.
   */
  setLook(yaw: number, pitch: number, weight: number): void {
    this.model.lookAt.set(this.slot, yaw, pitch, weight);
  }

  /**
   * Names each leg's bones for foot IK, parent first: upper, lower, the bone
   * they carry, then optionally down to the foot. One set per model.
   */
  setLegs(legs: string[][]): void {
    this.model.footIK.setLegs(legs);
  }

  get footCount(): number {
    return this.model.footIK.legCount;
  }

  /** A leg's upper plus lower bone length at rest, in model space. */
  legReach(leg: number): number {
    return this.model.footIK.legReach(leg);
  }

  /** The clip's foot position in model space before IK, as of the last frame IK ran. */
  footPosition(leg: number, out: Vector3): Vector3 {
    return this.model.footIK.footPosition(this.slot, leg, out);
  }

  /** Moves a foot up, or down when negative, in model space. */
  setFootOffset(leg: number, offset: number): void {
    this.model.footIK.setOffset(this.slot, leg, offset);
  }

  /** Scales every foot offset. Weight 0 skips foot IK. */
  setFootWeight(weight: number): void {
    this.model.footIK.setWeight(this.slot, weight);
  }

  /**
   * Part of the slope through the feet the body follows, along it and across
   * it, from 0 to 1. Only used with three or more legs.
   */
  setBodyTilt(pitch: number, roll: number): void {
    this.model.footIK.setTilt(this.slot, pitch, roll);
  }

  get visible(): boolean {
    return this.meshes[0].visible;
  }

  set visible(value: boolean) {
    for (const mesh of this.meshes) mesh.visible = value;
  }

  dispose(): void {
    if (this.handle < 0) return;

    for (const mesh of this.meshes) {
      if (mesh.transform.component === mesh) mesh.transform.component = null;
      if (mesh.transform !== this.transform) mesh.transform.removeFromParent();
    }
    this.model.poses.remove(this.handle);
    this.handle = -1;
    this.renderer.skinnedModels.release(this.modelId);
  }
}
