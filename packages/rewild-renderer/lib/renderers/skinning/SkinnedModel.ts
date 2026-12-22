import { Box3, Vector3 } from 'rewild-common';
import { Renderer } from '../..';
import { GltfModel, GltfNode, GltfPrimitive } from '../../core/GltfLoader';
import { Geometry } from '../../geometry/Geometry';
import { Transform } from '../../core/Transform';
import { SkinnedInstancedPass } from '../../materials/SkinnedInstancedPass';
import { createStandardPass } from '../../managers/MaterialManager';
import { ChainLayer } from './ChainLayer';
import { ClipPlayer } from './ClipPlayer';
import { FootIKLayer } from './FootIKLayer';
import { buildHitCapsules } from './HitCapsules';
import { MassCentre, buildMassCentre } from './MassCentre';
import { LookAtLayer } from './LookAtLayer';
import { PoseSchedule } from './PoseSchedule';
import { PoseStore } from './PoseStore';

const MATRIX_BYTES = 64;
const _corner = new Vector3();

/** One drawable part of a skinned model and the pass that draws it. */
export interface SkinnedPrimitive {
  geometry: Geometry;
  pass: SkinnedInstancedPass;
}

/**
 * What every SkinnedInstance of one glTF model shares: the poses, the clip
 * player, the joint matrix buffer, and one pass per primitive. SkinnedModelManager creates and
 * frees these.
 */
export class SkinnedModel {
  readonly poses: PoseStore;
  readonly player: ClipPlayer;
  readonly chain: ChainLayer;
  readonly lookAt: LookAtLayer;
  readonly footIK: FootIKLayer;
  readonly schedule: PoseSchedule;
  readonly primitives: SkinnedPrimitive[] = [];
  /** Local bounds that hold the model however its joints bend: a cube of the
   *  bind pose's radius about the origin. */
  readonly localBounds = new Box3();
  jointBuffer: GPUBuffer | null = null;
  /**
   * The joint matrices as `jointBuffer` held them at the end of the previous
   * frame, for motion vectors. Slots are last frame's slots. Replaced when
   * `jointBuffer` grows.
   */
  previousJointBuffer: GPUBuffer | null = null;
  /** Changes when `jointBuffer` is replaced, so bind groups on it rebuild. */
  bufferRevision = 0;

  private bufferCapacity = 0;
  private capsules: Float32Array | null = null;
  private mass: MassCentre | null = null;
  /** Whether `previousJointBuffer` equals `jointBuffer`. */
  private previousInSync = false;
  private preparedFrame = -1;

  /** A capsule per joint round the body it drives, in bind space. See buildHitCapsules. */
  get hitCapsules(): Float32Array {
    return (this.capsules ??= buildHitCapsules(
      this.poses.skeleton,
      this.primitives.map((p) => p.geometry)
    ));
  }

  /** The middle of the body's mass in bind space. See buildMassCentre. */
  get massCentre(): MassCentre {
    return (this.mass ??= buildMassCentre(
      this.poses.skeleton,
      this.primitives.map((p) => p.geometry)
    ));
  }

  constructor(renderer: Renderer, model: GltfModel) {
    if (!model.skeleton) throw new Error('Skinned model has no skeleton.');

    const skinned: GltfPrimitive[] = [];
    for (const node of model.roots) collectSkinned(node, skinned);
    if (skinned.length === 0)
      throw new Error('Skinned model has no skinned primitives.');

    this.poses = new PoseStore(model.skeleton);
    this.schedule = new PoseSchedule(this.poses);
    this.player = new ClipPlayer(this.poses, model.clips);
    this.chain = new ChainLayer(this.poses, this.player);
    this.lookAt = new LookAtLayer(this.poses, this.player);
    this.footIK = new FootIKLayer(this.poses, this.player);

    const r = reach(skinned);
    this.localBounds.min.set(-r, -r, -r);
    this.localBounds.max.set(r, r, r);

    for (const primitive of skinned)
      this.primitives.push({
        geometry: primitive.geometry,
        pass: skinnedPass(renderer, primitive, this),
      });
  }

  /**
   * Builds the poses due this frame: clips, then procedural layers, then IK,
   * then joint matrices. The camera at `x, y, z` sets how often each builds.
   * Returns how many were built.
   */
  update(dt: number, x: number, y: number, z: number): number {
    const posed = this.player.update(dt, this.schedule.plan(dt, x, y, z));
    this.chain.apply();
    this.lookAt.apply();
    this.footIK.apply();
    this.poses.update();
    return posed;
  }

