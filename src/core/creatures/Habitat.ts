import { Vector3 } from 'rewild-common';
import {
  Selector,
  SelectorBand,
  WaterQuerySample,
  WaterType,
  createWaterQuerySample,
} from 'rewild-renderer';
import {
  AirHabitatSettings,
  BedHabitatSettings,
  HabitatSettings,
  LandHabitatSettings,
  WaterHabitatSettings,
} from './CreaturePresets';
import { Appetite, PreyRange, PreySample, Taste } from './Prey';
import { Threat, ThreatSample } from './Threats';

/** What creatures read the world through. */
export interface CreatureWorld {
  /** Ground height at world (x, z); null where it is not loaded. */
  sampleHeight(x: number, z: number): number | null;
  /** The water at world (x, z) into `out`. With a `probe` from
   *  `acquireProbe`, `out.surface` takes the waves there too, a few frames
   *  late. */
  sampleWater(
    x: number,
    z: number,
    out: WaterQuerySample,
    probe?: number
  ): boolean;
  /** Metres the waves' troughs fall below the rest level over `water`.
   *  Left out, the water is calm. */
  troughDepth?(water: WaterQuerySample): number;
  /** Takes a probe that reads the waves; -1 when none is free. */
  acquireProbe?(): number;
  releaseProbe?(probe: number): void;
  /** A water type's index in the palette `typeWeights` follows, or -1. */
  waterTypeIndex(name: WaterType['name']): number;
  /** The player's position into `out`; false when there is no player. */
  playerPosition(out: Vector3): boolean;
  /** Whether it is morning, from dawn to noon. Left out, never. */
  isMorning?(): boolean;
  /** The player's position into `out` for creatures to react to; false when
   *  there is no player or it is hidden. */
  playerSeen(out: Vector3): boolean;
  /** The threat that frightens most at (x, y, z) within `reach` metres for
   *  its fright, into `out`, other than `ignore` and among those that
   *  frighten `kind`, leaving out the player with `predatorsOnly`. False when
   *  none is that near. */
  nearestThreat(
    x: number,
    y: number,
    z: number,
    reach: number,
    out: ThreatSample,
    ignore?: Threat | null,
    kind?: string | null,
    predatorsOnly?: boolean
  ): boolean;
  /** The prey a predator at (x, y, z) wants most, as `PreyField.nearest`. */
  nearestPrey(
    x: number,
    y: number,
    z: number,
    appetite: Appetite,
    reach: number,
    out: PreySample,
    range?: PreyRange | null,
    dive?: number,
    taste?: Taste | null
  ): boolean;
}

/** The heights a creature may be at over a point. */
export interface HeightRange {
  min: number;
  max: number;
}

/** Answers whether a creature may be at a point. */
export interface Habitat {
  /** Never falls. */
  readonly flies?: boolean;
  /** Moves in 3D, so modes measure the player in 3D. */
  readonly swims?: boolean;
  /** Leans its pitch and roll to the slope of the ground under it. */
  readonly tilts?: boolean;
  /** Seconds of travel ahead to check `heightRange` for rising ground. */
  readonly lookAhead?: number;
  canBe(x: number, z: number): boolean;
  /** Where it may move while outside its habitat, finding its way back. Left
   *  out, anywhere. */
  canPass?(x: number, z: number): boolean;
  /** Whether it would rather be at the point, as a crab in the water. Left
   *  out, it has no preference. */
  prefers?(x: number, z: number): boolean;
  /** Whether the point is the wrong medium, where the creature stays still. */
  stranded?(x: number, z: number): boolean;
  /** The heights over a point into `out`; false where there are none. Left
   *  out, the creature stands on the ground. `dive` is metres a swimmer may go
   *  under its band, as far as its bed margin, and `rise` over it, as far as
   *  RISE_GAP under the troughs. `bedGap` is metres off the bed it may come
   *  to, if under its bed margin. */
  heightRange?(
    x: number,
    z: number,
    out: HeightRange,
    dive?: number,
    rise?: number,
    bedGap?: number
  ): boolean;
  /** World height a body comes to rest at over (x, z) in the water, its bed
   *  margin above the bed. Null over dry ground. */
  floor?(x: number, z: number): number | null;
  /** World height of the water surface at (x, z), with the waves `probe`
   *  reads, or at rest with -1. Null over dry ground. */
  surface?(x: number, z: number, probe: number): number | null;
}

/** Spawn radius on land and in the air, where the player sees far. */
export const SPAWN_RADIUS = 120;
export const DESPAWN_RADIUS = 150;
/** Spawn radius under water, where the player sees tens of metres. */
export const WATER_SPAWN_RADIUS = 60;
export const WATER_DESPAWN_RADIUS = 80;

/** Metres between the height samples that measure slope. */
export const SLOPE_STEP = 0.5;
/** Metres of water a bed creature that walks on land treats as land. */
export const WADE_DEPTH = 0.1;
/** Metres of swim band the troughs leave, at least, where the water has it. */
const TROUGH_ROOM = 0.1;
/** Metres under the troughs a swimmer's `rise` takes it to, at most. */
export const RISE_GAP = 0.3;
/** Selector coverage above which a point passes. */
export const HABITAT_PASS = 0.5;

