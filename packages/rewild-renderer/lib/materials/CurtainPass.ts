import { Geometry } from '../geometry/Geometry';
import { IMaterialPass, SceneCategory } from './IMaterialPass';
import shader from '../shaders/curtain.wgsl';
import { Renderer } from '..';
import { ProjModelView } from './uniforms/ProjModelView';
import { PerMeshTracker } from './PerMeshTracker';
import { SharedUniformsTracker } from './SharedUniformsTracker';
import { Mesh } from '../core/Mesh';
import { Camera } from '../core/Camera';
import { Lighting } from './uniforms/Lighting';
import { EnvironmentUniforms } from './uniforms/EnvironmentUniforms';
import { ISharedUniformBuffer } from '../../types/IUniformBuffer';

const curtainGroupIndex = 1;
const lightingGroupIndex = 2;
const environmentGroupIndex = 3;

// CurtainParams in curtain.wgsl: time, halfWidth, speed, drop, the water's
// scatter, then margin and share. 48 bytes.
const PARAMS_FLOATS = 12;
// Seconds the clock loops over, so f32 keeps its precision.
const CLOCK_LOOP = 3600;

/** One curtain's size and how fast its water falls. */
export class CurtainUniforms implements ISharedUniformBuffer {
  group: number;
  bindGroup: GPUBindGroup;
  requiresBuild = true;
  /** Metres from the stream's centre line to its banks, as the stream's
   *  halfWidth. */
  halfWidth = 1;
  /** Metres a second the water leaves the lip at. */
  speed = 1;
  /** Metres the sheet falls. */
  drop = 1;
  /** Share of the stream's drawn margin at the lip. */
  margin = 1;
  /** Share of the stream's flow at the lip. */
  share = 1;
  private buffer: GPUBuffer | null = null;
  private data = new Float32Array(PARAMS_FLOATS);

  constructor(group: number) {
    this.group = group;
  }

  destroy(): void {
    this.buffer?.destroy();
    this.buffer = null;
  }

  setNumInstances(_numInstances: number): void {}

  build(renderer: Renderer, layout: GPUBindGroupLayout): void {
    this.destroy();
    this.buffer = renderer.device.createBuffer({
      label: 'curtain params',
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = renderer.device.createBindGroup({
      label: 'curtain params',
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        {
          binding: 1,
          resource: renderer.textureManager
            .get('water-foam')
            .gpuTexture.createView(),
        },
        { binding: 2, resource: renderer.samplerManager.get('linear') },
      ],
    });
    this.requiresBuild = false;
  }

  prepare(renderer: Renderer, _camera: Camera, _meshes: Mesh[]): void {
    if (!this.buffer) return;
    const data = this.data;
    data[0] = (renderer.totalDeltaTime / 1000) % CLOCK_LOOP;
    data[1] = this.halfWidth;
    data[2] = this.speed;
    data[3] = this.drop;
    const water = renderer.terrainRenderer.streamWater;
    for (let c = 0; c < 3; c++) data[4 + c] = water ? water.scatter[c] : 0;
    data[8] = this.margin;
    data[9] = this.share;
    renderer.device.queue.writeBuffer(
      this.buffer,
      0,
      data as ArrayBufferView<ArrayBuffer>
    );
  }
}

/**
 * A stream's curtain (StreamCurtains), blended over the scene after the
 * water. Its geometry carries uvs of (metres across, seconds since the water
 * left the lip), normals holding the direction the water falls in, and uvs1
 * the share and metres of the drop fallen.
 */
export class CurtainPass implements IMaterialPass {
  profileCategory: SceneCategory = 'water';
  transparent = true;
  side: GPUFrontFace = 'ccw';
  pipeline: GPURenderPipeline;
  requiresRebuild = true;
  perMeshTracker: PerMeshTracker;
  sharedUniformsTracker: SharedUniformsTracker;
  readonly curtain: CurtainUniforms;
  private lightingUniforms: Lighting;
  private environmentUniforms: EnvironmentUniforms;

  constructor() {
    this.curtain = new CurtainUniforms(curtainGroupIndex);
    this.lightingUniforms = new Lighting(lightingGroupIndex);
    this.environmentUniforms = new EnvironmentUniforms(
      environmentGroupIndex,
      true
    );
    this.sharedUniformsTracker = new SharedUniformsTracker(this, [
      this.curtain,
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
    const attribute = (location: number, size: 2 | 3) => ({
      arrayStride: 4 * size,
      attributes: [
        {
          shaderLocation: location,
          offset: 0,
          format: `float32x${size}` as GPUVertexFormat,
        },
      ],
    });
    this.pipeline = device.createRenderPipeline({
      label: 'Curtain Pass',
      layout: 'auto',
      vertex: {
        entryPoint: 'vs',
        module,
        buffers: [
          attribute(0, 3),
          attribute(1, 2),
          attribute(2, 3),
          attribute(3, 2),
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
