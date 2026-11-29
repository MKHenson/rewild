import { Renderer } from '../..';
import commonShader from '../../shaders/sky/atmosphere-common.wgsl';
import lutShader from '../../shaders/sky/atmosphereLuts.wgsl';
import {
  Atmosphere,
  ATMOSPHERE_BOTTOM,
  ATMOSPHERE_TOP,
  ATMOSPHERE_UNIFORM_FLOATS,
} from './Atmosphere';

/** Mirrored in atmosphere-common.wgsl. */
const TRANSMITTANCE_SIZE = [256, 64] as const;
const MULTI_SCATTER_SIZE = 32;
const SKY_VIEW_SIZE = [192, 108] as const;
const WORKGROUP = 8;

/** Camera height in km from the planet centre. Mirrors atmosphereViewHeight() in atmosphere.wgsl. */
export function atmosphereViewHeight(cameraY: number): number {
  return Math.min(
    Math.max(ATMOSPHERE_BOTTOM + Math.max(cameraY, 0) * 0.001, ATMOSPHERE_BOTTOM + 0.001),
    ATMOSPHERE_TOP - 0.01
  );
}

/**
 * The atmosphere's lookup tables (Hillaire 2020): transmittance and multiple
 * scattering, rebuilt when the medium changes, and the sky-view table, rebuilt
 * every frame for the sun and camera height. Created once and never replaced,
 * since material bind groups hold views of them.
 */
export class AtmosphereLuts {
  transmittance: GPUTexture | null = null;
  multiScatter: GPUTexture | null = null;
  skyView: GPUTexture | null = null;

  private uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(ATMOSPHERE_UNIFORM_FLOATS);
  private transmittancePipeline: GPUComputePipeline;
  private multiScatterPipeline: GPUComputePipeline;
  private skyViewPipeline: GPUComputePipeline;
  private transmittanceGroup: GPUBindGroup;
  private multiScatterGroup: GPUBindGroup;
  private skyViewGroup: GPUBindGroup;
  private builtRevision = -1;

  init(renderer: Renderer): void {
    if (this.transmittance) return;
    const { device } = renderer;
    const usage =
      GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    this.transmittance = device.createTexture({
      label: 'atmosphere transmittance LUT',
      size: [TRANSMITTANCE_SIZE[0], TRANSMITTANCE_SIZE[1]],
      format: 'rgba16float',
      usage,
    });
    this.multiScatter = device.createTexture({
      label: 'atmosphere multiple scattering LUT',
      size: [MULTI_SCATTER_SIZE, MULTI_SCATTER_SIZE],
      format: 'rgba16float',
      usage,
    });
    this.skyView = device.createTexture({
      label: 'atmosphere sky-view LUT',
      size: [SKY_VIEW_SIZE[0], SKY_VIEW_SIZE[1]],
      format: 'rgba16float',
      usage,
    });
    this.uniformBuffer = device.createBuffer({
      label: 'atmosphere params',
      size: ATMOSPHERE_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const module = device.createShaderModule({
      label: 'atmosphere LUTs',
      code: commonShader + lutShader,
    });
    const pipeline = (entryPoint: string) =>
      device.createComputePipeline({
        label: `atmosphere ${entryPoint}`,
        layout: 'auto',
        compute: { module, entryPoint },
      });
    this.transmittancePipeline = pipeline('transmittanceMain');
    this.multiScatterPipeline = pipeline('multiScatterMain');
    this.skyViewPipeline = pipeline('skyViewMain');

    const sampler = renderer.samplerManager.get('linear-clamped');
    const params = { binding: 0, resource: { buffer: this.uniformBuffer } };
    this.transmittanceGroup = device.createBindGroup({
      label: 'atmosphere transmittance',
      layout: this.transmittancePipeline.getBindGroupLayout(0),
      entries: [
        params,
        { binding: 4, resource: this.transmittance.createView() },
      ],
    });
    this.multiScatterGroup = device.createBindGroup({
      label: 'atmosphere multiple scattering',
      layout: this.multiScatterPipeline.getBindGroupLayout(0),
      entries: [
        params,
        { binding: 1, resource: sampler },
        { binding: 2, resource: this.transmittance.createView() },
        { binding: 4, resource: this.multiScatter.createView() },
      ],
    });
    this.skyViewGroup = device.createBindGroup({
      label: 'atmosphere sky-view',
      layout: this.skyViewPipeline.getBindGroupLayout(0),
      entries: [
        params,
        { binding: 1, resource: sampler },
        { binding: 2, resource: this.transmittance.createView() },
        { binding: 3, resource: this.multiScatter.createView() },
        { binding: 4, resource: this.skyView.createView() },
      ],
    });
  }

  /**
   * The bind group entries for a shader that samples the LUTs through
   * atmosphere.wgsl: transmittanceLut, skyViewLut and atmosphereSampler at
   * three consecutive bindings from `firstBinding`.
   */
  entries(renderer: Renderer, firstBinding: number): GPUBindGroupEntry[] {
    return [
      { binding: firstBinding, resource: this.transmittance!.createView() },
      { binding: firstBinding + 1, resource: this.skyView!.createView() },
      {
        binding: firstBinding + 2,
        resource: renderer.samplerManager.get('linear-clamped'),
      },
    ];
  }

  render(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    atmosphere: Atmosphere,
    sunX: number,
    sunY: number,
    sunZ: number,
    cameraY: number,
    timestampWrites?: GPUComputePassTimestampWrites
  ): void {
    if (!this.transmittance) return;
    atmosphere.writeUniforms(
      this.uniformData,
      sunX,
      sunY,
      sunZ,
      atmosphereViewHeight(cameraY)
    );
    device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData);

    const pass = encoder.beginComputePass({
      label: 'atmosphere LUTs',
      timestampWrites,
    });
    if (this.builtRevision !== atmosphere.revision) {
      this.builtRevision = atmosphere.revision;
      pass.setPipeline(this.transmittancePipeline);
      pass.setBindGroup(0, this.transmittanceGroup);
      pass.dispatchWorkgroups(
        Math.ceil(TRANSMITTANCE_SIZE[0] / WORKGROUP),
        Math.ceil(TRANSMITTANCE_SIZE[1] / WORKGROUP)
      );
      pass.setPipeline(this.multiScatterPipeline);
      pass.setBindGroup(0, this.multiScatterGroup);
      const groups = Math.ceil(MULTI_SCATTER_SIZE / WORKGROUP);
      pass.dispatchWorkgroups(groups, groups);
    }
    pass.setPipeline(this.skyViewPipeline);
    pass.setBindGroup(0, this.skyViewGroup);
    pass.dispatchWorkgroups(
      Math.ceil(SKY_VIEW_SIZE[0] / WORKGROUP),
      Math.ceil(SKY_VIEW_SIZE[1] / WORKGROUP)
    );
    pass.end();
  }

  dispose(): void {
    this.transmittance?.destroy();
    this.multiScatter?.destroy();
    this.skyView?.destroy();
    this.uniformBuffer?.destroy();
    this.transmittance = null;
    this.multiScatter = null;
    this.skyView = null;
    this.builtRevision = -1;
  }
}
