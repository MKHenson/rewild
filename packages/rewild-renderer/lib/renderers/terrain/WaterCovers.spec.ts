import {
  DUCKWEED,
  WATER_COVER_TEXTURES,
  getWaterCoverLayer,
  getWaterCoverNormal,
  validateWaterPalette,
  waterCoverArrayUrls,
} from './Water';
import { DEFAULT_CLIMATE } from './Biomes';

describe('getWaterCoverLayer', () => {
  afterEach(() => {
    for (const key of Object.keys(WATER_COVER_TEXTURES))
      if (key.startsWith('test-')) delete WATER_COVER_TEXTURES[key];
  });

  it('gives a texture its place in the library', () => {
    const before = Object.keys(WATER_COVER_TEXTURES).length;
    WATER_COVER_TEXTURES['test-weed'] = { url: 'nature/water/test-weed.webp' };
    expect(getWaterCoverLayer('test-weed')).toBe(before);
  });

  it('puts the normal maps after every colour image', () => {
    const colours = Object.keys(WATER_COVER_TEXTURES).length + 2;
    WATER_COVER_TEXTURES['test-flat'] = { url: 'flat.webp' };
    WATER_COVER_TEXTURES['test-bumpy'] = {
      url: 'bumpy.webp',
      normalUrl: 'bumpy-normal.webp',
    };
    const urls = waterCoverArrayUrls();
    const bumpy = getWaterCoverNormal('test-bumpy');
    expect(urls[getWaterCoverLayer('test-bumpy')]).toBe('bumpy.webp');
    expect(urls[bumpy.layer]).toBe('bumpy-normal.webp');
    expect(bumpy.layer).toBeGreaterThanOrEqual(colours);
    expect(getWaterCoverNormal('test-flat').layer).toBe(-1);
  });

  it('flips an OpenGL normal map’s green channel, not a DirectX one', () => {
    WATER_COVER_TEXTURES['test-gl'] = { url: 'a.webp', normalUrl: 'an.webp' };
    WATER_COVER_TEXTURES['test-dx'] = {
      url: 'b.webp',
      normalUrl: 'bn.webp',
      normalConvention: 'directx',
    };
    expect(getWaterCoverNormal('test-gl').ySign).toBe(-1);
    expect(getWaterCoverNormal('test-dx').ySign).toBe(1);
  });

  it('rejects a texture the library lacks', () => {
    expect(() => getWaterCoverLayer('no-such-weed')).toThrow(
      /not in WATER_COVER_TEXTURES/
    );
    const climate = {
      ...DEFAULT_CLIMATE,
      waterCovers: [{ ...DUCKWEED, texture: 'no-such-weed' }],
    };
    expect(() => validateWaterPalette(climate)).toThrow(
      /not in WATER_COVER_TEXTURES/
    );
  });
});
