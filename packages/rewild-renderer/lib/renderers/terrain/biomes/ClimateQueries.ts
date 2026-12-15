import type { ClimateConfig, CoastConfig } from './BiomeTypes';

// Materials per climate: the palette a splat id can name. The palette is global
// rather than per-chunk, so there is no eviction policy and no overflow seam at
// a shared edge. The splat stores ids, so it could name more. A multiple of 4:
// the far map stores the weights densely, as RGBA8 planes. The texture arrays
// hold the whole material library whatever this is, so raising it costs no
// texture memory, only per-material uniforms.
export const MAX_SPLAT_LAYERS = 16;

// Materials one splat texel keeps: its strongest, with their palette ids. See
// `encode_texel` in the Rust terrain crate.
export const SPLAT_TEXEL_LAYERS = 4;

// Two consecutive RGBA8 planes rather than interleaved, so each plane uploads
// straight from the same buffer: every texel's ids, then every texel's weights.
export const SPLAT_BYTES_PER_TEXEL = SPLAT_TEXEL_LAYERS * 2;

// The splat map's channel i. Biome order then layer order, then the sea
// biomes', then the coast's materials, so adding a layer shifts later channels
// — which only matters once splat maps are persisted.
export function getClimatePalette(climate: ClimateConfig): string[] {
  const palette: string[] = [];
  const biomes = [...climate.biomes, ...(climate.sea?.biomes ?? [])];
  for (const biome of biomes) {
    for (const layer of biome.layers) {
      if (!palette.includes(layer.material)) palette.push(layer.material);
    }
  }
  for (const material of getCoastMaterials(climate.coast))
    if (!palette.includes(material)) palette.push(material);
  return palette;
}

/** The coast's sand, wet sand and sea bed materials, with fallbacks applied. */
export function getCoastMaterials(
  coast: CoastConfig | undefined
): [string, string, string] | [] {
  if (!coast) return [];
  const wet = coast.wetSand ?? coast.sand;
  return [coast.sand, wet, coast.seabed ?? wet];
}

// A loose upper bound on what generation may produce: every deformation peaks
// at its own amplitude and they stack, so a biome's ceiling is their sum.
export function getMaxWorldHeight(climate: ClimateConfig): number {
  let max = 0;
  for (const biome of climate.biomes) {
    let ceiling = 0;
    for (const def of biome.deformations) ceiling += def.amplitude;
    if (ceiling > max) max = ceiling;
  }
  return max;
}
