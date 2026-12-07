import { Matrix4 } from 'rewild-common';
import { Camera } from '../../core/Camera';
import { Renderer } from '../../Renderer';
import updateShader from '../../shaders/sea-spray-update.wgsl';
import drawShader from '../../shaders/sea-spray.wgsl';
import skyConstants from '../../shaders/sky/skyConstants.wgsl';
import fogShader from '../../shaders/sky/fog.wgsl';
import { MIST_GRID, MIST_TEXTURE } from '../particles/ParticlePool';
import { OceanFFT } from './OceanFFT';

// Sea spray: a pool of particles that rise from breaking crests near the
// camera (after GodotOceanWaves). A compute pass spawns them where the ocean's
// foam is thick over open sea, and surf where shore waves break, as the
// crests arrive. A draw after the atmosphere composite animates them on the
// waves and fogs them as the scene is fogged. Another pass finds where crests
// hit rock or shore waves break, and hands each impact back to the CPU
// (onImpact) to splash.

/** Particles in the pool. */
export const SPRAY_PARTICLES = 4096;
const PARTICLE_BYTES = 48;

// SprayImpacts in sea-spray-common.wgsl: a count, then MAX_IMPACTS
// SprayImpacts of two vec4fs each.
const MAX_IMPACTS = 16;
const IMPACT_FLOATS = 8;
const IMPACTS_BYTES = 16 + MAX_IMPACTS * IMPACT_FLOATS * 4;
// IMPACT_TRIES in sea-spray-update.wgsl, 64 a workgroup.
const IMPACT_TRIES = 256;
// Buffers the impacts are read back through. A read lands a few frames late.
const IMPACT_READS = 3;
// Most impacts that can be saved up to fire at once.
const IMPACT_BURST = 2;

// The depth mask: metres of sea on a grid around the camera, from the
// terrain's heights, so spray rises only over open water and plumes only
// beside known land. It spans the
// spray's reach and is rebuilt when the camera crosses a texel or every
// MASK_REFRESH seconds, as chunks load.
const MASK_TEXELS = 64;
const MASK_REFRESH = 1;

// SprayParams in sea-spray-common.wgsl.
const PARAMS_FLOATS = 80;

/** How a puff looks; blended by the windiness between two ends. */
export interface SprayShape {
  /** Metres a puff spans at full strength. */
  size: number;
  /** Metres a puff rises at full strength. */
  rise: number;
  /** Seconds a puff lives, ±30%. */
  lifetime: number;
  /** 0..1. */
  opacity: number;
}

/** What shapes the spray; see SprayParams in sea-spray-common.wgsl. */
export interface SpraySettings {
  /** The shape when the first crests break, at MODERATE_WINDINESS and below. */
  moderate: SprayShape;
  /** The shape in a storm, at windiness 1. */
  storm: SprayShape;
  /** Foam coverage 0..1 a crest needs to throw spray. */
  spawnFoam: number;
  /** Metres from the camera spray reaches. */
  reach: number;
  /** Windiness 0..1 below which none rises. */
  minWindiness: number;
  /** Metres a second a puff drifts downwind in full wind. */
  drift: number;
  /** Surf thrown where a shore wave breaks, at full strength. */
  surf: SprayShape;
  /** 0..1: share of the pool kept for surf. */
  shoreShare: number;
  /** Windiness 0..1 below which no surf rises. */
  surfMinWindiness: number;
  /** Metres of wave height a crest needs to splash on rock, or to throw surf. */
  impactMinHeight: number;
  /** Metres of wave height at which surf and impacts are at full strength. */
  shoreFullHeight: number;
  /** Metres from the camera crests are seen to hit rock or break. At most
   *  `reach`. */
  impactReach: number;
  /** Most crests hitting rock handed to onImpact a second. */
  rocksPerSecond: number;
  /** Most breaking shore waves handed to onImpact a second. */
  surfsPerSecond: number;
}

/** What an impact is: a crest hitting rock, or a shore wave breaking. In the
 *  order of IMPACT_ROCK and IMPACT_SURF in sea-spray-common.wgsl. */
export const IMPACT_KINDS = ['rock', 'surf'] as const;
export type SprayImpactKind = typeof IMPACT_KINDS[number];

