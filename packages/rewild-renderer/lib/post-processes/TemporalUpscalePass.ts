import { Renderer } from '..';
import { Camera } from '../core/Camera';
import shader from '../shaders/frame-compositing/temporal-upscale.wgsl';

/** Mirrored by Params in temporal-upscale.wgsl. */
const PARAM_FLOATS = 28;

/** How much larger than the scene the output is, per side. */
export const UPSCALE_FACTOR = 2;

/**
 * Temporal upscale (TAAU). Runs after the sky composite, spray and marine
 * snow, and rebuilds the jittered HDR scene at the output size from this
 * frame's samples and the reprojected history (temporal-upscale.wgsl).
 *
 * Owns the targets every pass after it draws into: the output colour and a
 * copy of the scene depth at the output size. The renderer hands them out as
 * `postColorTarget` and `postDepthTexture`.
 *
 * The renderer sets `enabled` each frame from `quality.upscaler`.
 *
 *     renderer.quality.upscaler = 'taau';
 */
export class TemporalUpscalePass {
  /**
   * Turns the upscale on. It also turns on the scene jitter. The renderer
   * sets it each frame from `quality.upscaler`.
   */
  enabled = false;
  /**
   * The cap on accumulated history weight. One sample on a pixel centre is
   * worth 1, so the cap is about how many frames a still pixel averages.
   */
  maxHistory = 12;
  /**
   * The cap for sky pixels. The clouds have their own temporal filter, so
   * the sky keeps a short history here to avoid a second lag.
   */
  skyMaxHistory = 3;
  /**
   * Contrast-adaptive sharpening the tone map applies while the upscale is
   * on, 0 (off) to 1. It offsets the softening of the history filter.
   */
  sharpness = 1;

  colorTexture: GPUTexture | null = null;
  colorView: GPUTextureView | null = null;
  depthTexture: GPUTexture | null = null;

  private readonly history: (GPUTexture | null)[] = [null, null];
  private readonly historyViews: (GPUTextureView | null)[] = [null, null];
  /** Per output pixel, how locked a thin feature is, 0 to 1. Paired with history. */
  private readonly locks: (GPUTexture | null)[] = [null, null];
  private readonly lockViews: (GPUTextureView | null)[] = [null, null];
  /** The history slot this frame writes. The other holds last frame's. */
  private current = 0;
  private historyValid = false;

  private pipeline: GPURenderPipeline | null = null;
  private depthPipeline: GPURenderPipeline | null = null;
  private params: GPUBuffer | null = null;
  private readonly paramsData = new Float32Array(PARAM_FLOATS);
  private readonly bindGroups: (GPUBindGroup | null)[] = [null, null];
  private depthBindGroup: GPUBindGroup | null = null;
  private boundScene: GPUTexture | null = null;

