import { Vector3 } from 'rewild-common';
import {
  SPLASH_DEPTH,
  SPLASH_RANGE,
  STARTLE_TIME,
  SurfaceSplash,
  splashRate,
} from './SurfaceSplash';
import { TestWorld } from './testWorld';

const DT = 0.05;

function setup(draw = 0) {
  const world = new TestWorld();
  world.height = () => -5;
  world.depth = () => 5;
  world.player = new Vector3(0, 0, 0);
  const splash = new SurfaceSplash(world, 0, 1, () => draw);
  return { world, splash };
}

describe('SurfaceSplash', () => {
  it('splashes near the surface and near the player', () => {
    const { splash } = setup();
    expect(splash.update(DT, 5, -0.1, 0, 1)).toBe(true);
    expect(splash.level).toBe(0);
  });

  it('does not splash deep down, far off, or on dry ground', () => {
    const deep = setup();
    expect(deep.splash.update(DT, 0, -SPLASH_DEPTH - 0.1, 0, 1)).toBe(false);

    const far = setup();
    expect(far.splash.update(DT, SPLASH_RANGE + 1, -0.1, 0, 1)).toBe(false);

    const dry = setup();
    dry.world.depth = () => 0;
    expect(dry.splash.update(DT, 0, -0.1, 0, 1)).toBe(false);

    const lost = setup();
    lost.world.player = null;
    expect(lost.splash.update(DT, 0, -0.1, 0, 1)).toBe(false);
  });

  it('reaches deeper for a longer fish', () => {
    const world = new TestWorld();
    world.height = () => -5;
    world.depth = () => 5;
    world.player = new Vector3();
    const splash = new SurfaceSplash(world, 2, 1, () => 0);
    expect(splash.update(DT, 0, -SPLASH_DEPTH - 0.4, 0, 1)).toBe(true);
  });

  it('waits its gap between splashes', () => {
    const { splash } = setup();
    expect(splash.update(DT, 0, -0.1, 0, 1)).toBe(true);
    let more = 0;
    for (let t = 0; t < 0.9; t += DT)
      if (splash.update(DT, 0, -0.1, 0, 1)) more++;
    expect(more).toBe(0);
    let after = false;
    for (let t = 0; t < 0.2; t += DT)
      after = splash.update(DT, 0, -0.1, 0, 1) || after;
    expect(after).toBe(true);
  });

  it('splashes by chance at its rate, and far more when startled', () => {
    // A draw of 0.3 passes once 1 − e^(−rate × dt) reaches it.
    const { splash } = setup(0.3);
    expect(splash.update(DT, 0, -0.1, 0, 0.1)).toBe(false);
    expect(splash.update(DT, 0, -0.1, 0, 0)).toBe(false);
    splash.startle();
    expect(splash.update(DT, 0, -0.1, 0, 0)).toBe(true);
  });

  it('calms after a startle', () => {
    const { splash } = setup(0.5);
    splash.startle();
    for (let t = 0; t < STARTLE_TIME + DT; t += DT)
      splash.update(DT, 0, -9, 0, 0);
    expect(splash.update(DT, 0, -0.1, 0, 0)).toBe(false);
  });
});

describe('splashRate', () => {
  it('grows with speed up to full', () => {
    expect(splashRate(1, 0)).toBe(0);
    expect(splashRate(1, 0.5)).toBe(0.5);
    expect(splashRate(1, 3)).toBe(1);
  });
});
