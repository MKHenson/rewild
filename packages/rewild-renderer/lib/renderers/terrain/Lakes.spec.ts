import { Vector2 } from 'rewild-common';
import {
  BiomeParams,
  BiomeScatter,
  ClimateConfig,
  DEFAULT_CLIMATE,
  DEFAULT_CONTINENT,
  DEFAULT_LAKES,
  PLAIN,
  getClimatePalette,
  validateClimateLayers,
} from './Biomes';
import {
  OCEAN_BODY_ID,
  SeededPin,
  findSeededPins,
  inspectLakeCells,
  lakeSpaceToWorld,
  worldToLakeSpace,
} from './Lakes';
import { TERRAIN_METERS_PER_SAMPLE } from './MeshGenerator';
import { generateBiomeBlendedHeightMap } from './Noise';
import { SCATTER_INSTANCE_STRIDE, scatterChunk } from './Scatter';
import { generateSplatMap } from './Splat';
import { WATER_MAP_STEP, buildWaterMap } from './WaterMap';
import { PIN_FLOW_MAX, PIN_FLOW_MIN } from './WaterPins';
import { PouredLake, pourCovers, pourWater } from './WaterPours';
import { LAKE_WATER, getWaterTypeIndex } from './Water';
import { fromFloat16 } from '../../utils/float16';

// The seeded pin rules are tested in Rust (crates/terrain/src/tests.rs).
// These pin the shipped presets through the WASM boundary.

const SEED = 9001;
const SIZE = 129;

const INLAND: ClimateConfig = {
  ...DEFAULT_CLIMATE,
  continent: { ...DEFAULT_CONTINENT, coast: -1 },
  lakes: { ...DEFAULT_LAKES, chance: 1 },
};

const AREA = DEFAULT_LAKES.cellSize * 6;

function pinsIn(climate: ClimateConfig, seed = SEED): SeededPin[] {
  return findSeededPins(seed, climate, 0, -AREA, -AREA, AREA, AREA);
}

function pour(pin: SeededPin, climate: ClimateConfig): PouredLake | null {
  return pourWater(
    SEED,
    climate,
    0,
    SIZE,
    WATER_MAP_STEP,
    { kind: 'lake', cellX: pin.cellX, cellY: pin.cellY },
    []
  ).lake;
}

// A chunk offset whose centre sample sits on the sample a pour filled from.
function offsetOver(poured: PouredLake): Vector2 {
  return new Vector2(
    Math.round(poured.pinI - 0.5),
    -Math.round(poured.pinJ - 0.5)
  );
}

function heightsAt(offset: Vector2, climate = INLAND): Float32Array {
  return generateBiomeBlendedHeightMap(SIZE, SIZE, SEED, offset, climate, 0);
}

describe('findSeededPins', () => {
  const pins = pinsIn(INLAND);

  it('finds pins, and the same ones every time', () => {
    expect(pins.length).toBeGreaterThan(0);
    expect(pinsIn(INLAND)).toEqual(pins);
  });

  it('finds a pin from any box it lies in', () => {
    const pin = pins[0];
    const found = findSeededPins(
      SEED,
      INLAND,
      0,
      pin.u - 1,
      pin.v - 1,
      pin.u + 1,
      pin.v + 1
    );
    expect(found.map((p) => p.bodyId)).toEqual([pin.bodyId]);
  });

  it('gives each pin a flow within the pin range', () => {
    for (const pin of pins) {
      expect(pin.flow).toBeGreaterThanOrEqual(PIN_FLOW_MIN);
      expect(pin.flow).toBeLessThanOrEqual(PIN_FLOW_MAX);
    }
    expect(new Set(pins.map((p) => p.flow)).size).toBeGreaterThan(1);
  });

  it('makes no pins without a lake config', () => {
    expect(pinsIn({ ...INLAND, lakes: undefined })).toEqual([]);
  });
});

describe('inspectLakeCells', () => {
  it('reports every cell, and the pins findSeededPins finds', () => {
    const size = DEFAULT_LAKES.cellSize;
    const reports = inspectLakeCells(
      SEED,
      INLAND,
      0,
      0,
      0,
      size * 3 - 1,
      size * 3 - 1
    );
    expect(reports.length).toBe(9);
    const reported = reports.filter((r) => r.pin).map((r) => r.pin!.bodyId);
    const found = findSeededPins(
      SEED,
      INLAND,
      0,
      0,
      0,
      size * 3 - 1,
      size * 3 - 1
    ).map((p) => p.bodyId);
    expect(reported.sort()).toEqual(found.sort());
    for (const r of reports) expect(r.outcome === 'pin').toBe(r.pin !== null);
  });
});

describe('lake space', () => {
  it('round-trips world metres', () => {
    const lake = new Float64Array(2);
    const world = new Float64Array(2);
    worldToLakeSpace(1234.5, -678.25, lake);
    lakeSpaceToWorld(lake[0], lake[1], world);
    expect(world[0]).toBeCloseTo(1234.5, 9);
    expect(world[1]).toBeCloseTo(-678.25, 9);
  });

  it('puts a chunk sample where the height generator reads it', () => {
    // Chunk (1, 2) of 241 samples at 2 m: sample (x, y) sits at world
    // (cx·480 + (x − 120)·2, cy·480 + (120 − y)·2).
    const out = new Float64Array(2);
    worldToLakeSpace(480 + (10 - 120) * 2, 960 + (120 - 30) * 2, out);
    expect(out[0]).toBeCloseTo(10 - 241 / 2 + 240, 9);
    expect(out[1]).toBeCloseTo(30 - 241 / 2 - 480, 9);
  });
});

