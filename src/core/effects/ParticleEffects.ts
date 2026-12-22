import { MIST_GRID, MIST_TEXTURE } from 'rewild-renderer';
import type { ParticleEffect, Renderer } from 'rewild-renderer';
import type { SprayImpact } from 'rewild-renderer/lib/renderers/water/SeaSpray';
import type { StreamSprayEffects } from 'rewild-renderer/lib/renderers/water/StreamSpray';

/** Metres a second² water falls at. */
const GRAVITY = -9.8;

/** Particle effects by name, as presets name them. */
export const PARTICLE_EFFECTS: Record<string, ParticleEffect> = {
  /** A dark red cloud spreading slowly in the water from a wound. */
  blood: {
    texture: 'water-spray',
    count: [5, 8],
    lifetime: [6, 10],
    size: [0.4, 2],
    spread: 0.3,
    speed: [0.2, 0.6],
    drag: 1,
    lift: -0.02,
    color: [0.35, 0.02, 0.02],
    opacity: 0.6,
    glow: 0.5,
    spin: 0.15,
    underSea: true,
  },
  /** The trail a creature leaves while it keeps bleeding: small clouds that
   *  thin out soon, laid often enough to join up behind a fast swimmer. */
  'blood-trail': {
    texture: 'water-spray',
    count: [2, 3],
    lifetime: [2, 3.5],
    size: [0.4, 1.4],
    spread: 0.15,
    speed: [0.05, 0.2],
    drag: 1,
    lift: -0.02,
    color: [0.35, 0.02, 0.02],
    opacity: 0.5,
    glow: 0.5,
    spin: 0.15,
    underSea: true,
  },
};

/**
 * The layers of white water thrown up where a body breaks the surface, at 1
 * for a whale's leap. Each fires at once with the others (SPLASH_LAYERS).
 * Sizes are 3 times a first guess. Speeds and times grow by √3 with them, so
 * water still falls under gravity in a natural arc at the bigger size.
 */
export const SPLASH_EFFECTS = {
  /** Torn sheets thrown up at the moment of impact, which break up fast. */
  sheets: {
    texture: 'splash-sheets',
    normals: 'splash-sheets-normal',
    grid: [2, 2],
    count: [4, 6],
    lifetime: [0.6, 1.05],
    size: [4.8, 7.2],
    spread: 1.5,
    speed: [7, 12],
    drag: 0.17,
    lift: GRAVITY,
    color: [0.9, 0.94, 0.96],
    opacity: 0.8,
    glow: 0.3,
    spin: 0,
    stretch: 0.14,
    cone: 0.5,
  },
  /** Drops and clusters of drops, thrown high and falling back. */
  droplets: {
    texture: 'splash-droplets',
    normals: 'splash-droplets-normal',
    grid: [4, 2],
    count: [45, 70],
    lifetime: [1, 1.9],
    size: [1.05, 0.75],
    spread: 2.4,
    speed: [5, 14],
    drag: 0.12,
    lift: GRAVITY,
    color: [0.9, 0.94, 0.96],
    opacity: 0.9,
    glow: 0.3,
    spin: 0,
    stretch: 0.09,
    cone: 0.6,
  },
  /** Frothy white water heaped at the base, falling back fast. */
  whiteWater: {
    texture: 'splash-white-water',
    normals: 'splash-white-water-normal',
    grid: [2, 2],
    count: [6, 9],
    lifetime: [1, 1.7],
    size: [2.4, 3.6],
    spread: 2.4,
    speed: [1.7, 5.2],
    drag: 0.9,
    lift: -6,
    color: [0.92, 0.95, 0.97],
    opacity: 0.7,
    glow: 0.3,
    spin: 0.3,
    cone: 1,
  },
  /** Fine haze left hanging low after the water has fallen. */
  mist: {
    texture: MIST_TEXTURE,
    grid: MIST_GRID,
    count: [4, 6],
    lifetime: [2.6, 4.3],
    size: [6, 12],
    spread: 3,
    speed: [0.9, 2.6],
    drag: 1.2,
    lift: 0.2,
    color: [0.9, 0.93, 0.95],
    opacity: 0.15,
    glow: 0.3,
    spin: 0.2,
    cone: 1.2,
  },
} satisfies Record<string, ParticleEffect>;

/** Every layer of a splash, in the order they fire. */
export const SPLASH_LAYERS: ParticleEffect[] = Object.values(SPLASH_EFFECTS);

/**
 * A whale's blow at size 1: a column of mist shot up from the blowhole, which
 * hangs, spreads and drifts downwind. Its puffs pour out over a moment, rise
 * to different heights under drag, and grow as they hang.
 */
export const BLOW_EFFECT: ParticleEffect = {
  texture: MIST_TEXTURE,
  grid: MIST_GRID,
  count: [50, 70],
  lifetime: [4.2, 7.8],
  size: [1, 10],
  spread: 0.3,
  speed: [3.5, 14],
  drag: 2,
  lift: 0,
  color: [0.9, 0.93, 0.95],
  opacity: 0.2,
  glow: 0.3,
  spin: 0.1,
  cone: 0.3,
  wind: 1,
  stagger: 0.35,
  // The mist is painted grey. A blow is as white as the sea's spray.
  shading: 0.25,
};

/** Metres of foam a splash at scale 1 leaves on the water, across its
 *  radius, and how much. About 1 covers the water. */
export const SPLASH_FOAM_RADIUS = 7.5;
export const SPLASH_FOAM = 1.5;

