import { Geometry } from '../geometry/Geometry';
import shader from '../shaders/standard-skinned.wgsl';
import { Renderer } from '..';
import { SharedUniformsTracker } from './SharedUniformsTracker';
import { Camera } from '../core/Camera';
import { StandardMaterial } from './uniforms/StandardMaterial';
import { Lighting } from './uniforms/Lighting';
import { EnvironmentUniforms } from './uniforms/EnvironmentUniforms';
import { StandardPassBase } from './StandardPassBase';
import { ShaderDefines, composeShader } from '../utils/shaderDefines';
import { IVisualComponent } from '../../types/interfaces';
import { IS_SKINNED_INSTANCED_PASS } from '../typeGuards';
import type { SkinnedMesh } from '../core/SkinnedMesh';
import type { SkinnedModel } from '../renderers/skinning/SkinnedModel';
import { Transform } from '../core/Transform';

const materialGroupIndex = 0;
const instanceGroupIndex = 1;
const lightingGroup = 2;
const environmentGroup = 3;

/** world + slot + faces, padded to SkinnedInstance's std430 size in the shaders. */
export const SKINNED_INSTANCE_FLOATS = 20;
/** Offset of `faces` in an instance. */
const FACES_OFFSET = 17;
const FACES_BOTH = 0;
const FACES_BACK = 1;
const FACES_FRONT = 2;

// Back-to-front by view-space depth, which is negative in front of the camera.
const sortFarthestFirst = (a: IVisualComponent, b: IVisualComponent) =>
  a.transform.modelViewMatrix.elements[14] -
  b.transform.modelViewMatrix.elements[14];
/** projMatrix + viewMatrix + params, matching Uniforms in standard-skinned.wgsl. */
const UNIFORM_FLOATS = 16 * 2 + 4;
/**
 * previousModelView + slot + valid, padded to PreviousSkin's std430 size in
 * standard-skinned.wgsl.
 */
const PREVIOUS_SKIN_FLOATS = 20;
const PREVIOUS_SLOT_OFFSET = 16;
const PREVIOUS_VALID_OFFSET = 17;

/** The pose slots a mesh drew in, this frame and the frame before. */
interface SlotHistory {
  frame: number;
  slot: number;
  previousFrame: number;
  previousSlot: number;
}

/**
 * Records that `mesh` draws from `slot` this frame. Returns the slot it drew
 * from in the previous frame, or -1 when it did not draw then.
 */
export function previousSlotOf(
  history: WeakMap<IVisualComponent, SlotHistory>,
  mesh: IVisualComponent,
  slot: number,
  frame: number
): number {
  let entry = history.get(mesh);
  if (!entry) {
    entry = { frame: -1, slot: -1, previousFrame: -1, previousSlot: -1 };
    history.set(mesh, entry);
  }
  if (entry.frame !== frame) {
    entry.previousFrame = entry.frame;
    entry.previousSlot = entry.slot;
    entry.frame = frame;
  }
  entry.slot = slot;
  return entry.previousFrame === frame - 1 ? entry.previousSlot : -1;
}

/**
 * Packs a SkinnedMesh's world matrix and pose slot as instance `index` of
 * `data`, with `slots` a Uint32Array view over the same buffer, and reports
 * the slot as drawn to the model's pose schedule.
 */
export function writeSkinnedInstance(
  model: SkinnedModel,
  mesh: IVisualComponent,
  data: Float32Array,
  slots: Uint32Array,
  index: number
): void {
  const o = index * SKINNED_INSTANCE_FLOATS;
  const m = mesh.transform.matrixWorld.elements;
  const slot = (mesh as SkinnedMesh).instance.slot;
  data.set(m, o);
  slots[o + 16] = slot;
  slots[o + FACES_OFFSET] = FACES_BOTH;
  model.schedule.seen(slot, m[12], m[13], m[14]);
}

/**
 * Packs a mesh's previous pose as instance `index` of `data`: its previous
 * model-view in the current view space, the pose slot it drew from last frame,
 * and whether that pose is known. `slots` is a Uint32Array view over `data`.
 */
