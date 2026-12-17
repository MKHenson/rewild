import {
  DUCKWEED,
  LAKE,
  OCEAN,
  SEA_SCUM,
  getWaterCoverLayer,
  getWaterCoverNormal,
} from '../../renderers/terrain/Water';
import { KELP_WATER } from '../../renderers/terrain/biomes/WaterBiomes';
import { packWaterParams } from './WaterUniforms';

describe('packWaterParams', () => {
  const packed = packWaterParams([OCEAN, LAKE], [KELP_WATER], [DUCKWEED], 61, {
    originX: 480,
    originZ: -960,
    baseLevel: 12.5,
  });

  it('matches the WaterParams struct size', () => {
    // 16-byte header, seven arrays of four vec4f, then the base level padded
    // to 16.
    expect(packed.byteLength).toBe(16 + 64 * 7 + 16);
  });

  it('writes the grid placement', () => {
    expect(packed[2]).toBe(480);
    expect(packed[3]).toBe(-960);
    expect(packed[116]).toBe(12.5);
  });

  it('writes the texel count and a calm roughness', () => {
    expect(packed[0]).toBe(61);
    expect(packed[1]).toBeGreaterThanOrEqual(0.045);
  });

  it('packs scatter, absorption and turbidity per palette slot', () => {
    for (const [slot, type] of [OCEAN, LAKE].entries()) {
      const s = 4 + slot * 4;
      const e = 20 + slot * 4;
      expect(Array.from(packed.subarray(s, s + 3))).toEqual(
        type.scatter.map(Math.fround)
      );
      expect(Array.from(packed.subarray(e, e + 3))).toEqual(
        type.absorption.map(Math.fround)
      );
      expect(packed[e + 3]).toBe(Math.fround(type.turbidity));
    }
  });

  it('packs scatter, absorption and turbidity per tint slot', () => {
    expect(Array.from(packed.subarray(36, 39))).toEqual(
      KELP_WATER.scatter.map(Math.fround)
    );
    expect(Array.from(packed.subarray(52, 55))).toEqual(
      KELP_WATER.absorption.map(Math.fround)
    );
    expect(packed[55]).toBe(Math.fround(KELP_WATER.turbidity));
  });

  it('packs pattern, softness, roughness and texture layer per cover slot', () => {
    expect(Array.from(packed.subarray(68, 72))).toEqual(
      [
        DUCKWEED.patternScale,
        DUCKWEED.softness,
        DUCKWEED.roughness,
        getWaterCoverLayer(DUCKWEED.texture),
      ].map(Math.fround)
    );
    expect(Array.from(packed.subarray(72, 84))).toEqual(new Array(12).fill(0));
  });

  it('packs a cover’s normal map layer, strength and green sign', () => {
    const normal = getWaterCoverNormal(DUCKWEED.texture);
    expect(Array.from(packed.subarray(84, 87))).toEqual([
      normal.layer,
      DUCKWEED.normalStrength ?? 1,
      normal.ySign,
    ]);
  });

  it('packs a cover’s streak and opacity, defaulting to round and opaque', () => {
    expect(Array.from(packed.subarray(100, 102))).toEqual([
      DUCKWEED.streak ?? 0,
      DUCKWEED.opacity ?? 1,
    ]);
    const scum = packWaterParams([OCEAN], [], [SEA_SCUM], 61, {
      originX: 0,
      originZ: 0,
      baseLevel: 0,
    });
    expect(Array.from(scum.subarray(100, 102))).toEqual(
      [SEA_SCUM.streak!, SEA_SCUM.opacity!].map(Math.fround)
    );
  });

  it('leaves unused slots empty', () => {
    expect(Array.from(packed.subarray(12, 20))).toEqual(new Array(8).fill(0));
    expect(Array.from(packed.subarray(28, 36))).toEqual(new Array(8).fill(0));
    expect(Array.from(packed.subarray(40, 52))).toEqual(new Array(12).fill(0));
    expect(Array.from(packed.subarray(56, 68))).toEqual(new Array(12).fill(0));
  });
});
