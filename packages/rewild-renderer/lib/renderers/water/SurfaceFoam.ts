import shader from '../../shaders/surface-foam.wgsl';

/** Texels across the map; TEXELS in surface-foam.wgsl. */
export const SURFACE_FOAM_TEXELS = 256;
/** Metres a texel spans; TEXEL in surface-foam.wgsl. */
export const SURFACE_FOAM_TEXEL = 0.5;
/** Metres the map spans. Divides the water origin's snap, so water.wgsl
 *  wraps it from the origin. */
export const SURFACE_FOAM_SPAN = SURFACE_FOAM_TEXELS * SURFACE_FOAM_TEXEL;
/** Splats an update takes; more are dropped. MAX_SPLATS in
 *  surface-foam.wgsl. */
export const MAX_FOAM_SPLATS = 64;
/** Seconds foam takes to fade to 1/e. */
export const SURFACE_FOAM_FADE = 5;
/** Seconds after the last splat past which the map is all but clear, so
 *  updates stop. */
const IDLE_AFTER = SURFACE_FOAM_FADE * 8;
const WORKGROUP = 8;
const FORMAT: GPUTextureFormat = 'rgba16float';
// FoamParams in surface-foam.wgsl, in 4-byte words.
const PARAMS_WORDS = 8;

/** The lowest cell of a window centred on world `x`. */
function lowestCell(x: number): number {
  return Math.floor(x / SURFACE_FOAM_TEXEL) - SURFACE_FOAM_TEXELS / 2;
}

/** `cell` wrapped into the map. */
function wrap(cell: number): number {
  return (
    ((cell % SURFACE_FOAM_TEXELS) + SURFACE_FOAM_TEXELS) % SURFACE_FOAM_TEXELS
  );
}

/**
 * Foam churned up where things break the water, over a window that follows
 * the camera. `splat` adds foam; it fades over SURFACE_FOAM_FADE seconds.
 * The water reads `texture`, wrapped every SURFACE_FOAM_SPAN metres, and
 * lays it over the crest foam.
 */
export class SurfaceFoam {
  /** World xz of the window's centre. */
  centreX = 0;
  centreZ = 0;
  readonly texture: GPUTexture;
  private readonly scratch: GPUTexture;
  private readonly pipeline: GPUComputePipeline;
  private readonly group: GPUBindGroup;
  private readonly params: GPUBuffer;
  private readonly splatBuffer: GPUBuffer;
  private readonly paramsData = new ArrayBuffer(PARAMS_WORDS * 4);
  private readonly paramsInt = new Int32Array(this.paramsData);
  private readonly paramsFloat = new Float32Array(this.paramsData);
  private readonly paramsUint = new Uint32Array(this.paramsData);
  /** World x, z, radius, amount per queued splat. */
  private readonly queued = new Float64Array(MAX_FOAM_SPLATS * 4);
  private readonly splats = new Float32Array(MAX_FOAM_SPLATS * 4);
  private count = 0;
  private cellX = 0;
  private cellZ = 0;
  private idle = IDLE_AFTER;

  constructor(device: GPUDevice) {
    const size = [SURFACE_FOAM_TEXELS, SURFACE_FOAM_TEXELS];
    this.texture = device.createTexture({
      label: 'surface foam',
      size,
      format: FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.scratch = device.createTexture({
      label: 'surface foam next',
      size,
      format: FORMAT,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.params = device.createBuffer({
      label: 'surface foam params',
      size: PARAMS_WORDS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.splatBuffer = device.createBuffer({
      label: 'surface foam splats',
      size: this.splats.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.pipeline = device.createComputePipeline({
      label: 'surface foam',
      layout: 'auto',
      compute: {
        module: device.createShaderModule({
          label: 'surface foam',
          code: shader,
        }),
        entryPoint: 'main',
      },
    });
    this.group = device.createBindGroup({
      label: 'surface foam',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: this.splatBuffer } },
        { binding: 2, resource: this.texture.createView() },
        { binding: 3, resource: this.scratch.createView() },
      ],
    });
  }

  /** Adds foam at world (x, z): `amount` at the centre, fading out at
   *  `radius` metres. About 1 covers the water. */
  splat(x: number, z: number, radius: number, amount: number): void {
    if (this.count >= MAX_FOAM_SPLATS || amount <= 0) return;
    const o = this.count * 4;
    this.queued[o] = x;
    this.queued[o + 1] = z;
    this.queued[o + 2] = Math.max(radius, SURFACE_FOAM_TEXEL);
    this.queued[o + 3] = amount;
    this.count++;
  }

  /** Fades the foam, moves the window to the camera at world (x, z) and adds
   *  the queued splats. Once a frame. */
  update(device: GPUDevice, dt: number, x: number, z: number): void {
    const cellX = lowestCell(x);
    const cellZ = lowestCell(z);
    const shiftX = cellX - this.cellX;
    const shiftZ = cellZ - this.cellZ;
    this.cellX = cellX;
    this.cellZ = cellZ;
    this.centreX = (cellX + SURFACE_FOAM_TEXELS / 2) * SURFACE_FOAM_TEXEL;
    this.centreZ = (cellZ + SURFACE_FOAM_TEXELS / 2) * SURFACE_FOAM_TEXEL;
    const count = this.count;
    this.count = 0;
    this.idle = count > 0 ? 0 : this.idle + dt;
    if (this.idle >= IDLE_AFTER) return;

    const minX = cellX * SURFACE_FOAM_TEXEL;
    const minZ = cellZ * SURFACE_FOAM_TEXEL;
    const { queued, splats } = this;
    for (let i = 0; i < count * 4; i += 4) {
      splats[i] = queued[i] - minX;
      splats[i + 1] = queued[i + 1] - minZ;
      splats[i + 2] = queued[i + 2];
      splats[i + 3] = queued[i + 3];
    }
    this.paramsInt[0] = wrap(cellX);
    this.paramsInt[1] = wrap(cellZ);
    this.paramsInt[2] = shiftX;
    this.paramsInt[3] = shiftZ;
    this.paramsFloat[4] = Math.exp(-Math.max(dt, 0) / SURFACE_FOAM_FADE);
    this.paramsUint[5] = count;
    device.queue.writeBuffer(this.params, 0, this.paramsData);
    if (count > 0)
      device.queue.writeBuffer(this.splatBuffer, 0, splats, 0, count * 4);

    const encoder = device.createCommandEncoder({ label: 'surface foam' });
    const pass = encoder.beginComputePass({ label: 'surface foam' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    const groups = SURFACE_FOAM_TEXELS / WORKGROUP;
    pass.dispatchWorkgroups(groups, groups);
    pass.end();
    encoder.copyTextureToTexture(
      { texture: this.scratch },
      { texture: this.texture },
      [SURFACE_FOAM_TEXELS, SURFACE_FOAM_TEXELS]
    );
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.texture.destroy();
    this.scratch.destroy();
    this.params.destroy();
    this.splatBuffer.destroy();
  }
}
