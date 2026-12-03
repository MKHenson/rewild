import { Matrix4, Vector3 } from 'rewild-common';
import { PerspectiveCamera } from '../../core/PerspectiveCamera';
import { Transform } from '../../core/Transform';
import { FrameMotion, halton } from './FrameMotion';

const device = {} as GPUDevice;

function placeCamera(camera: PerspectiveCamera, x: number, yaw: number) {
  const transform = camera.camera.transform;
  transform.position.set(x, 2, 10);
  transform.rotation.set(0, yaw, 0, transform.rotation.order);
  transform.updateMatrixWorld();
}

/** NDC of a world point seen through a view-projection. */
function project(point: Vector3, viewProjection: Matrix4): Vector3 {
  return point.clone().applyMatrix4(viewProjection) as Vector3;
}

describe('halton', () => {
  it('gives the radical inverse of the index', () => {
    expect(halton(1, 2)).toBeCloseTo(0.5);
    expect(halton(2, 2)).toBeCloseTo(0.25);
    expect(halton(3, 2)).toBeCloseTo(0.75);
    expect(halton(1, 3)).toBeCloseTo(1 / 3);
    expect(halton(2, 3)).toBeCloseTo(2 / 3);
  });
});

describe('FrameMotion', () => {
  it('reprojects a current view position to the previous clip position', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    const motion = new FrameMotion();
    const world = new Vector3(3, 1, -20);

    placeCamera(camera, 0, 0);
    motion.update(device, camera.camera, 1920, 1080);
    const previousViewProjection = new Matrix4().multiplyMatrices(
      camera.camera.projectionMatrix,
      camera.camera.matrixWorldInverse
    );

    placeCamera(camera, 1.5, 0.2);
    motion.update(device, camera.camera, 1920, 1080);

    const view = world
      .clone()
      .applyMatrix4(camera.camera.matrixWorldInverse) as Vector3;
    const reprojected = project(view, motion.reprojection);
    const expected = project(world, previousViewProjection);

    expect(reprojected.x).toBeCloseTo(expected.x, 4);
    expect(reprojected.y).toBeCloseTo(expected.y, 4);
    expect(reprojected.z).toBeCloseTo(expected.z, 4);
  });

  it('reports no camera motion on the first frame and after a reset', () => {
    const camera = new PerspectiveCamera(60, 1, 0.1, 1000);
    const motion = new FrameMotion();
    const world = new Vector3(-2, 0, -15);
    const viewProjection = () =>
      new Matrix4().multiplyMatrices(
        camera.camera.projectionMatrix,
        camera.camera.matrixWorldInverse
      );

    for (const x of [0, 5]) {
      if (x > 0) motion.reset();
      placeCamera(camera, x, 0.3 * x);
      motion.update(device, camera.camera, 800, 600);
      const view = world
        .clone()
        .applyMatrix4(camera.camera.matrixWorldInverse) as Vector3;
      const reprojected = project(view, motion.reprojection);
      const current = project(world, viewProjection());
      expect(reprojected.x).toBeCloseTo(current.x, 4);
      expect(reprojected.y).toBeCloseTo(current.y, 4);
    }
  });

  it('measures the camera movement and flags a jump as a cut', () => {
    const camera = new PerspectiveCamera();
    const motion = new FrameMotion();

    placeCamera(camera, 0, 0);
    motion.update(device, camera.camera, 640, 360);
    expect(motion.cut).toBe(true);

    placeCamera(camera, 3, 0.1);
    motion.update(device, camera.camera, 640, 360);
    expect(motion.cut).toBe(false);
    expect(motion.cameraTranslation).toBeCloseTo(3, 4);
    expect(motion.cameraRotation).toBeCloseTo(0.1, 4);

    // A teleport: no camera motion and no history.
    placeCamera(camera, 500, 0.1);
    motion.update(device, camera.camera, 640, 360);
    expect(motion.cut).toBe(true);
    expect(motion.cameraTranslation).toBe(0);
    expect(Array.from(motion.previousViewProjection.elements)).toEqual(
      Array.from(motion.viewProjection.elements)
    );

    // A fast turn past the limit is a cut too.
    placeCamera(camera, 500, 1.0);
    motion.update(device, camera.camera, 640, 360);
    expect(motion.cut).toBe(true);
  });

  it('keeps jitter at zero until it is enabled, then within half a pixel', () => {
    const camera = new PerspectiveCamera();
    const motion = new FrameMotion();
    placeCamera(camera, 0, 0);

    motion.update(device, camera.camera, 640, 360);
    expect(Array.from(motion.jitter)).toEqual([0, 0]);

    motion.jitterEnabled = true;
    const seen = new Set<string>();
    for (let i = 0; i < 32; i++) {
      motion.update(device, camera.camera, 640, 360);
      const [px, py] = motion.jitterPixels;
      expect(Math.abs(px)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(py)).toBeLessThanOrEqual(0.5);
      expect(motion.jitter[0]).toBeCloseTo((px * 2) / 640, 6);
      expect(motion.jitter[1]).toBeCloseTo((-py * 2) / 360, 6);
      seen.add(`${px},${py}`);
    }
    // The sequence repeats every 16 frames with 16 distinct offsets.
    expect(seen.size).toBe(16);
  });
});

describe('Transform.previousWorld', () => {
  it('holds last frame\'s world matrix after a move, and the current one when still', () => {
    const transform = new Transform();
    transform.position.set(1, 0, 0);
    transform.updateMatrixWorld();
    // The first frame has no earlier pose.
    expect(transform.previousWorld()).toBe(transform.matrixWorld);

    Transform.frame++;
    transform.position.set(4, 0, 0);
    transform.updateMatrixWorld();
    transform.updateMatrixWorld();
    expect(transform.previousWorld().elements[12]).toBe(1);
    expect(transform.matrixWorld.elements[12]).toBe(4);

    Transform.frame++;
    expect(transform.previousWorld()).toBe(transform.matrixWorld);
  });
});