describe('lake chunks', () => {
  // The first seeded pin whose pour fills a lake to an outlet on dry ground,
  // DEEP metres deep where it filled from, as the bed and scatter tests need.
  const DEEP = 4;
  const centre = (SIZE - 1) / 2;
  let pin!: SeededPin;
  let poured!: PouredLake;
  for (const p of pinsIn(INLAND)) {
    const lake = pour(p, INLAND);
    if (!lake || lake.limit !== 'outlet' || lake.outlet?.sea) continue;
    const ground = heightsAt(offsetOver(lake))[centre + centre * SIZE];
    if (lake.level - ground < DEEP) continue;
    pin = p;
    poured = lake;
    break;
  }
  const offset = offsetOver(poured);
  const heights = heightsAt(offset);

  it('pours a lake from a seeded pin', () => {
    expect(poured).toBeDefined();
    expect(poured.bodyId).toBe(pin.bodyId);
  });

  it('matches its neighbours along shared edges', () => {
    const right = heightsAt(new Vector2(offset.x + SIZE - 1, offset.y));
    const below = heightsAt(new Vector2(offset.x, offset.y - (SIZE - 1)));
    for (let i = 0; i < SIZE; i++) {
      expect(right[i * SIZE]).toBe(heights[SIZE - 1 + i * SIZE]);
      expect(below[i]).toBe(heights[i + (SIZE - 1) * SIZE]);
    }
  });

  it('fills the water map with lake water at the poured level', () => {
    const water = buildWaterMap(SIZE, SEED, offset, INLAND, 0, heights, null, [
      poured,
    ])!;
    expect(water).not.toBeNull();
    const t = (water.size - 1) / 2;
    const texel = t + t * water.size;
    expect(water.coverage[texel]).toBe(255);
    expect(water.bodyIds[texel]).toBe(pin.bodyId);
    expect(water.baseLevel + fromFloat16(water.level[texel])).toBeCloseTo(
      poured.level,
      1
    );
    const lakeType = getWaterTypeIndex(INLAND, LAKE_WATER);
    expect(water.typeWeights[texel * 4 + lakeType]).toBe(255);
  });

  it('records the lake as a body', () => {
    const water = buildWaterMap(SIZE, SEED, offset, INLAND, 0, heights, null, [
      poured,
    ])!;
    const body = water.bodies.find((b) => b.id === pin.bodyId)!;
    expect(body).toBeDefined();
    expect(body.level).toBe(poured.level);
    expect(body.spillHeight).toBe(poured.level);
    expect(body.typeWeights[getWaterTypeIndex(INLAND, LAKE_WATER)]).toBe(1);
    expect(water.bodies.some((b) => b.id === OCEAN_BODY_ID)).toBe(false);
  });

  it('surfaces the lake bed with its sea biome', () => {
    const plain: ClimateConfig = {
      ...INLAND,
      biomes: [PLAIN],
      cells: [[0], [0], [0]],
    };
    const bed = (climate: ClimateConfig) => {
      const palette = getClimatePalette(climate);
      const splat = generateSplatMap(
        SIZE,
        SIZE,
        SEED,
        offset,
        climate,
        heights,
        { pours: [poured] }
      );
      const texel = centre + centre * SIZE;
      const plane = SIZE * SIZE * 4;
      let total = 0;
      for (const material of ['forest_leaves_02', 'aerial_rocks_01']) {
        const c = palette.indexOf(material);
        if (c >= 0) total += splat[(c >> 2) * plane + texel * 4 + (c & 3)];
      }
      return total;
    };
    expect(bed(plain)).toBeGreaterThanOrEqual(250);
    expect(bed({ ...plain, sea: undefined })).toBe(0);
  });

  it('keeps land scatter out of the lake and lets underwater scatter in', () => {
    const withRule = (rule: Partial<BiomeScatter>): ClimateConfig => {
      const biome: BiomeParams = {
        ...PLAIN,
        scatter: [{ layer: 'granite_01', density: 1, ...rule }],
      };
      return {
        ...INLAND,
        biomes: [biome],
        cells: [[0], [0], [0]],
        sea: undefined,
      };
    };
    // The lowest instance standing in the lake. Positions are chunk-local
    // metres; the chunk's centre is world sample (offset.x, −offset.y).
    const lowest = (climate: ClimateConfig) => {
      let min = Infinity;
      for (const layer of scatterChunk(SIZE, SEED, offset, climate, heights, {
        seaLevel: 0,
        pours: [poured],
      }))
        for (let n = 0; n < layer.count; n++) {
          const at = n * SCATTER_INSTANCE_STRIDE;
          const i = offset.x + layer.data[at] / TERRAIN_METERS_PER_SAMPLE;
          const j = -offset.y - layer.data[at + 2] / TERRAIN_METERS_PER_SAMPLE;
          if (!pourCovers(poured, Math.round(i), Math.round(j))) continue;
          min = Math.min(min, layer.data[at + 1]);
        }
      return min;
    };

    expect(lowest(withRule({}))).toBeGreaterThanOrEqual(poured.level - 0.5);
    expect(lowest(withRule({ underwater: true }))).toBeLessThan(
      poured.level - 1
    );
  });
});

describe('lake validation', () => {
  it('needs a lake water type', () => {
    const climate = {
      ...INLAND,
      water: DEFAULT_CLIMATE.water!.filter((type) => type.name !== LAKE_WATER),
    };
    expect(() => validateClimateLayers(climate)).toThrow(/lake/);
  });

  it('needs a positive cell size', () => {
    const lakes = { ...DEFAULT_LAKES, cellSize: 0 };
    expect(() => validateClimateLayers({ ...INLAND, lakes })).toThrow(
      /cellSize/
    );
  });
});