  /** Makes the targets match the output size, or frees them when off. */
  prepare(renderer: Renderer): void {
    if (!this.enabled) {
      this.release();
      return;
    }
    const { device, postWidth, postHeight } = renderer;
    if (
      this.colorTexture &&
      this.colorTexture.width === postWidth &&
      this.colorTexture.height === postHeight
    )
      return;

    this.release();
    const size = [postWidth, postHeight];
    this.colorTexture = device.createTexture({
      label: 'taau-output',
      size,
      format: renderer.sceneColorFormat,
      // COPY_SRC: the water lens copies the frame to blur it.
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.colorView = this.colorTexture.createView();
    for (let i = 0; i < 2; i++) {
      const texture = device.createTexture({
        label: `taau-history-${i}`,
        size,
        format: 'rgba16float',
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.history[i] = texture;
      this.historyViews[i] = texture.createView();
      const lock = device.createTexture({
        label: `taau-lock-${i}`,
        size,
        format: 'r16float',
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.locks[i] = lock;
      this.lockViews[i] = lock.createView();
    }
    this.depthTexture = device.createTexture({
      label: 'taau-depth',
      size,
      format: 'depth24plus',
      usage:
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING,
    });
    this.historyValid = false;
    this.boundScene = null;
  }

  /** Resolves this frame into `colorTexture` and copies the depth across. */
  render(renderer: Renderer, camera: Camera): void {
    if (!this.enabled || !this.colorView || !this.depthTexture) return;
    const { device } = renderer;
    this.build(renderer);

    const scene = renderer.sceneColorTarget;
    if (this.boundScene !== scene) this.bindScene(renderer, scene);

    const motion = renderer.frameMotion;
    if (motion.cut) this.historyValid = false;

    const data = this.paramsData;
    data.set(camera.projectionMatrixInverse.elements, 0);
    data[16] = renderer.sceneWidth;
    data[17] = renderer.sceneHeight;
    data[18] = renderer.postWidth;
    data[19] = renderer.postHeight;
    data[20] = motion.jitterPixels[0];
    data[21] = motion.jitterPixels[1];
    data[22] = this.historyValid ? 1 : 0;
    data[23] = this.maxHistory;
    data[24] = this.skyMaxHistory;
    device.queue.writeBuffer(this.params!, 0, data);

    const encoder = device.createCommandEncoder({ label: 'taau encoder' });
    const pass = encoder.beginRenderPass({
      label: 'taau resolve',
      colorAttachments: [
        { view: this.colorView, loadOp: 'clear', storeOp: 'store' },
        {
          view: this.historyViews[this.current]!,
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: this.lockViews[this.current]!,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      timestampWrites: renderer.frameCompositor.gpuTimer?.writes('taau'),
    });
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, this.bindGroups[this.current]!);
    pass.draw(3);
    pass.end();

    const depthPass = encoder.beginRenderPass({
      label: 'taau depth',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.depthTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    depthPass.setPipeline(this.depthPipeline!);
    depthPass.setBindGroup(0, this.depthBindGroup!);
    depthPass.draw(3);
    depthPass.end();
    device.queue.submit([encoder.finish()]);

    this.current = 1 - this.current;
    this.historyValid = true;
  }

  private build(renderer: Renderer): void {
    if (this.pipeline) return;
    const { device } = renderer;
    const module = device.createShaderModule({
      label: 'taau shader',
      code: shader,
    });
    this.pipeline = device.createRenderPipeline({
      label: 'taau resolve pipeline',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          { format: renderer.sceneColorFormat },
          { format: 'rgba16float' },
          { format: 'r16float' },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.depthPipeline = device.createRenderPipeline({
      label: 'taau depth pipeline',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fsDepth', targets: [] },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: true,
        depthCompare: 'always',
      },
      primitive: { topology: 'triangle-list' },
    });
    this.params = device.createBuffer({
      label: 'taau params',
      size: this.paramsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  /** Bind groups over the scene targets, one per history slot. */
  private bindScene(renderer: Renderer, scene: GPUTexture): void {
    const { device } = renderer;
    this.boundScene = scene;
    const sceneView = scene.createView();
    const depthView = renderer.depthTexture.createView();
    for (let i = 0; i < 2; i++) {
      this.bindGroups[i] = device.createBindGroup({
        label: `taau bind group ${i}`,
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sceneView },
          { binding: 1, resource: renderer.sceneMotionTarget.createView() },
          { binding: 2, resource: depthView },
          // Slot i writes history i and reads the other.
          { binding: 3, resource: this.historyViews[1 - i]! },
          {
            binding: 4,
            resource: renderer.samplerManager.get('linear-clamped'),
          },
          { binding: 5, resource: { buffer: this.params! } },
          { binding: 6, resource: { buffer: renderer.frameMotion.buffer! } },
          {
            binding: 7,
            resource: renderer.sceneReactiveTarget.createView(),
          },
          { binding: 8, resource: this.lockViews[1 - i]! },
        ],
      });
    }
    this.depthBindGroup = device.createBindGroup({
      label: 'taau depth bind group',
      layout: this.depthPipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 2, resource: depthView },
        { binding: 5, resource: { buffer: this.params! } },
      ],
    });
  }

  private release(): void {
    this.colorTexture?.destroy();
    this.depthTexture?.destroy();
    for (let i = 0; i < 2; i++) {
      this.history[i]?.destroy();
      this.history[i] = null;
      this.historyViews[i] = null;
      this.locks[i]?.destroy();
      this.locks[i] = null;
      this.lockViews[i] = null;
    }
    this.colorTexture = null;
    this.colorView = null;
    this.depthTexture = null;
    this.bindGroups[0] = null;
    this.bindGroups[1] = null;
    this.depthBindGroup = null;
    this.boundScene = null;
    this.historyValid = false;
  }

  dispose(): void {
    this.release();
    this.params?.destroy();
    this.params = null;
    this.pipeline = null;
    this.depthPipeline = null;
  }
}
