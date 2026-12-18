import { FinFlutter } from 'rewild-renderer';
import { SwimSettings, WaterHabitatSettings } from './CreaturePresets';
import { FlockSettings } from './Flocking';
import { HomeCycle } from './HerdHome';
import { Appetite } from './Prey';

/** How a hunted school balls up. */
export interface BaitBall {
  /** Seconds of evading that ball the school up. Calm time wears it down at
   *  half the rate. */
  pressure: number;
  /** Seconds with no threat before a ball spreads out again. */
  hold: number;
  /** Scales spacing while balled. */
  spacing: number;
  /** The regroup weight while balled. */
  regroup: number;
  /** The pull toward where the ball formed, in place of `home`. */
  home: number;
  /** Scales the push away from a threat while balled. A frightened member
   *  lets go of the ball as it dodges, so the ball opens round the threat
   *  rather than being carried off. */
  threat: number;
  /** Part of the swim band, from its middle to its top, the ball rises to. */
  rise: number;
}

/** How the player's speed scales the distance a school fears the player from. */
export interface SchoolStartle {
  /** Part of `threatRadius` the player is feared within while still. */
  still: number;
  /** m/s the player moves at, a thrust counting as speed, from which it is
   *  feared from the whole `threatRadius`. */
  speed: number;
}

/** How each member of a school steers. Weights scale each pull against the others. */
export interface SchoolSteering extends FlockSettings {
  /** m/s a frightened member swims at. */
  fleeSpeed: number;
  /** m/s² a member changes velocity at, at most. */
  acceleration: number;
  /** Radians a member tilts its nose up or down, at most. */
  pitch: number;
  /** Push back inside the habitat. */
  habitat: number;
  /** Push away from a threat. */
  threat: number;
  /** Metres from a threat of fright 1 at which members turn away. */
  threatRadius: number;
  /** Seconds of travel ahead checked for leaving the habitat. */
  lookAhead: number;
  /** Pull toward the middle of the school, growing with distance, on the
   *  same scale as `home`. Draws parts that split off back together. Left
   *  out, 0. */
  regroup?: number;
  /** As the school starts to evade, its home moves on clear of the threat and
   *  the whole school follows. Off, members dodge alone and the home pulls
   *  them back together. Left out, true. */
  spookGroup?: boolean;
  /** m/s a calm member swims at while the home rests. Left out, cruiseSpeed. */
  restSpeed?: number;
  /** Part each member's speed differs from the school's by, at most. Left
   *  out, 0. */
  pace?: number;
  /** Pull of each member's own slowly turning heading, so members do not
   *  all move alike. Left out, 0. */
  wander?: number;
  /** Part of its most frightened neighbour's fear a member catches, so a
   *  fright runs across the school. Left out, 0. */
  fearWave?: number;
  /** Left out, the school never balls up. */
  ball?: BaitBall;
  /** Left out, it fears the player from the whole `threatRadius`, still or
   *  not. Predators it always fears from the whole of it. */
  startle?: SchoolStartle;
}

/** How a school hunts other schools: it chases one down as a whole, and each
 *  member chases and catches prey of its own. */
export interface SchoolHuntSettings {
  /** Kinds it hunts: it notices a school of that kind within `radius` × its
   *  appetite. */
  prey: Appetite;
  /** Metres from its home it notices prey of appetite 1 within. */
  radius: number;
  /** Seconds it goes without hunting after a hunt, picked in this range. */
  rest: [number, number];
  /** Seconds a hunt lasts, at most. */
  length: number;
  /** Prey the school catches in a hunt before it is fed. */
  meal: number;
  /** m/s calm members swim at while hunting. */
  speed: number;
  /** Pull of each member straight at its prey, on the scale of the steering
   *  weights. */
  pull: number;
  /** Metres from a member within which it picks a prey to chase. Past it, it
   *  swims for the prey nearest the school's middle. */
  sight: number;
  /** Metres from a member to its prey at which it catches it. */
  reach: number;
  /** Catches a second the whole school makes, at most. */
  rate: number;
  /** Scales the distance its prey fears it from while it hunts. */
  fright: number;
}

/** A school fish's settings: drawn by the shader swim, with no skeleton. */
export interface SchoolFishPreset {
  /** Geometry id of a static model facing +Z. */
  model: string;
  /** Uniform scale on the model. Swim strides are in metres at this scale. */
  scale: number;
  swim: SwimSettings;
  /** Needs a COLOR_0.r fin mask on the model. Left out, fins stay with the body. */
  fin?: FinFlutter;
  steering: SchoolSteering;
  habitat: WaterHabitatSettings;
  /** m/s the home drifts. */
  drift: number;
  /** Rests and travels by turns. Left out, it drifts without rest. */
  cycle?: HomeCycle;
  /** Left out, it never hunts. */
  hunt?: SchoolHuntSettings;
}

// Fish let a still player close, and scatter from one that swims at them.
const PLAYER_STARTLE: SchoolStartle = { still: 0.25, speed: 1.5 };

