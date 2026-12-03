import { Renderer } from '../..';
import shader from '../../shaders/motion/motion-debug.wgsl';

/**
 * Draws the scene's motion target over the swapchain. Hue is the direction of
 * motion and brightness its length, up to `scale` scene pixels. Mid grey is
 * no motion. Inert while `enabled` is false.
 *
 *     renderer.motionDebug.enabled = true;
 */
export class MotionDebugRenderer {
  enabled = false;
  /** Scene pixels of motion that show at full brightness. */
  scale = 8;

  private pipeline: GPURenderPipeline | null = null;
  private params: GPUBuffer | null = null;
  private readonly paramsData = new Float32Array(4);
  private bindGroup: GPUBindGroup | null = null;
  private boundTexture: GPUTexture | null = null;

  render(renderer: Renderer): void {
    if (!this.enabled) return;
    const { device } = renderer;
    const texture = renderer.sceneMotionTarget;

    if (!this.pipeline) {
      const module = device.createShaderModule({
        label: 'motion debug shader',
        code: shader,
      });
      this.pipeline = device.createRenderPipeline({
        label: 'motion debug pipeline',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: renderer.presentationFormat }],
        },
        primitive: { topology: 'triangle-list' },
      });
      this.params = device.createBuffer({
        label: 'motion debug params',
        size: this.paramsData.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }

    // The motion target is recreated on resize.
    if (this.boundTexture !== texture) {
      this.boundTexture = texture;
      this.bindGroup = device.createBindGroup({
        label: 'motion debug bind group',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texture.createView() },
          { binding: 1, resource: { buffer: this.params! } },
        ],
      });
    }

    this.paramsData[0] = renderer.canvas.width;
    this.paramsData[1] = renderer.canvas.height;
    this.paramsData[2] = this.scale;
    device.queue.writeBuffer(this.params!, 0, this.paramsData);

    const encoder = device.createCommandEncoder({
      label: 'motion debug encoder',
    });
    const pass = encoder.beginRenderPass({
      label: 'motion debug',
      colorAttachments: [
        {
          view: renderer.getCurrentTextureView(),
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup!);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.params?.destroy();
    this.params = null;
    this.pipeline = null;
    this.bindGroup = null;
    this.boundTexture = null;
  }
}