function writePreviousSkin(
  mesh: IVisualComponent,
  previousSlot: number,
  valid: boolean,
  data: Float32Array,
  slots: Uint32Array,
  index: number
): void {
  const o = index * PREVIOUS_SKIN_FLOATS;
  data.set(mesh.transform.previousModelViewMatrix.elements, o);
  slots[o + PREVIOUS_SLOT_OFFSET] = valid ? previousSlot : 0;
  slots[o + PREVIOUS_VALID_OFFSET] = valid ? 1 : 0;
}

/**
 * StandardPass's shading over skinned meshes: every visible SkinnedMesh of one
 * model primitive is one instanced draw. Each frame the pass writes the drawn
 * meshes' world matrices and pose slots; the joint matrices come from the
 * model's shared buffer, indexed by slot.
 */
export class SkinnedInstancedPass extends StandardPassBase {
  readonly [IS_SKINNED_INSTANCED_PASS] = true as const;

  pipeline: GPURenderPipeline;
  perMeshTracker: SharedUniformsTracker;
  material: StandardMaterial;
  lightingUniforms: Lighting;
  environmentUniforms: EnvironmentUniforms;
  /** The model whose poses this pass draws. Set by SkinnedModel. */
  model: SkinnedModel | null = null;
  /** `performance.now()` and mesh count of the last draw, for the debug
   *  commands. */
  lastDrawn = 0;
  lastDrawnCount = 0;

  private instanceData = new Float32Array(0);
  private instanceSlots = new Uint32Array(0);
  private instanceBuffer: GPUBuffer | null = null;
  /** Last frame's pose of each instance, for motion vectors. */
  private previousData = new Float32Array(0);
  private previousSlots = new Uint32Array(0);
  private previousBuffer: GPUBuffer | null = null;
  private bindGroupPreviousJoints: GPUBuffer | null = null;
  private readonly slotHistory = new WeakMap<IVisualComponent, SlotHistory>();
  private uniformBuffer: GPUBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private bindGroupPipeline: GPURenderPipeline | null = null;
  private bindGroupJoints: GPUBuffer | null = null;
  private bindGroupUnderWater: GPUBuffer | null = null;
  private readonly frameUniforms = new Float32Array(UNIFORM_FLOATS);

  constructor() {
    super();
    this.material = new StandardMaterial(materialGroupIndex);
    this.lightingUniforms = new Lighting(lightingGroup);
    this.environmentUniforms = new EnvironmentUniforms(
      environmentGroup,
      true,
      true,
      true
    );

    this.perMeshTracker = new SharedUniformsTracker(this, [
      this.material,
      this.lightingUniforms,
      this.environmentUniforms,
    ]);
  }

  get drawsInOwnPass(): boolean {
    return this.transparent;
  }

  /** A see-through skin writes depth too, so the water's fog and
   *  absorption reach it rather than what lies behind it. Instances are
   *  sorted far to near, so nothing drawn later is hidden by it wrongly. */
  protected depthStencilState(): GPUDepthStencilState {
    return { ...super.depthStencilState(), depthWriteEnabled: true };
  }

  protected shaderDefines(): ShaderDefines {
    return { ...super.shaderDefines(), SEE_THROUGH: this.transparent };
  }

  protected invalidatePipeline(): void {
    this.requiresRebuild = true;
    for (const uniform of this.perMeshTracker.uniforms)
      uniform.requiresBuild = true;
  }

  isGeometryCompatible(geometry: Geometry): boolean {
    return (
      !!geometry.joints &&
      !!geometry.weights &&
      super.isGeometryCompatible(geometry)
    );
  }

  /** The standard layout, then JOINTS_0 and WEIGHTS_0 at locations 5 and 6. */
  protected vertexBufferLayouts(): GPUVertexBufferLayout[] {
    return [
      ...super.vertexBufferLayouts(),
      {
        arrayStride: 2 * 4,
        attributes: [{ shaderLocation: 5, offset: 0, format: 'uint16x4' }],
      },
      {
        arrayStride: 4 * 4,
        attributes: [{ shaderLocation: 6, offset: 0, format: 'float32x4' }],
      },
    ];
  }

