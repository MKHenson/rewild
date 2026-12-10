import { Matrix4 } from 'rewild-common';
import { Camera } from '../../core/Camera';
import { Renderer } from '../../Renderer';
import shader from '../../shaders/particles.wgsl';
import skyConstants from '../../shaders/sky/skyConstants.wgsl';
import fogShader from '../../shaders/sky/fog.wgsl';
import {
  PARTICLE_FLOATS,
  PARTICLE_WIND_DRIFT,
  ParticleEffect,
  ParticlePool,
} from './ParticlePool';
import { ParticleEmitter, ParticleEmitters } from './ParticleEmitters';

/** Particles in each texture's pool. */
export const POOL_PARTICLES = 2048;

/** Which particles a draw takes: PASS_ in particles.wgsl. */
export enum ParticleStage {
  /** Those under the sea, before the refraction capture. */
  BelowSea = 0,
  /** Those above the sea, after the atmosphere composite. */
  AboveSea = 1,
  /** All, after the composite, fogged by the water the camera is in. */
  InWater = 2,
}

// ParticleParams in particles.wgsl.
const PARAMS_FLOATS = 56;
// SeaOutput.depth in particles.wgsl.
const SEA_DEPTH_FORMAT: GPUTextureFormat = 'rgba16float';

const _view = new Matrix4();
const _viewProj = new Matrix4();
const _invViewProj = new Matrix4();

interface GpuPool {
  texture: string;
  /** The normal map, or `texture` again when the particles have none. */
  normals: string;
  pool: ParticlePool;
  buffer: GPUBuffer | null;
  group: GPUBindGroup | null;
  /** For the draw under the sea. */
  seaGroup: GPUBindGroup | null;
}

/**
 * Bursts of camera-facing particles, a pool for each texture and normal map. Throw one with
 * `burst`; it lives and fades on its own. For a place that throws bursts over
 * and over, add an emitter (`addEmitter`). See particles.wgsl for where each
 * draw lands in the frame.
 */
export class ParticleSystem {
  /** Seconds on the particles' clock. */
  time = 0;
  private readonly pools = new Map<string, GpuPool>();
  private readonly list: GpuPool[] = [];
  private pipeline: GPURenderPipeline | null = null;
  private seaPipeline: GPURenderPipeline | null = null;
  private seaTexture: GPUTexture | null = null;
  private seaView: GPUTextureView | null = null;
  private seaDrawn = false;
  private params: GPUBuffer | null = null;
  private readonly data = new Float32Array(PARAMS_FLOATS);
  // What the groups were built against; a resize, a new sky or new terrain
  // replaces them.
  private boundDepth: GPUTexture | null = null;
  private boundIrradiance: GPUTexture | null = null;
  private boundUnderWater: GPUBuffer | null = null;
  private boundAtmosphere: GPUBuffer | null = null;

  private readonly emitters: ParticleEmitters;

  constructor(private readonly random: () => number = Math.random) {
    this.emitters = new ParticleEmitters(random);
  }

  /** Starts throwing bursts from `emitter` each frame the eye is within its
   *  reach; returns its ID, for `removeEmitter`. */
  addEmitter(emitter: ParticleEmitter): number {
    return this.emitters.add(emitter);
  }

  /** Stops emitter `id`. Its particles live on. */
  removeEmitter(id: number): void {
    this.emitters.remove(id);
  }

  /** The depth of this frame's particles under the sea, weighed by their
   *  opacity, for RefractionCapture; null when none drew. */
  get seaDepth(): GPUTexture | null {
    return this.seaDrawn ? this.seaTexture : null;
  }

  /** Throws a burst of `effect` from world (x, y, z), `scale` times its
   *  size, count, spread and speed. Each particle also sets off at
   *  (carryX, carryZ) m/s over the ground. */
  burst(
    effect: ParticleEffect,
    x: number,
    y: number,
    z: number,
    scale = 1,
    carryX = 0,
    carryZ = 0
  ): void {
    const key = `${effect.texture}|${effect.normals ?? ''}`;
    let entry = this.pools.get(key);
    if (!entry) {
      entry = {
        texture: effect.texture,
        normals: effect.normals ?? effect.texture,
        pool: new ParticlePool(POOL_PARTICLES, this.random),
        buffer: null,
        group: null,
        seaGroup: null,
      };
      this.pools.set(key, entry);
      this.list.push(entry);
    }
    entry.pool.burst(effect, x, y, z, scale, this.time, carryX, carryZ);
  }

