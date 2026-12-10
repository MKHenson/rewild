import { Geometry } from '../geometry/Geometry';
import { IMaterialPass, SceneCategory } from './IMaterialPass';
import shader from '../shaders/stream.wgsl';
import { Renderer } from '..';
import { ProjModelView } from './uniforms/ProjModelView';
import { PerMeshTracker } from './PerMeshTracker';
import { SharedUniformsTracker } from './SharedUniformsTracker';
import { Mesh } from '../core/Mesh';
import { Camera } from '../core/Camera';
import { Lighting } from './uniforms/Lighting';
import { EnvironmentUniforms } from './uniforms/EnvironmentUniforms';
import { ISharedUniformBuffer } from '../../types/IUniformBuffer';
import { waterReflectionSteps } from '../renderers/water/WaterQuality';

const streamGroupIndex = 1;
const lightingGroupIndex = 2;
const environmentGroupIndex = 3;

// StreamParams in stream.wgsl: time, speed, halfWidth, reflectionSteps,
// then the water's extinction and scatter. 48 bytes.
const PARAMS_FLOATS = 12;
// Seconds the clock loops over, so f32 keeps its precision.
const CLOCK_LOOP = 3600;

/** One stream's size and how fast it runs. */
export class StreamUniforms implements ISharedUniformBuffer {
  group: number;
  bindGroup: GPUBindGroup;
  requiresBuild = true;
  /** Metres from the centre line to the banks. */
  halfWidth = 0.5;
  /** Metres a second the surface moves downstream. */
  speed = 1;
  private buffer: GPUBuffer | null = null;
  private refraction: GPUTexture | null = null;
  private data = new Float32Array(PARAMS_FLOATS);

  constructor(group: number) {
    this.group = group;
  }

  destroy(): void {
    this.buffer?.destroy();
    this.buffer = null;
    // Unbound until built again: the draw waits for the capture.
    this.bindGroup = undefined as unknown as GPUBindGroup;
  }

  setNumInstances(_numInstances: number): void {}

  build(renderer: Renderer, layout: GPUBindGroupLayout): void {
    this.destroy();
    this.refraction = renderer.refraction.texture;
    if (!this.refraction) return;
    this.buffer = renderer.device.createBuffer({
      label: 'stream params',
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = renderer.device.createBindGroup({
      label: 'stream params',
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        { binding: 1, resource: this.refraction.createView() },
        {
          binding: 2,
          resource: renderer.textureManager
            .get('water-foam')
            .gpuTexture.createView(),
        },
        { binding: 3, resource: renderer.samplerManager.get('linear') },
        {
          binding: 4,
          resource: renderer.textureManager
            .get('water-normal')
            .gpuTexture.createView(),
        },
      ],
    });
    this.requiresBuild = false;
  }

  prepare(renderer: Renderer, _camera: Camera, _meshes: Mesh[]): void {
    if (this.refraction !== renderer.refraction.texture) {
      this.requiresBuild = true;
      return;
    }
    if (!this.buffer) return;
    const data = this.data;
    data[0] = (renderer.totalDeltaTime / 1000) % CLOCK_LOOP;
    data[1] = this.speed;
    data[2] = this.halfWidth;
    data[3] = renderer.terrainRenderer.waterReflections
      ? waterReflectionSteps(renderer.quality.aspect('water'))
      : 0;
    const water = renderer.terrainRenderer.streamWater;
    for (let c = 0; c < 3; c++) {
      data[4 + c] = water ? water.absorption[c] + water.turbidity : 0;
      data[8 + c] = water ? water.scatter[c] : 0;
    }
    renderer.device.queue.writeBuffer(
      this.buffer,
      0,
      data as ArrayBufferView<ArrayBuffer>
    );
  }
}

/**
 * A stream's ribbon (StreamRibbons), drawn after the water over the
 * refraction capture, which it bends.
 * Its geometry carries uvs of (metres across, metres downstream), normals
 * holding the direction downstream, and uvs1 the share of its flow.
 */
export class StreamPass implements IMaterialPass {
  profileCategory: SceneCategory = 'water';
  transparent = true;
  refracts = true;
  side: GPUFrontFace = 'ccw';
  pipeline: GPURenderPipeline;
  requiresRebuild = true;
  perMeshTracker: PerMeshTracker;
  sharedUniformsTracker: SharedUniformsTracker;
  readonly stream: StreamUniforms;
  private lightingUniforms: Lighting;
  private environmentUniforms: EnvironmentUniforms;

  constructor() {
    this.stream = new StreamUniforms(streamGroupIndex);
    this.lightingUniforms = new Lighting(lightingGroupIndex);
    this.environmentUniforms = new EnvironmentUniforms(
      environmentGroupIndex,
      true
    );
    this.sharedUniformsTracker = new SharedUniformsTracker(this, [
      this.stream,
      this.lightingUniforms,
      this.environmentUniforms,
    ]);
    this.perMeshTracker = new PerMeshTracker(this, () => [
      new ProjModelView(0, true),
    ]);
  }

  init(renderer: Renderer): void {
    this.requiresRebuild = false;
    const { device, sceneColorFormat } = renderer;
    const module = device.createShaderModule({ code: shader });
    this.pipeline = device.createRenderPipeline({
      label: 'Stream Pass',
      layout: 'auto',
      vertex: {
        entryPoint: 'vs',
        module,
        buffers: [
          {
            arrayStride: 4 * 3,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 4 * 2,
            attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x2' }],
          },
          {
            arrayStride: 4 * 3,
            attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 4 * 2,
            attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        entryPoint: 'fs',
        module,
        targets: renderer.sceneTargets(
          {
            format: sceneColorFormat,
            blend: {
              color: {
                srcFactor: 'src-alpha',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
          false,
          false,
          true
        ),
      },
      multisample: { count: renderer.sampleCount },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
        frontFace: this.side,
      },
      depthStencil: {
        depthWriteEnabled: false,
        depthCompare: 'less',
        format: 'depth24plus',
      },
    });

    for (const uniform of this.sharedUniformsTracker.uniforms)
      uniform.requiresBuild = true;
    this.perMeshTracker.meshUniforms.forEach((uniforms) => {
      for (const uniform of uniforms) uniform.requiresBuild = true;
    });
  }

  dispose(): void {
    this.sharedUniformsTracker.dispose();
    this.perMeshTracker.dispose();
  }

  isGeometryCompatible(geometry: Geometry): boolean {
    return !!(
      geometry.vertices &&
      geometry.uvs &&
      geometry.normals &&
      geometry.uvs1
    );
  }

  render(
    renderer: Renderer,
    pass: GPURenderPassEncoder,
    camera: Camera,
    meshes: Mesh[],
    geometry: Geometry
  ): void {
    pass.setPipeline(this.pipeline);
    if (
      !this.sharedUniformsTracker.prepareMeshUniforms(
        renderer,
        pass,
        camera,
        meshes
      )
    )
      return;
    pass.setVertexBuffer(0, geometry.vertexBuffer);
    pass.setVertexBuffer(1, geometry.uvBuffer);
    pass.setVertexBuffer(2, geometry.normalBuffer);
    pass.setVertexBuffer(3, geometry.uv1Buffer);
    pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
    const numIndices = geometry.indices!.length;
    for (const mesh of meshes) {
      this.perMeshTracker.prepareMeshUniforms(mesh, renderer, pass, camera);
      pass.drawIndexed(numIndices);
    }
  }
}
