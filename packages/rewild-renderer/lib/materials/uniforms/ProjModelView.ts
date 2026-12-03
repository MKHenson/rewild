import { Renderer } from '../..';
import { IPerMeshUniformBuffer } from '../../../types/IUniformBuffer';
import { Camera } from '../../core/Camera';
import { Transform } from '../../core/Transform';

/**
 * The per-mesh matrices, as the `Uniforms` struct of the scene shaders lays
 * them out: normalMatrix, projMatrix, modelViewMatrix and selected.
 *
 * With `motion`, the struct also carries `previousModelViewMatrix` after
 * `selected`, and binding 1 of the group is the renderer's FrameMotion uniform
 * (shader-lib/motion.wgsl). Every pipeline drawn in the scene, water or
 * see-through pass sets it. Overlay pipelines leave it off.
 */
export class ProjModelView implements IPerMeshUniformBuffer {
  buffer: GPUBuffer;
  group: number;
  bindGroup: GPUBindGroup;
  requiresBuild: boolean;
  readonly motion: boolean;
  private _selectedArray: Float32Array;

  constructor(group: number, motion = false) {
    this.group = group;
    this.motion = motion;
    this.requiresBuild = true;
    this._selectedArray = new Float32Array(4); // vec4 aligned, only [0] used
  }

  destroy(): void {
    if (this.buffer) {
      this.buffer.destroy();
    }
  }

  build(renderer: Renderer, pipelineLayout: GPUBindGroupLayout): void {
    const { device } = renderer;
    this.requiresBuild = false;

    this.destroy();

    // mat3x3f (48) + 2x mat4x4f (64 each) + selected vec4f (16) = 192 bytes,
    // then previousModelViewMatrix (64) with motion.
    const uniformBufferSize = this.motion ? 256 : 192;
    this.buffer = device.createBuffer({
      size: uniformBufferSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const entries: GPUBindGroupEntry[] = [
      {
        binding: 0,
        resource: {
          buffer: this.buffer,
        },
      },
    ];
    if (this.motion)
      entries.push({
        binding: 1,
        resource: { buffer: renderer.frameMotion.buffer! },
      });

    this.bindGroup = device.createBindGroup({
      label: 'proj-model-view bind group',
      layout: pipelineLayout,
      entries,
    });
  }

  prepare(renderer: Renderer, camera: Camera, transform: Transform): void {
    const { device } = renderer;
    const cameraElements = camera.projectionMatrix.elements;
    const modelViewElements = transform.modelViewMatrix.elements;

    // Use the existing normalMatrix that's computed in the renderer (like Three.js)
    const normalElements = transform.normalMatrix.elements;

    device.queue.writeBuffer(
      this.buffer,
      0,
      normalElements.buffer,
      normalElements.byteOffset,
      normalElements.byteLength
    );

    device.queue.writeBuffer(
      this.buffer,
      48,
      cameraElements.buffer,
      cameraElements.byteOffset,
      cameraElements.byteLength
    );

    device.queue.writeBuffer(
      this.buffer,
      112,
      modelViewElements.buffer,
      modelViewElements.byteOffset,
      modelViewElements.byteLength
    );

    this._selectedArray[0] = transform.selected ? 1.0 : 0.0;
    device.queue.writeBuffer(
      this.buffer,
      176,
      this._selectedArray.buffer,
      this._selectedArray.byteOffset,
      this._selectedArray.byteLength
    );

    if (this.motion) {
      const previous = transform.previousModelViewMatrix.elements;
      device.queue.writeBuffer(
        this.buffer,
        192,
        previous.buffer,
        previous.byteOffset,
        previous.byteLength
      );
    }
  }
}
