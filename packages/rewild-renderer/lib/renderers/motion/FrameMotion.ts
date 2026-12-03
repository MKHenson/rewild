import { Matrix4 } from 'rewild-common';
import { Camera } from '../../core/Camera';

/** Mirrored by FrameMotion in shader-lib/motion.wgsl. */
const UNIFORM_BYTES = 80;

/** Jitter sequence length. 16 samples cover a 2x upscale in each axis. */
const JITTER_SAMPLES = 16;

/**
 * Camera jumps past these count as a cut: a teleport or a scene change, not
 * motion. Metres, and radians of rotation in one frame.
 */
export const CUT_TRANSLATION = 100;
export const CUT_ROTATION = Math.PI / 8;

/** Element `index` of the Halton sequence in `base`, in [0, 1). */
export function halton(index: number, base: number): number {
  let result = 0;
  let fraction = 1 / base;
  let i = index;
  while (i > 0) {
    result += (i % base) * fraction;
    i = Math.floor(i / base);
    fraction /= base;
  }
  return result;
}

/**
 * The per-frame data that scene shaders need for motion vectors and temporal
 * jitter (shader-lib/motion.wgsl).
 *
 * `reprojection` takes a point in the current view space to the previous
 * frame's clip space. A shader gives it the object's previous position, put
 * in the current view space, and gets the previous clip position. A static
 * object uses its current view position, so only the camera moves it.
 *
 * The camera's projection matrix is never jittered. Shaders add `jitter` to
 * the rasterised clip position only, so cloud reprojection, shadows, SSAO and
 * world UI keep the stable matrix.
 *
 * It is the one place that knows the previous frame. Temporal passes (the
 * clouds, a temporal resolve) read `previousViewProjection`, the camera's
 * movement and `cut` from here. After a cut, temporal history is not valid
 * and the frame reports no camera motion.
 */
export class FrameMotion {
  /** Offsets the rasterised scene by a sub-pixel amount each frame. Needs a temporal resolve to look stable. */
  jitterEnabled = false;
  /** This frame's jitter in NDC units. Zero when jitter is off. */
  readonly jitter = new Float32Array(2);
  /** This frame's jitter in scene pixels, in [-0.5, 0.5]. Zero when jitter is off. */
  readonly jitterPixels = new Float32Array(2);
  readonly reprojection = new Matrix4();
  /** This frame's view-projection, unjittered. */
  readonly viewProjection = new Matrix4();
  /** The previous frame's view-projection, unjittered. Equals viewProjection after a cut. */
  readonly previousViewProjection = new Matrix4();
  /** Metres the camera moved since the previous frame. Zero after a cut. */
  cameraTranslation = 0;
  /** Radians the camera turned since the previous frame. Zero after a cut. */
  cameraRotation = 0;
  /**
   * True on a frame with no usable previous frame: the first frame, after
   * reset(), or after a camera jump past CUT_TRANSLATION or CUT_ROTATION.
   */
  cut = true;

  buffer: GPUBuffer | null = null;

  /** The camera's world matrix last frame. */
  private readonly previousCamera = new Matrix4();
  private hasHistory = false;
  private frameIndex = 0;
  private readonly data = new Float32Array(UNIFORM_BYTES / 4);

  init(device: GPUDevice): void {
    if (this.buffer) return;
    this.buffer = device.createBuffer({
      label: 'frame motion',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  /**
   * Drops the previous frame, so the next frame reports no camera motion.
   * Call after a teleport or a cut.
   */
  reset(): void {
    this.hasHistory = false;
  }

  /**
   * Builds this frame's reprojection and jitter from the camera, then uploads
   * them. Call once per frame after the camera's matrices are updated.
   * `forceJitter` jitters whatever `jitterEnabled` holds. The temporal
   * upscale sets it.
   */
  update(
    device: GPUDevice,
    camera: Camera,
    sceneWidth: number,
    sceneHeight: number,
    forceJitter = false
  ): void {
    const world = camera.transform.matrixWorld;
    // The previous frame's view-projection is the one built last call.
    this.previousViewProjection.copy(this.viewProjection);
    this.viewProjection.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse
    );

    this.cut = !this.hasHistory;
    if (this.hasHistory) {
      this.cameraTranslation = cameraTranslation(this.previousCamera, world);
      this.cameraRotation = cameraRotation(this.previousCamera, world);
      this.cut =
        this.cameraTranslation > CUT_TRANSLATION ||
        this.cameraRotation > CUT_ROTATION;
    }
    if (this.cut) {
      this.previousViewProjection.copy(this.viewProjection);
      this.cameraTranslation = 0;
      this.cameraRotation = 0;
    }
    this.hasHistory = true;
    this.previousCamera.copy(world);

    // Current view space -> world -> previous clip space.
    this.reprojection.multiplyMatrices(this.previousViewProjection, world);

    if (this.jitterEnabled || forceJitter) {
      // Index from 1: element 0 of a Halton sequence is 0 in both bases.
      const sample = (this.frameIndex % JITTER_SAMPLES) + 1;
      this.jitterPixels[0] = halton(sample, 2) - 0.5;
      this.jitterPixels[1] = halton(sample, 3) - 0.5;
      this.frameIndex++;
      // One pixel is 2 / size in NDC. NDC y points up, pixel y points down.
      this.jitter[0] = (this.jitterPixels[0] * 2) / sceneWidth;
      this.jitter[1] = (-this.jitterPixels[1] * 2) / sceneHeight;
    } else {
      this.jitterPixels.fill(0);
      this.jitter.fill(0);
    }

    if (!this.buffer) return;
    const data = this.data;
    data.set(this.reprojection.elements, 0);
    data[16] = this.jitter[0];
    data[17] = this.jitter[1];
    device.queue.writeBuffer(this.buffer, 0, data);
  }

  dispose(): void {
    this.buffer?.destroy();
    this.buffer = null;
    this.hasHistory = false;
  }
}

/** Distance between the translations of two world matrices. */
function cameraTranslation(a: Matrix4, b: Matrix4): number {
  const ea = a.elements;
  const eb = b.elements;
  return Math.hypot(eb[12] - ea[12], eb[13] - ea[13], eb[14] - ea[14]);
}

/**
 * Angle of the rotation between two world matrices, in radians. The camera
 * has no scale, so each matrix's upper 3x3 is a rotation, and the angle comes
 * from the trace of one rotation times the inverse (the transpose) of the
 * other.
 */
function cameraRotation(a: Matrix4, b: Matrix4): number {
  const ea = a.elements;
  const eb = b.elements;
  let trace = 0;
  for (let column = 0; column < 3; column++)
    for (let row = 0; row < 3; row++)
      trace += ea[column * 4 + row] * eb[column * 4 + row];
  return Math.acos(Math.min(Math.max((trace - 1) / 2, -1), 1));
}