  /** Rebuilds changed joint matrices and uploads them. False while empty. */
  prepareJoints(renderer: Renderer): boolean {
    const { poses } = this;
    if (poses.count === 0) return false;

    if (this.preparedFrame !== Transform.frame) {
      this.preparedFrame = Transform.frame;
      this.keepPreviousJoints(renderer);
    }

    const grew = this.ensureBuffer(renderer);
    if (grew) this.previousInSync = false;
    poses.update();

    if (poses.jointsChanged || grew) {
      const from = grew ? 0 : poses.changedFrom;
      const to = grew ? poses.count : Math.min(poses.changedTo, poses.count);
      const size = poses.jointCount * 16;
      if (to > from)
        renderer.device.queue.writeBuffer(
          this.jointBuffer!,
          from * size * 4,
          poses.jointMatrices,
          from * size,
          (to - from) * size
        );
      if (to > from) this.previousInSync = false;
      poses.clearJointsChanged();
    }

    return true;
  }

  dispose(): void {
    for (const { pass } of this.primitives) pass.dispose();
    this.jointBuffer?.destroy();
    this.jointBuffer = null;
    this.previousJointBuffer?.destroy();
    this.previousJointBuffer = null;
    this.previousInSync = false;
  }

  /**
   * Copies `jointBuffer` into `previousJointBuffer` before the first upload of
   * a frame, when it changed last frame. The copy has its own submit: a
   * queue.writeBuffer runs before command buffers submitted after it, so a copy
   * in the frame's encoder reads the new joints.
   */
  private keepPreviousJoints(renderer: Renderer): void {
    const current = this.jointBuffer;
    if (!current) return;
    const { device } = renderer;
    if (
      !this.previousJointBuffer ||
      this.previousJointBuffer.size !== current.size
    ) {
      this.previousJointBuffer?.destroy();
      this.previousJointBuffer = device.createBuffer({
        label: 'skinned previous joint matrices',
        size: current.size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.previousInSync = false;
      this.bufferRevision++;
    }
    if (this.previousInSync) return;

    const encoder = device.createCommandEncoder({
      label: 'skinned previous joints',
    });
    encoder.copyBufferToBuffer(
      current,
      0,
      this.previousJointBuffer,
      0,
      current.size
    );
    device.queue.submit([encoder.finish()]);
    this.previousInSync = true;
  }

  /** Sizes the buffer to the pose capacity. True if it was replaced. */
  private ensureBuffer(renderer: Renderer): boolean {
    const { capacity, jointCount } = this.poses;
    if (this.jointBuffer && this.bufferCapacity >= capacity) return false;

    this.jointBuffer?.destroy();
    this.jointBuffer = renderer.device.createBuffer({
      label: 'skinned joint matrices',
      size: capacity * jointCount * MATRIX_BYTES,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    });
    this.bufferCapacity = capacity;
    this.bufferRevision++;
    return true;
  }
}

function collectSkinned(node: GltfNode, out: GltfPrimitive[]): void {
  for (const primitive of node.primitives)
    if (primitive.geometry.joints) out.push(primitive);
  for (const child of node.children) collectSkinned(child, out);
}

/** Bind-pose radius about the model origin over every skinned primitive. */
function reach(primitives: GltfPrimitive[]): number {
  let radius = 0;
  for (const { geometry } of primitives) {
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    for (let i = 0; i < 8; i++) {
      _corner.set(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z
      );
      radius = Math.max(radius, _corner.length());
    }
  }
  return radius;
}

function skinnedPass(
  renderer: Renderer,
  primitive: GltfPrimitive,
  model: SkinnedModel
): SkinnedInstancedPass {
  const template = renderer.materialManager.standardTemplate(
    primitive.materialKey
  );
  if (!template)
    throw new Error(
      `Skinned primitive has no material template for '${primitive.materialKey}'.`
    );

  const pass = createStandardPass(
    renderer,
    template,
    'standard-skinned'
  ) as SkinnedInstancedPass;
  pass.model = model;

  const sampler = (template as { sampler?: GPUSamplerDescriptor }).sampler;
  if (sampler)
    pass.material.sampler = renderer.samplerManager.getOrCreate(
      renderer.device,
      sampler
    );

  return pass;
}
