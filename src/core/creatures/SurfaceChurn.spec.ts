import { Vector3 } from 'rewild-common';
import { CHURN_RANGE, ChurnBody, FoamSink, SurfaceChurn } from './SurfaceChurn';
import { TestWorld } from './testWorld';

const DT = 0.1;

class Sink implements FoamSink {
  total = 0;
  count = 0;
  splat(_x: number, _z: number, _radius: number, amount: number): void {
    this.total += amount;
    this.count++;
  }
}

function setup() {
  const world = new TestWorld();
  world.height = () => -20;
  world.depth = () => 20;
  world.player = new Vector3(0, 0, 0);
  return { world, churn: new SurfaceChurn(world, 5), sink: new Sink() };
}

/** Foam a body churns swimming along +Z at `speed` for a second. */
function swim(y: number, speed: number, pitch = 0, x = 0): number {
  const { churn, sink } = setup();
  const body: ChurnBody = { x, y, z: 0, heading: 0, pitch };
  for (let t = 0; t <= 1; t += DT) {
    churn.update(DT, body, sink);
    body.z += speed * DT;
  }
  return sink.total;
}

describe('SurfaceChurn', () => {
  it('churns where the body cuts the surface, not deep down', () => {
    expect(swim(0, 2)).toBeGreaterThan(0);
    expect(swim(-2, 2)).toBe(0);
  });

  it('churns more the faster it goes, and nothing bobbing in place', () => {
    expect(swim(0, 6)).toBeGreaterThan(swim(0, 2) * 4);
    expect(swim(0, 0.2)).toBe(0);
  });

  it('churns with its back out of the water', () => {
    expect(swim(-0.5, 2)).toBe(swim(0, 2));
  });

  it('churns from the parts of a climbing body at the surface', () => {
    expect(swim(-1.5, 2, Math.PI / 4)).toBeGreaterThan(0);
  });

  it('churns nothing far from the player or when moved far at once', () => {
    expect(swim(0, 2, 0, CHURN_RANGE + 1)).toBe(0);
    const { churn, sink } = setup();
    const body: ChurnBody = { x: 0, y: 0, z: 0, heading: 0, pitch: 0 };
    churn.update(DT, body, sink);
    body.z = 30;
    churn.update(DT, body, sink);
    expect(sink.count).toBe(0);
  });
});