const SARDINE: SchoolFishPreset = {
  model: 'sardine',
  scale: 1,
  swim: {
    stiff: 0.1,
    wavelength: 1,
    head: 0.08,
    amplitude: 0.6,
    stride: 0.13,
    hoverBeat: 1.5,
    maxBeat: 9,
    turnCurve: 0.8,
    escape: 1.2,
  },
  fin: { amplitude: 0.35, rate: 2 },
  steering: {
    cruiseSpeed: 0.8,
    fleeSpeed: 2,
    acceleration: 3,
    pitch: 0.35,
    neighbourRadius: 2,
    spacing: 0.5,
    separation: 2.5,
    alignment: 2.5,
    cohesion: 0.5,
    home: 0.5,
    habitat: 3,
    threat: 5,
    homeRadius: 16,
    threatRadius: 4,
    lookAhead: 1.5,
    spookGroup: false,
    regroup: 1,
    restSpeed: 0.4,
    pace: 0.15,
    wander: 0.3,
    fearWave: 0.8,
    startle: PLAYER_STARTLE,
    ball: {
      pressure: 3,
      hold: 6,
      spacing: 0.6,
      regroup: 6,
      home: 6,
      threat: 1,
      rise: 0.8,
    },
  },
  habitat: {
    type: 'water',
    bedMargin: 0.5,
    surfaceMargin: 0.5,
    swim: { from: 'surface', band: [0.5, 10] },
    depth: { from: 1, to: 1.5 },
    waterTypes: ['ocean'],
  },
  drift: 0.7,
  cycle: { settle: [10, 30], travel: [30, 60] },
};

// The sardine model three times over, in wider schools that range deeper and
// drift further.
const MACKEREL: SchoolFishPreset = {
  model: 'mackerel',
  scale: 3,
  swim: {
    stiff: 0.1,
    head: 0.08,
    amplitude: 0.75,
    wavelength: 0.85,
    stride: 0.39,
    hoverBeat: 1,
    maxBeat: 8,
    turnCurve: 1,
    escape: 1,
  },
  fin: { amplitude: 0.3, rate: 1.5 },
  steering: {
    cruiseSpeed: 1,
    fleeSpeed: 2,
    acceleration: 4,
    pitch: 0.3,
    neighbourRadius: 6,
    spacing: 1.2,
    separation: 2.5,
    alignment: 2.5,
    cohesion: 0.8,
    home: 0.5,
    habitat: 3,
    threat: 5,
    homeRadius: 18,
    threatRadius: 4,
    lookAhead: 1.5,
    spookGroup: false,
    regroup: 1,
    restSpeed: 0.5,
    pace: 0.15,
    wander: 0.3,
    fearWave: 0.8,
    startle: PLAYER_STARTLE,
    ball: {
      pressure: 4,
      hold: 5,
      spacing: 0.7,
      regroup: 5,
      home: 5,
      threat: 1,
      rise: 0.6,
    },
  },
  habitat: {
    type: 'water',
    bedMargin: 1.5,
    surfaceMargin: 0.5,
    swim: { from: 'surface', band: [0.5, 20] },
    depth: { from: 3, to: 5 },
    waterTypes: ['ocean'],
  },
  drift: 0.9,
  cycle: { settle: [10, 30], travel: [30, 60] },
  hunt: {
    prey: { 'sardine-school': 1, 'sardine-shoal': 1 },
    radius: 60,
    rest: [20, 60],
    length: 40,
    meal: 20,
    speed: 2.4,
    pull: 3,
    sight: 5,
    reach: 0.5,
    rate: 2,
    fright: 1.5,
  },
};

export const SCHOOL_FISH_PRESETS: Record<string, SchoolFishPreset> = {
  sardine: SARDINE,
  mackerel: MACKEREL,
  // Small shoals of sardines over shallow sand, in water too shallow for the
  // big schools. They scatter from a threat rather than ball up.
  'sardine-shallows': {
    ...SARDINE,
    steering: { ...SARDINE.steering, ball: undefined },
    habitat: {
      type: 'water',
      bedMargin: 0.08,
      surfaceMargin: 0.1,
      depth: { from: 0.25, to: 0.4 },
      waterTypes: ['ocean'],
    },
    drift: 0.6,
  },
  minnow: {
    model: 'sardine',
    scale: 1,
    swim: {
      stiff: 0.1,
      wavelength: 1,
      head: 0.08,
      amplitude: 0.6,
      stride: 0.13,
      hoverBeat: 1.5,
      maxBeat: 9,
      turnCurve: 0.8,
      escape: 1.2,
    },
    fin: { amplitude: 0.35, rate: 2 },
    steering: {
      cruiseSpeed: 0.9,
      fleeSpeed: 2.6,
      acceleration: 3,
      pitch: 0.35,
      neighbourRadius: 1.6,
      spacing: 0.5,
      separation: 2.5,
      alignment: 1.6,
      cohesion: 0.5,
      home: 0.6,
      habitat: 3,
      threat: 5,
      homeRadius: 10,
      threatRadius: 4,
      lookAhead: 1.5,
      spookGroup: false,
      regroup: 1,
      restSpeed: 0.4,
      pace: 0.15,
      wander: 0.3,
      fearWave: 0.8,
      startle: PLAYER_STARTLE,
    },
    habitat: {
      type: 'water',
      bedMargin: 0.05,
      surfaceMargin: 0.05,
      depth: { from: 0.15, to: 0.25 },
      waterTypes: ['lake'],
      spawnRadius: 35,
      despawnRadius: 40,
    },
    drift: 0.25,
    cycle: { settle: [10, 30], travel: [15, 40] },
  },
};

export function getSchoolFishPreset(name: string): SchoolFishPreset {
  const preset = SCHOOL_FISH_PRESETS[name];
  if (!preset) throw new Error(`Unknown school fish preset '${name}'.`);
  return preset;
}
