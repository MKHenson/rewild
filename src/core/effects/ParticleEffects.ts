import type { ParticleEffect } from 'rewild-renderer';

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
  /** White water thrown up where a body breaks the surface, at 1 for a
   *  whale's leap. */
  splash: {
    texture: 'water-spray',
    count: [14, 20],
    lifetime: [1.2, 2],
    size: [2.5, 7],
    spread: 1.5,
    speed: [3, 7],
    drag: 0.8,
    lift: -7,
    color: [0.9, 0.93, 0.95],
    opacity: 0.35,
    glow: 0.3,
    spin: 0.4,
  },
};