/** Where a crest hit rock or a shore wave broke. */
export interface SprayImpact {
  kind: SprayImpactKind;
  /** World position on the water. */
  x: number;
  y: number;
  z: number;
  /** 0..1, from the wave's height and, for surf, how hard it breaks. */
  strength: number;
  /** Metres a second its water is carried over the ground. */
  carryX: number;
  carryZ: number;
}

export type SprayImpactListener = (impact: SprayImpact) => void;

/** Windiness at which the spray has its moderate shape. It blends to the
 *  storm shape at 1. */
export const MODERATE_WINDINESS = 0.7;

// Opacities are for the mist atlas, about 2.5 times thinner than the single
// spray image it replaced. Puffs are big and rise little, so they lie on the
// sea as a haze, with their lower half behind the water.
export const DEFAULT_SPRAY: SpraySettings = {
  moderate: { size: 6, rise: 0.4, lifetime: 2, opacity: 0.12 },
  storm: { size: 30, rise: 0.6, lifetime: 3.2, opacity: 0.12 },
  spawnFoam: 0.75,
  reach: 150,
  minWindiness: 0.45,
  drift: 2,
  surf: { size: 20, rise: 1, lifetime: 2.6, opacity: 0.12 },
  shoreShare: 0.25,
  surfMinWindiness: 0.7,
  impactMinHeight: 1.2,
  shoreFullHeight: 5,
  impactReach: 100,
  rocksPerSecond: 2,
  surfsPerSecond: 25,
};

/** The shape of the spray at `windiness` 0..1. */
export function sprayShapeAt(
  settings: SpraySettings,
  windiness: number
): SprayShape {
  const t = Math.min(
    1,
    Math.max(0, (windiness - MODERATE_WINDINESS) / (1 - MODERATE_WINDINESS))
  );
  const { moderate: a, storm: b } = settings;
  return {
    size: a.size + (b.size - a.size) * t,
    rise: a.rise + (b.rise - a.rise) * t,
    lifetime: a.lifetime + (b.lifetime - a.lifetime) * t,
    opacity: a.opacity + (b.opacity - a.opacity) * t,
  };
}

// Written over SprayImpacts.count to clear it each frame.
const ZERO_COUNT = new Uint32Array(1);

/** Whether `budgets`, by kind, hold a whole impact of `kind`. If so, it
 *  spends it. */
export function spendImpact(budgets: number[], kind: number): boolean {
  if (!(budgets[kind] >= 1)) return false;
  budgets[kind] -= 1;
  return true;
}

/** The depth mask's value where the ground is not loaded. */
export const UNKNOWN_GROUND = -1;

/** Metres of sea at world (x, z): sea level less the ground, 0 on land, or
 *  UNKNOWN_GROUND where the ground is not loaded. */
export function seaDepthAt(seaLevel: number, ground: number | null): number {
  return ground === null ? UNKNOWN_GROUND : Math.max(0, seaLevel - ground);
}

export class SeaSpray {
  settings: SpraySettings = {
    ...DEFAULT_SPRAY,
    moderate: { ...DEFAULT_SPRAY.moderate },
    storm: { ...DEFAULT_SPRAY.storm },
    surf: { ...DEFAULT_SPRAY.surf },
  };
  /** Hears where crests hit rock, a few frames after they do. */
  onImpact: SprayImpactListener | null = null;

  private particles: GPUBuffer;
  private params: GPUBuffer;
  private data = new Float32Array(PARAMS_FLOATS);
  private mask: GPUTexture;
  private maskData = new Float32Array(MASK_TEXELS * MASK_TEXELS);
  private maskX = NaN;
  private maskZ = NaN;
  private maskAge = Infinity;
  private time = 0;
  private frame = 0;

  private updatePipeline: GPUComputePipeline;
  private updateGroup: GPUBindGroup;
  private impactPipeline: GPUComputePipeline;
  private impactGroup: GPUBindGroup;
  private impacts: GPUBuffer;
  private impactReads: GPUBuffer[] = [];
  private impactBusy: boolean[] = [];
  // Impacts each kind may still hand on, saved up over time.
  private impactBudgets = IMPACT_KINDS.map(() => 0);
  private disposed = false;
  private drawPipeline: GPURenderPipeline | null = null;
  private drawGroup: GPUBindGroup | null = null;
  // What the draw group was built against; a resize or a new sky replaces them.
  private drawDepth: GPUTexture | null = null;
  private drawIrradiance: GPUTexture | null = null;
  private drawAtmosphere: GPUBuffer | null = null;