  protected setVertexBuffers(
    pass: GPURenderPassEncoder,
    geometry: Geometry
  ): void {
    super.setVertexBuffers(pass, geometry);
    const slot =
      3 + (this.bindsVertexColors() ? 1 : 0) + (this.vertexTangents ? 1 : 0);
    pass.setVertexBuffer(slot, geometry.jointBuffer);
    pass.setVertexBuffer(slot + 1, geometry.weightBuffer);
  }

  init(renderer: Renderer): void {
    this.requiresRebuild = false;
    const { device, sceneColorFormat } = renderer;
    const module = device.createShaderModule({
      label: 'standard skinned shader',
      code: composeShader([shader], this.shaderDefines()),
    });

    this.pipeline = device.createRenderPipeline({
      label: 'Standard Skinned Pass',
      layout: 'auto',
      vertex: {
        entryPoint: this.vertexEntryPoint(),
        module,
        buffers: this.vertexBufferLayouts(),
      },
      fragment: {
        entryPoint: 'fs',
        module,
        targets: renderer.sceneTargets(
          { format: sceneColorFormat, blend: this.blendState() },
          !this.transparent
        ),
      },
      multisample: { count: renderer.sampleCount },
      primitive: this.primitiveState(),
      depthStencil: this.depthStencilState(),
    });
  }

  dispose(): void {
    this.perMeshTracker.dispose();
    this.instanceBuffer?.destroy();
    this.uniformBuffer?.destroy();
    this.previousBuffer?.destroy();
    this.instanceBuffer = null;
    this.uniformBuffer = null;
    this.previousBuffer = null;
    this.bindGroup = null;
  }

  render(
    renderer: Renderer,
    pass: GPURenderPassEncoder,
    camera: Camera,
    meshes: IVisualComponent[],
    geometry: Geometry
  ): void {
    const model = this.model;
    const count = meshes.length;
    if (!model || count === 0 || !model.prepareJoints(renderer)) return;

    pass.setPipeline(this.pipeline);
    this.setVertexBuffers(pass, geometry);
    if (
      !this.perMeshTracker.prepareMeshUniforms(renderer, pass, camera, meshes)
    )
      return;

    const { device } = renderer;
    // See-through instances blend only far to near, and a two-sided one only
    // back faces first: it is written twice.
    if (this.transparent) meshes.sort(sortFarthestFirst);
    const split = this.transparent && this.doubleSided;
    const instances = split ? count * 2 : count;
    this.ensureInstanceCapacity(renderer, instances);
    const data = this.instanceData;
    const slots = this.instanceSlots;
    const previousData = this.previousData;
    const previousSlots = this.previousSlots;
    // Without last frame's joints, every instance draws its current pose as
    // its previous one.
    const hasPreviousJoints = model.previousJointBuffer !== null;
    const frame = Transform.frame;
    for (let i = 0; i < count; i++) {
      const mesh = meshes[i];
      const previousSlot = previousSlotOf(
        this.slotHistory,
        mesh,
        (mesh as SkinnedMesh).instance.slot,
        frame
      );
      const valid = hasPreviousJoints && previousSlot >= 0;
      if (!split) {
        writeSkinnedInstance(model, mesh, data, slots, i);
        writePreviousSkin(mesh, previousSlot, valid, previousData, previousSlots, i);
        continue;
      }
      const back = 2 * i * SKINNED_INSTANCE_FLOATS;
      const front = back + SKINNED_INSTANCE_FLOATS;
      writeSkinnedInstance(model, mesh, data, slots, 2 * i);
      data.copyWithin(front, back, front);
      slots[back + FACES_OFFSET] = FACES_BACK;
      slots[front + FACES_OFFSET] = FACES_FRONT;
      writePreviousSkin(mesh, previousSlot, valid, previousData, previousSlots, 2 * i);
      writePreviousSkin(mesh, previousSlot, valid, previousData, previousSlots, 2 * i + 1);
    }
    device.queue.writeBuffer(
      this.instanceBuffer!,
      0,
      data,
      0,
      instances * SKINNED_INSTANCE_FLOATS
    );
    device.queue.writeBuffer(
      this.previousBuffer!,
      0,
      previousData,
      0,
      instances * PREVIOUS_SKIN_FLOATS
    );

    const uniforms = this.frameUniforms;
    uniforms.set(camera.projectionMatrix.elements, 0);
    uniforms.set(camera.matrixWorldInverse.elements, 16);
    uniforms[32] = model.poses.jointCount;
    uniforms[33] =
      this.transparent && !renderer.terrainRenderer.underWater.submerged
        ? 1
        : 0;
    device.queue.writeBuffer(this.uniformBuffer!, 0, uniforms);

    pass.setBindGroup(instanceGroupIndex, this.instanceBindGroup(renderer));
    pass.drawIndexed(geometry.indices!.length, instances);
    this.lastDrawn = performance.now();
    this.lastDrawnCount = count;
  }