/** Splash size where a crest hits rock, at strength 0 and 1. Strength comes
 *  from the wave's height. */
export const ROCK_SPLASH = [0.5, 1.5] as const;

/**
 * White water thrown up where a shore wave breaks, at 1 for a big wave
 * breaking hard. It uses the splash's images, but stays low and is carried on
 * toward the shore with the crest. Sea spray draws the surf's mist.
 */
export const SURF_EFFECTS = {
  /** Froth heaped along the crest as it tumbles. */
  whiteWater: {
    ...SPLASH_EFFECTS.whiteWater,
    count: [4, 6],
    lifetime: [0.8, 1.4],
    size: [2.5, 4],
    spread: 2,
    speed: [1, 3],
    cone: 1.2,
  },
  /** A few drops thrown off the lip. */
  droplets: {
    ...SPLASH_EFFECTS.droplets,
    count: [10, 20],
    lifetime: [0.6, 1.2],
    size: [0.7, 0.5],
    spread: 2,
    speed: [2, 5],
    cone: 0.9,
  },
} satisfies Record<string, ParticleEffect>;

/** Every layer of surf. */
export const SURF_LAYERS: ParticleEffect[] = Object.values(SURF_EFFECTS);

/** Surf size where a shore wave breaks, at strength 0 and 1. Strength comes
 *  from the wave's height and how hard it breaks. */
export const SURF_SPLASH = [0.6, 1.2] as const;

/**
 * White water thrown up where a stream falls or runs steep (StreamSpray), at
 * 1 for a large flow falling far. Each layer fires on its own, many times a
 * second, so each burst is small.
 */
export const STREAM_EFFECTS = {
  /** Drops thrown up where a curtain lands. */
  footDroplets: {
    ...SPLASH_EFFECTS.droplets,
    count: [4, 7],
    lifetime: [0.6, 1.1],
    size: [0.6, 0.4],
    spread: 1.2,
    speed: [2.5, 5],
    cone: 0.8,
  },
  /** Froth heaped where a curtain lands. */
  footWhiteWater: {
    ...SPLASH_EFFECTS.whiteWater,
    count: [1, 2],
    lifetime: [0.7, 1.2],
    size: [1.2, 2.2],
    spread: 1,
    speed: [0.8, 2],
  },
  /** Haze rolling off where a curtain lands, carried downwind. */
  footMist: {
    ...SPLASH_EFFECTS.mist,
    count: [1, 2],
    lifetime: [3, 5],
    size: [2.5, 8],
    spread: 1.5,
    speed: [0.6, 1.8],
    lift: 0.3,
    opacity: 0.12,
    wind: 0.6,
  },
  /** Drops spat off a curtain's lip. */
  lipDroplets: {
    ...SPLASH_EFFECTS.droplets,
    count: [1, 3],
    lifetime: [0.5, 0.9],
    size: [0.35, 0.25],
    spread: 0.6,
    speed: [1, 2.5],
    cone: 1.1,
  },
  /** Froth tumbling over a curtain's lip, so the stream breaks into the
   *  sheet instead of meeting it at a line. */
  lipWhiteWater: {
    ...SPLASH_EFFECTS.whiteWater,
    count: [1, 2],
    lifetime: [0.5, 0.9],
    size: [0.8, 1.5],
    spread: 0.4,
    speed: [0.3, 1],
  },
  /** Fine mist off a curtain's lip. */
  lipMist: {
    ...SPLASH_EFFECTS.mist,
    count: [1, 1],
    lifetime: [1.5, 2.5],
    size: [1, 3],
    spread: 0.6,
    speed: [0.3, 0.8],
    lift: 0.2,
    opacity: 0.08,
    wind: 0.6,
  },
  /** A few drops kicked up from steep water. */
  rapids: {
    ...SPLASH_EFFECTS.droplets,
    count: [1, 3],
    lifetime: [0.4, 0.8],
    size: [0.3, 0.2],
    spread: 0.8,
    speed: [1, 2.2],
    cone: 0.6,
  },
} satisfies StreamSprayEffects;

/** Throws every layer of surf from (x, y, z) at `size`, carried at
 *  (carryX, carryZ) m/s. The shore waves draw their own foam. */
export function throwSurf(
  renderer: Renderer,
  x: number,
  y: number,
  z: number,
  size: number,
  carryX: number,
  carryZ: number
): void {
  for (const layer of SURF_LAYERS)
    renderer.particles.burst(layer, x, y, z, size, carryX, carryZ);
}

/** Throws every layer of a splash from (x, y, z) at `size`, and leaves its
 *  foam on the water. */
export function throwSplash(
  renderer: Renderer,
  x: number,
  y: number,
  z: number,
  size: number
): void {
  for (const layer of SPLASH_LAYERS)
    renderer.particles.burst(layer, x, y, z, size);
  renderer.terrainRenderer.surfaceFoam?.splat(
    x,
    z,
    SPLASH_FOAM_RADIUS * size,
    SPLASH_FOAM * size
  );
}

/** Throws a rock splash or surf where the sea spray saw a crest hit rock or a
 *  shore wave break, sized by its strength. */
export function splashSeaImpact(renderer: Renderer, impact: SprayImpact): void {
  const { kind, x, y, z, strength, carryX, carryZ } = impact;
  const [least, most] = kind === 'rock' ? ROCK_SPLASH : SURF_SPLASH;
  const size = least + (most - least) * strength;
  if (kind === 'rock') throwSplash(renderer, x, y, z, size);
  else throwSurf(renderer, x, y, z, size, carryX, carryZ);
}