  private view = new Matrix4();
  private viewProj = new Matrix4();
  private invViewProj = new Matrix4();

  constructor(
    device: GPUDevice,
    private ocean: OceanFFT,
    private waves: GPUBuffer,
    shoreField: GPUTexture,
    shoreSampler: GPUSampler
  ) {
    this.particles = device.createBuffer({
      label: 'sea spray particles',
      size: SPRAY_PARTICLES * PARTICLE_BYTES,
      usage: GPUBufferUsage.STORAGE,
    });
    this.params = device.createBuffer({
      label: 'sea spray params',
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.mask = device.createTexture({
      label: 'sea spray depth mask',
      size: [MASK_TEXELS, MASK_TEXELS],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    this.impacts = device.createBuffer({
      label: 'sea spray impacts',
      size: IMPACTS_BYTES,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
    for (let i = 0; i < IMPACT_READS; i++) {
      this.impactReads.push(
        device.createBuffer({
          label: 'sea spray impacts read',
          size: IMPACTS_BYTES,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        })
      );
      this.impactBusy.push(false);
    }

    const updateModule = device.createShaderModule({
      label: 'sea spray update',
      code: updateShader,
    });
    this.updatePipeline = device.createComputePipeline({
      label: 'sea spray update',
      layout: 'auto',
      compute: { module: updateModule, entryPoint: 'update' },
    });
    this.impactPipeline = device.createComputePipeline({
      label: 'sea spray impacts',
      layout: 'auto',
      compute: { module: updateModule, entryPoint: 'findImpacts' },
    });
    this.updateGroup = device.createBindGroup({
      label: 'sea spray update',
      layout: this.updatePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: this.particles } },
        { binding: 2, resource: { buffer: this.waves } },
        {
          binding: 3,
          resource: this.ocean.displacement.createView({
            dimension: '2d-array',
          }),
        },
        { binding: 4, resource: this.ocean.sampler },
        { binding: 5, resource: this.mask.createView() },
        { binding: 6, resource: shoreField.createView() },
        { binding: 7, resource: shoreSampler },
      ],
    });
    this.impactGroup = device.createBindGroup({
      label: 'sea spray impacts',
      layout: this.impactPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 2, resource: { buffer: this.waves } },
        {
          binding: 3,
          resource: this.ocean.displacement.createView({
            dimension: '2d-array',
          }),
        },
        { binding: 4, resource: this.ocean.sampler },
        { binding: 5, resource: this.mask.createView() },
        { binding: 6, resource: shoreField.createView() },
        { binding: 7, resource: shoreSampler },
        { binding: 8, resource: { buffer: this.impacts } },
      ],
    });
  }

  /**
   * Advances the spray by `deltaSeconds` and spawns new puffs. `wind` is the
   * sky's wind (direction xz, windiness); `sun` the key light's radiance, rgb;
   * `sampleGround` reads the terrain height, null where it is not loaded.
   */
  update(
    device: GPUDevice,
    deltaSeconds: number,
    camera: Camera,
    wind: ArrayLike<number>,
    sun: ArrayLike<number>,
    seaLevel: number,
    sampleGround: (x: number, z: number) => number | null
  ): void {
    this.time += deltaSeconds;
    this.frame = (this.frame + 1) % 65536;
    const settings = this.settings;

    const world = camera.transform.matrixWorld.elements;
    const eyeX = world[12];
    const eyeY = world[13];
    const eyeZ = world[14];

    const texel = (settings.reach * 2) / MASK_TEXELS;
    const maskX = Math.round(eyeX / texel) * texel;
    const maskZ = Math.round(eyeZ / texel) * texel;
    this.maskAge += deltaSeconds;
    if (
      maskX !== this.maskX ||
      maskZ !== this.maskZ ||
      this.maskAge > MASK_REFRESH
    ) {
      this.buildMask(device, maskX, maskZ, texel, seaLevel, sampleGround);
    }

    const length = Math.hypot(wind[0], wind[1]) || 1;
    const shape = sprayShapeAt(settings, wind[2]);
    const d = this.data;
    d.set([eyeX, eyeY, eyeZ, this.time], 0);
    d.set([wind[0] / length, wind[1] / length, wind[2], seaLevel], 4);
    d.set([maskX, maskZ, texel, this.frame], 8);
    d.set([settings.spawnFoam, shape.size, shape.rise, shape.lifetime], 12);
    d.set(
      [settings.reach, settings.minWindiness, shape.opacity, settings.drift],
      16
    );
    d.set([sun[0], sun[1], sun[2], 1], 20);
    this.packCamera(camera);
    const { surf } = settings;
    d.set([surf.size, surf.rise, surf.lifetime, surf.opacity], 64);
    d.set(
      [
        Math.round(SPRAY_PARTICLES * settings.shoreShare),
        settings.surfMinWindiness,
        settings.impactMinHeight,
        settings.shoreFullHeight,
      ],
      68
    );
    d.set([MIST_GRID[0], MIST_GRID[1], 0, 0], 72);
    d.set([Math.min(settings.impactReach, settings.reach), 0, 0, 0], 76);
    device.queue.writeBuffer(this.params, 0, d);
    const rates = [settings.rocksPerSecond, settings.surfsPerSecond];
    const budgets = this.impactBudgets;
    for (let kind = 0; kind < budgets.length; kind++)
      budgets[kind] = Math.min(
        IMPACT_BURST,
        budgets[kind] + deltaSeconds * rates[kind]
      );
    const watching = this.onImpact !== null;
    if (watching) device.queue.writeBuffer(this.impacts, 0, ZERO_COUNT);

    const encoder = device.createCommandEncoder({ label: 'sea spray update' });
    const pass = encoder.beginComputePass({ label: 'sea spray update' });
    pass.setPipeline(this.updatePipeline);
    pass.setBindGroup(0, this.updateGroup);
    pass.dispatchWorkgroups(Math.ceil(SPRAY_PARTICLES / 64));
    if (watching) {
      pass.setPipeline(this.impactPipeline);
      pass.setBindGroup(0, this.impactGroup);
      pass.dispatchWorkgroups(IMPACT_TRIES / 64);
    }
    pass.end();
    const slot = watching ? this.impactBusy.indexOf(false) : -1;
    if (slot >= 0)
      encoder.copyBufferToBuffer(
        this.impacts,
        0,
        this.impactReads[slot],
        0,
        IMPACTS_BYTES
      );
    device.queue.submit([encoder.finish()]);
    if (slot < 0) return;
    this.impactBusy[slot] = true;
    void this.readImpacts(slot);
  }

  // Hands the impacts in read buffer `slot` to onImpact, as the budget allows.
  private async readImpacts(slot: number): Promise<void> {
    const buffer = this.impactReads[slot];
    try {
      await buffer.mapAsync(GPUMapMode.READ);
      const data = buffer.getMappedRange();
      const count = Math.min(MAX_IMPACTS, new Uint32Array(data, 0, 1)[0]);
      const list = new Float32Array(data, 16, count * IMPACT_FLOATS);
      const heard = this.disposed ? null : this.onImpact;
      for (let i = 0; i < count && heard; i++) {
        const o = i * IMPACT_FLOATS;
        const kind = Math.round(list[o + 6]);
        if (!IMPACT_KINDS[kind] || !spendImpact(this.impactBudgets, kind))
          continue;
        heard({
          kind: IMPACT_KINDS[kind],
          x: list[o],
          y: list[o + 1],
          z: list[o + 2],
          strength: list[o + 3],
          carryX: list[o + 4],
          carryZ: list[o + 5],
        });
      }
      buffer.unmap();
    } catch {
      // Destroyed or the device was lost: nothing to hand back.
    }
    this.impactBusy[slot] = false;
  }

  /** Draws the spray over the composited HDR scene in `target`. */
  draw(renderer: Renderer, encoder: GPUCommandEncoder, target: GPUTextureView) {
    const irradiance = renderer.iblIrradianceMap;
    const atmosphere = renderer.sky?.skyRenderer?.finalPass?.uniformBuffer;
    const atmosphereLuts = renderer.sky?.skyRenderer?.atmosphereLuts;
    if (!irradiance || !atmosphere || !atmosphereLuts?.transmittance) return;
    if (!this.drawPipeline)
      this.drawPipeline = this.createDrawPipeline(renderer);
    if (
      !this.drawGroup ||
      this.drawDepth !== renderer.depthTexture ||
      this.drawIrradiance !== irradiance ||
      this.drawAtmosphere !== atmosphere
    ) {
      this.drawDepth = renderer.depthTexture;
      this.drawIrradiance = irradiance;
      this.drawAtmosphere = atmosphere;
      this.drawGroup = this.createDrawGroup(renderer, irradiance, atmosphere);
    }

    const pass = encoder.beginRenderPass({
      label: 'sea spray',
      colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(this.drawPipeline);
    pass.setBindGroup(0, this.drawGroup);
    pass.draw(6, SPRAY_PARTICLES);
    pass.end();
  }

  dispose(): void {
    this.disposed = true;
    this.impacts.destroy();
    for (const read of this.impactReads) read.destroy();
    this.particles.destroy();
    this.params.destroy();
    this.mask.destroy();
  }

  private buildMask(
    device: GPUDevice,
    centreX: number,
    centreZ: number,
    texel: number,
    seaLevel: number,
    sampleGround: (x: number, z: number) => number | null
  ) {
    const half = MASK_TEXELS / 2;
    for (let j = 0; j < MASK_TEXELS; j++)
      for (let i = 0; i < MASK_TEXELS; i++) {
        const x = centreX + (i - half + 0.5) * texel;
        const z = centreZ + (j - half + 0.5) * texel;
        this.maskData[j * MASK_TEXELS + i] = seaDepthAt(
          seaLevel,
          sampleGround(x, z)
        );
      }
    device.queue.writeTexture(
      { texture: this.mask },
      this.maskData,
      { bytesPerRow: MASK_TEXELS * 4 },
      [MASK_TEXELS, MASK_TEXELS]
    );
    this.maskX = centreX;
    this.maskZ = centreZ;
    this.maskAge = 0;
  }

  // Camera-relative view-projection and its inverse, and the camera's axes.
  private packCamera(camera: Camera) {
    this.view.copy(camera.matrixWorldInverse);
    const v = this.view.elements;
    v[12] = 0;
    v[13] = 0;
    v[14] = 0;
    this.viewProj.multiplyMatrices(camera.projectionMatrix, this.view);
    this.invViewProj.copy(this.viewProj).invert();
    this.data.set(this.viewProj.elements, 24);
    this.data.set(this.invViewProj.elements, 40);
    const w = camera.transform.matrixWorld.elements;
    const right = Math.hypot(w[0], w[1], w[2]) || 1;
    const up = Math.hypot(w[4], w[5], w[6]) || 1;
    this.data.set([w[0] / right, w[1] / right, w[2] / right, 0], 56);
    this.data.set([w[4] / up, w[5] / up, w[6] / up, 0], 60);
  }

  private createDrawPipeline(renderer: Renderer): GPURenderPipeline {
    const { device } = renderer;
    const module = device.createShaderModule({
      label: 'sea spray',
      code: skyConstants + fogShader + drawShader,
    });
    return device.createRenderPipeline({
      label: 'sea spray',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: renderer.sceneColorFormat,
            // Premultiplied alpha.
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
  }

  private createDrawGroup(
    renderer: Renderer,
    irradiance: GPUTexture,
    atmosphere: GPUBuffer
  ): GPUBindGroup {
    return renderer.device.createBindGroup({
      label: 'sea spray',
      layout: this.drawPipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: this.particles } },
        { binding: 2, resource: { buffer: this.waves } },
        {
          binding: 3,
          resource: this.ocean.displacement.createView({
            dimension: '2d-array',
          }),
        },
        { binding: 4, resource: this.ocean.sampler },
        {
          binding: 5,
          resource: renderer.textureManager
            .get(MIST_TEXTURE)
            .gpuTexture.createView(),
        },
        { binding: 6, resource: renderer.samplerManager.get('linear-clamped') },
        {
          binding: 7,
          resource: renderer.depthTexture.createView({ aspect: 'depth-only' }),
        },
        {
          binding: 8,
          resource: irradiance.createView({ dimension: 'cube' }),
        },
        { binding: 9, resource: renderer.samplerManager.get('linear-clamped') },
        { binding: 10, resource: { buffer: atmosphere } },
        ...renderer.sky.skyRenderer.atmosphereLuts.entries(renderer, 11),
      ],
    });
  }
}