  /** Grows the per-draw instance buffer to hold `count` meshes. */
  private ensureInstanceCapacity(renderer: Renderer, count: number): void {
    const { device } = renderer;
    this.uniformBuffer ??= device.createBuffer({
      label: 'skinned pass uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const floats = count * SKINNED_INSTANCE_FLOATS;
    if (this.instanceBuffer && this.instanceData.length >= floats) return;

    const capacity = Math.max(8, 1 << Math.ceil(Math.log2(count)));
    this.instanceData = new Float32Array(capacity * SKINNED_INSTANCE_FLOATS);
    this.instanceSlots = new Uint32Array(this.instanceData.buffer);
    this.instanceBuffer?.destroy();
    this.instanceBuffer = device.createBuffer({
      label: 'skinned pass instances',
      size: this.instanceData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.previousData = new Float32Array(capacity * PREVIOUS_SKIN_FLOATS);
    this.previousSlots = new Uint32Array(this.previousData.buffer);
    this.previousBuffer?.destroy();
    this.previousBuffer = device.createBuffer({
      label: 'skinned pass previous instances',
      size: this.previousData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = null;
  }

  /** An 'auto' layout belongs to one pipeline, and the instance and joint
   *  buffers are replaced as they grow. */
  private instanceBindGroup(renderer: Renderer): GPUBindGroup {
    const joints = this.model!.jointBuffer!;
    // Before the first previous copy, the current joints stand in. Every
    // instance is marked invalid then, so the shader does not read them.
    const previousJoints = this.model!.previousJointBuffer ?? joints;
    const underWater = renderer.terrainRenderer.underWater.buffer(
      renderer.device
    );
    if (
      this.bindGroup &&
      this.bindGroupPipeline === this.pipeline &&
      this.bindGroupJoints === joints &&
      this.bindGroupPreviousJoints === previousJoints &&
      this.bindGroupUnderWater === underWater
    )
      return this.bindGroup;

    this.bindGroup = renderer.device.createBindGroup({
      label: 'skinned pass instances',
      layout: this.pipeline.getBindGroupLayout(instanceGroupIndex),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer! } },
        { binding: 1, resource: { buffer: this.instanceBuffer! } },
        { binding: 2, resource: { buffer: joints } },
        { binding: 3, resource: { buffer: underWater } },
        { binding: 4, resource: { buffer: this.previousBuffer! } },
        { binding: 5, resource: { buffer: previousJoints } },
        { binding: 6, resource: { buffer: renderer.frameMotion.buffer! } },
      ],
    });
    this.bindGroupPipeline = this.pipeline;
    this.bindGroupJoints = joints;
    this.bindGroupPreviousJoints = previousJoints;
    this.bindGroupUnderWater = underWater;
    return this.bindGroup;
  }
}