const RAD_TO_DEG = 180 / Math.PI;

/** Smoothstep across a band: `from` → 0, `to` → 1. Matches the terrain crate. */
function bandCoverage(band: SelectorBand, value: number): number {
  const t = (value - band.from) / (band.to - band.from);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/** A selector's coverage of `value`: the product of its bands. 1 with none. */
export function selectorCoverage(
  selector: Selector | undefined,
  value: number
): number {
  if (!selector) return 1;
  if (!Array.isArray(selector)) return bandCoverage(selector, value);
  let coverage = 1;
  for (let i = 0; i < selector.length; i++)
    coverage *= bandCoverage(selector[i], value);
  return coverage;
}

/** The coverage of depth and shore selectors over `water`. Dry ground is 0 m
 *  deep and 0 m from shore. */
export function waterCoverage(
  depth: Selector | undefined,
  shore: Selector | undefined,
  water: WaterQuerySample
): number {
  return (
    selectorCoverage(depth, water.wet ? water.depth : 0) *
    selectorCoverage(shore, water.wet ? water.shore : 0)
  );
}

/** Degrees from horizontal of the ground at (x, z), `height` high. */
function slopeDegrees(
  world: CreatureWorld,
  x: number,
  z: number,
  height: number
): number {
  const east = world.sampleHeight(x + SLOPE_STEP, z) ?? height;
  const west = world.sampleHeight(x - SLOPE_STEP, z) ?? height;
  const north = world.sampleHeight(x, z + SLOPE_STEP) ?? height;
  const south = world.sampleHeight(x, z - SLOPE_STEP) ?? height;
  const gradient = Math.hypot(east - west, north - south) / (2 * SLOPE_STEP);
  return Math.atan(gradient) * RAD_TO_DEG;
}

/** Metres from the player inside which a group spawns and past which it
 *  despawns, and a new group keeps from others of its kind. */
export interface SpawnRange {
  spawn: number;
  despawn: number;
  spacing: number;
}

/** The spawn range a habitat sets, or its type's default. */
export function spawnRange(settings: HabitatSettings): SpawnRange {
  const water = settings.type === 'water' || settings.type === 'bed';
  const spawn =
    settings.spawnRadius ?? (water ? WATER_SPAWN_RADIUS : SPAWN_RADIUS);
  const despawn =
    settings.despawnRadius ?? (water ? WATER_DESPAWN_RADIUS : DESPAWN_RADIUS);
  return {
    spawn,
    despawn: Math.max(despawn, spawn),
    spacing: settings.groupSpacing ?? 0,
  };
}

export class LandHabitat implements Habitat {
  private readonly water = createWaterQuerySample();

  constructor(
    private readonly settings: LandHabitatSettings,
    private readonly world: CreatureWorld
  ) {}

  canBe(x: number, z: number): boolean {
    const { settings, world } = this;
    const height = world.sampleHeight(x, z);
    if (height === null) return false;

    let coverage = selectorCoverage(settings.height, height);
    if (settings.slope)
      coverage *= selectorCoverage(
        settings.slope,
        slopeDegrees(world, x, z, height)
      );

    if (settings.waterDepth) {
      const wet = world.sampleWater(x, z, this.water) && this.water.wet;
      coverage *= selectorCoverage(
        settings.waterDepth,
        wet ? this.water.depth : 0
      );
    }

    return coverage > HABITAT_PASS;
  }

  stranded(x: number, z: number): boolean {
    const { settings, water } = this;
    if (!settings.waterDepth) return false;
    if (!this.world.sampleWater(x, z, water) || !water.wet) return false;
    return selectorCoverage(settings.waterDepth, water.depth) <= HABITAT_PASS;
  }
}

export class WaterHabitat implements Habitat {
  readonly swims = true;
  private readonly water = createWaterQuerySample();
  private readonly range: HeightRange = { min: 0, max: 0 };

  constructor(
    private readonly settings: WaterHabitatSettings,
    private readonly world: CreatureWorld
  ) {}

  canBe(x: number, z: number): boolean {
    return (
      this.heightRange(x, z, this.range) &&
      waterCoverage(this.settings.depth, this.settings.shore, this.water) >
        HABITAT_PASS &&
      typeAllowed(this.settings.waterTypes, this.world, this.water)
    );
  }

  canPass(x: number, z: number): boolean {
    return this.heightRange(x, z, this.range);
  }

  stranded(x: number, z: number): boolean {
    if (!this.world.sampleWater(x, z, this.water)) return false;
    return !this.heightRange(x, z, this.range);
  }

  surface(x: number, z: number, probe: number): number | null {
    const { water } = this;
    if (!this.world.sampleWater(x, z, water, probe) || !water.wet) return null;
    return water.surface;
  }

  /** The swim band over any water with room for it, whatever its depth, shore
   *  or type. */
  heightRange(
    x: number,
    z: number,
    out: HeightRange,
    dive = 0,
    rise = 0,
    bedGap = Infinity
  ): boolean {
    const { settings, water } = this;
    if (!this.world.sampleWater(x, z, water) || !water.wet) return false;
    // Measured from the troughs, so it stays under the waves in a rough sea,
    // as far as the water has room: rough water never strands it.
    out.min = water.ground + Math.min(settings.bedMargin, bedGap);
    const room = water.level - settings.surfaceMargin - out.min - TROUGH_ROOM;
    const trough = Math.min(
      this.world.troughDepth?.(water) ?? 0,
      Math.max(0, room)
    );
    const top = water.level - trough;
    out.max = top - settings.surfaceMargin;
    const { swim } = settings;
    if (swim) {
      const [near, far] = swim.band;
      if (swim.from === 'bed') {
        out.min = Math.max(out.min, water.ground + near);
        out.max = Math.min(out.max, water.ground + far);
      } else {
        out.min = Math.max(out.min, top - far - dive);
        out.max = Math.min(out.max, top - near);
      }
    }
    if (rise > 0)
      out.max = Math.max(out.max, Math.min(out.max + rise, top - RISE_GAP));
    return out.min < out.max;
  }

  floor(x: number, z: number): number | null {
    const { water } = this;
    if (!this.world.sampleWater(x, z, water) || !water.wet) return null;
    return water.ground + this.settings.bedMargin;
  }
}

/** Walks the bed under the water, leaning to its slope. Dry ground strands
 *  it, unless `land` lets it walk there too. */
export class BedHabitat implements Habitat {
  readonly swims = true;
  readonly tilts = true;
  private readonly water = createWaterQuerySample();

  constructor(
    private readonly settings: BedHabitatSettings,
    private readonly world: CreatureWorld
  ) {}

  canBe(x: number, z: number): boolean {
    if (this.prefers(x, z)) return true;
    const { land } = this.settings;
    if (!land || (this.water.wet && this.water.depth > WADE_DEPTH))
      return false;
    const height = this.world.sampleHeight(x, z);
    if (height === null) return false;
    return (
      !land.slope ||
      selectorCoverage(land.slope, slopeDegrees(this.world, x, z, height)) >
        HABITAT_PASS
    );
  }

  canPass(x: number, z: number): boolean {
    if (this.settings.land) return this.world.sampleHeight(x, z) !== null;
    return this.wet(x, z);
  }

  /** In water its depth, shore and type selectors pass. */
  prefers(x: number, z: number): boolean {
    const { settings, water } = this;
    return (
      this.wet(x, z) &&
      waterCoverage(settings.depth, settings.shore, water) > HABITAT_PASS &&
      typeAllowed(settings.waterTypes, this.world, water)
    );
  }

  stranded(x: number, z: number): boolean {
    return !this.settings.land && !this.wet(x, z);
  }

  /** Samples the water at (x, z) into `water`. */
  private wet(x: number, z: number): boolean {
    return this.world.sampleWater(x, z, this.water) && this.water.wet;
  }
}

/** Whether `water` is mostly of the named types. Any water passes with none. */
function typeAllowed(
  waterTypes: WaterType['name'][] | undefined,
  world: CreatureWorld,
  water: WaterQuerySample
): boolean {
  if (!waterTypes) return true;
  let weight = 0;
  for (let i = 0; i < waterTypes.length; i++) {
    const index = world.waterTypeIndex(waterTypes[i]);
    if (index >= 0) weight += water.typeWeights[index];
  }
  return weight > HABITAT_PASS;
}

export class AirHabitat implements Habitat {
  readonly flies = true;
  readonly lookAhead: number;
  private readonly water = createWaterQuerySample();

  constructor(
    private readonly settings: AirHabitatSettings,
    private readonly world: CreatureWorld
  ) {
    this.lookAhead = settings.lookAhead;
  }

  canBe(x: number, z: number): boolean {
    return this.world.sampleHeight(x, z) !== null;
  }

  heightRange(x: number, z: number, out: HeightRange): boolean {
    const { settings, water, world } = this;
    const ground = world.sampleHeight(x, z);
    if (ground === null) return false;
    const wet = world.sampleWater(x, z, water) && water.wet;
    const base = wet ? Math.max(ground, water.level) : ground;
    out.min = base + settings.band[0];
    out.max = base + settings.band[1];
    return true;
  }
}

/** The habitat a creature's settings describe. Sinew accepts one entry. */
export function createHabitat(
  settings: HabitatSettings[],
  world: CreatureWorld
): Habitat {
  if (settings.length !== 1)
    throw new Error('A creature needs exactly one habitat.');
  const habitat = settings[0];
  switch (habitat.type) {
    case 'land':
      return new LandHabitat(habitat, world);
    case 'water':
      return new WaterHabitat(habitat, world);
    case 'bed':
      return new BedHabitat(habitat, world);
    case 'air':
      return new AirHabitat(habitat, world);
    default:
      throw new Error(
        `Unknown habitat '${(habitat as HabitatSettings).type}'.`
      );
  }
}