  /** Advances the clock and throws the emitters' bursts that came due, once
   *  a frame before any render, for an eye at `eye`. */
  update(deltaSeconds: number, eye: { x: number; y: number; z: number }): void {
    this.time += deltaSeconds;
    this.seaDrawn = false;
    this.emitters.update(this, deltaSeconds, eye.x, eye.y, eye.z);
  }

  /** Draws the particles `stage` takes over `target`. */
  render(
    renderer: Renderer,
    encoder: GPUCommandEncoder,
    target: GPUTextureView,
    camera: Camera,
    stage: ParticleStage
  ): void {
    const irradiance = renderer.iblIrradianceMap;
    const atmosphere = renderer.sky?.skyRenderer?.finalPass?.uniformBuffer;
    const atmosphereLuts = renderer.sky?.skyRenderer?.atmosphereLuts;
    if (!irradiance || !atmosphere || !atmosphereLuts?.transmittance) return;
    if (!this.alive()) return;
    const { device } = renderer;
    const underWater = renderer.terrainRenderer.underWater.buffer(device);
    if (!this.pipeline) this.pipeline = this.createPipeline(renderer, false);
    if (!this.seaPipeline)
      this.seaPipeline = this.createPipeline(renderer, true);
    if (!this.params)
      this.params = device.createBuffer({
        label: 'particles',
        size: PARAMS_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    const rebind =
      this.boundDepth !== renderer.depthTexture ||
      this.boundIrradiance !== irradiance ||
      this.boundUnderWater !== underWater ||
      this.boundAtmosphere !== atmosphere;
    this.boundDepth = renderer.depthTexture;
    this.boundIrradiance = irradiance;
    this.boundUnderWater = underWater;
    this.boundAtmosphere = atmosphere;

    this.writeParams(renderer, camera, stage);

    for (let i = 0; i < this.list.length; i++) {
      const entry = this.list[i];
      const { texture, normals } = entry;
      let buffer = entry.buffer;
      if (!buffer) {
        buffer = entry.buffer = device.createBuffer({
          label: `particles ${texture}`,
          size: entry.pool.data.byteLength,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        entry.group = null;
      }
      this.upload(device, entry.pool, buffer);
      if (!entry.group || !entry.seaGroup || rebind) {
        entry.group = this.createGroup(
          renderer,
          texture,
          normals,
          buffer,
          false
        );
        entry.seaGroup = this.createGroup(
          renderer,
          texture,
          normals,
          buffer,
          true
        );
      }
    }

    const sea = stage === ParticleStage.BelowSea;
    if (sea) this.prepareSeaTexture(device, renderer.depthTexture);
    const pass = encoder.beginRenderPass({
      label: 'particles',
      colorAttachments: sea
        ? [
            { view: target, loadOp: 'load', storeOp: 'store' },
            {
              view: this.seaView!,
              clearValue: [0, 0, 0, 1],
              loadOp: 'clear',
              storeOp: 'store',
            },
          ]
        : [{ view: target, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(sea ? this.seaPipeline : this.pipeline);
    for (let i = 0; i < this.list.length; i++) {
      const entry = this.list[i];
      pass.setBindGroup(0, sea ? entry.seaGroup! : entry.group!);
      pass.draw(6, entry.pool.capacity);
    }
    pass.end();
    this.seaDrawn = sea;
  }

  private prepareSeaTexture(device: GPUDevice, depth: GPUTexture): void {
    const current = this.seaTexture;
    if (
      current &&
      current.width === depth.width &&
      current.height === depth.height
    )
      return;
    current?.destroy();
    this.seaTexture = device.createTexture({
      label: 'particle sea depth',
      size: [depth.width, depth.height],
      format: SEA_DEPTH_FORMAT,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.seaView = this.seaTexture.createView();
  }

  /** Whether any particle lives. */
  private alive(): boolean {
    for (let i = 0; i < this.list.length; i++)
      if (this.list[i].pool.until > this.time) return true;
    return false;
  }

  dispose(): void {
    for (const entry of this.list) entry.buffer?.destroy();
    this.pools.clear();
    this.list.length = 0;
    this.params?.destroy();
    this.params = null;
    this.pipeline = null;
    this.seaPipeline = null;
    this.seaTexture?.destroy();
    this.seaTexture = null;
    this.seaView = null;
    this.seaDrawn = false;
  }

  private upload(device: GPUDevice, pool: ParticlePool, buffer: GPUBuffer) {
    if (pool.dirtyFirst >= pool.dirtyEnd) return;
    const first = pool.dirtyFirst * PARTICLE_FLOATS;
    const count = (pool.dirtyEnd - pool.dirtyFirst) * PARTICLE_FLOATS;
    device.queue.writeBuffer(buffer, first * 4, pool.data, first, count);
    pool.clean();
  }

  private writeParams(
    renderer: Renderer,
    camera: Camera,
    stage: ParticleStage
  ): void {
    // The view without its translation, so positions stay relative to the
    // camera and small.
    _view.copy(camera.matrixWorldInverse);
    const v = _view.elements;
    v[12] = 0;
    v[13] = 0;
    v[14] = 0;
    _viewProj.multiplyMatrices(camera.projectionMatrix, _view);
    _invViewProj.copy(_viewProj).invert();
    const d = this.data;
    d.set(_viewProj.elements, 0);
    d.set(_invViewProj.elements, 16);
    const w = camera.transform.matrixWorld.elements;
    d[32] = w[12];
    d[33] = w[13];
    d[34] = w[14];
    d[35] = this.time;
    const right = Math.hypot(w[0], w[1], w[2]) || 1;
    const up = Math.hypot(w[4], w[5], w[6]) || 1;
    d[36] = w[0] / right;
    d[37] = w[1] / right;
    d[38] = w[2] / right;
    d[40] = w[4] / up;
    d[41] = w[5] / up;
    d[42] = w[6] / up;
    const sun = renderer.sky.skyRenderer.keyLight;
    const sunAt = sun.transform.position;
    const sunDistance = sunAt.length() || 1;
    d[44] = sun.color.r * sun.intensity;
    d[45] = sun.color.g * sun.intensity;
    d[46] = sun.color.b * sun.intensity;
    d[47] = renderer.terrainRenderer.seaLevel;
    d[48] = sunAt.x / sunDistance;
    d[49] = sunAt.y / sunDistance;
    d[50] = sunAt.z / sunDistance;
    d[51] = stage;
    // The sky's wind is its direction in xz and its windiness.
    const wind = renderer.sky.skyRenderer.wind.vec;
    const length = Math.hypot(wind[0], wind[1]) || 1;
    const drift = PARTICLE_WIND_DRIFT * wind[2];
    d[52] = (wind[0] / length) * drift;
    d[53] = (wind[1] / length) * drift;
    d[54] = 0;
    d[55] = 0;
    renderer.device.queue.writeBuffer(this.params!, 0, d);
  }

  /** `sea` also weighs each particle's depth into the sea depth texture. */
  private createPipeline(renderer: Renderer, sea: boolean): GPURenderPipeline {
    const { device } = renderer;
    const module = device.createShaderModule({
      label: 'particles',
      code: skyConstants + fogShader + shader,
    });
    const color: GPUColorTargetState = {
      format: renderer.sceneColorFormat,
      // Premultiplied, leaving the scene's alpha as it was.
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        alpha: { srcFactor: 'zero', dstFactor: 'one' },
      },
    };
    const depth: GPUColorTargetState = {
      format: SEA_DEPTH_FORMAT,
      // Sums rgb; multiplies alpha by what each particle leaves uncovered.
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one' },
        alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
      },
    };
    return device.createRenderPipeline({
      label: sea ? 'particles under the sea' : 'particles',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: sea ? 'fs_sea' : 'fs',
        targets: sea ? [color, depth] : [color],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
  }

  private createGroup(
    renderer: Renderer,
    texture: string,
    normals: string,
    particles: GPUBuffer,
    sea: boolean
  ): GPUBindGroup {
    const pipeline = sea ? this.seaPipeline! : this.pipeline!;
    const entries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: this.params! } },
      { binding: 1, resource: { buffer: particles } },
      { binding: 2, resource: { buffer: this.boundUnderWater! } },
      {
        binding: 3,
        resource: renderer.textureManager.get(texture).gpuTexture.createView(),
      },
      { binding: 4, resource: renderer.samplerManager.get('linear-clamped') },
      {
        binding: 5,
        resource: renderer.depthTexture.createView({ aspect: 'depth-only' }),
      },
      {
        binding: 6,
        resource: this.boundIrradiance!.createView({ dimension: 'cube' }),
      },
      { binding: 7, resource: renderer.samplerManager.get('linear-clamped') },
      { binding: 8, resource: { buffer: this.boundAtmosphere! } },
      ...renderer.sky.skyRenderer.atmosphereLuts.entries(renderer, 9),
      {
        binding: 12,
        resource: renderer.textureManager.get(normals).gpuTexture.createView(),
      },
    ];
    return renderer.device.createBindGroup({
      label: `particles ${texture}${sea ? ' under the sea' : ''}`,
      layout: pipeline.getBindGroupLayout(0),
      entries,
    });
  }
}
