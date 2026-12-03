/**
 * Coarse render-quality tier.
 *
 * A single shared vocabulary so passes don't each invent their own scale. A pass
 * maps the tier onto its own knobs — see SkyQuality.ts for the pattern: a
 * `Record<RenderQuality, ...>` table of per-tier numbers, read when the pass
 * builds its shader module.
 */
export type RenderQuality = 'low' | 'medium' | 'high' | 'ultra';

/** Every tier, cheapest first. Useful for building settings dropdowns. */
export const RENDER_QUALITIES: readonly RenderQuality[] = [
  'low',
  'medium',
  'high',
  'ultra',
];

/**
 * Tier used when nothing has been chosen. Not the highest: `ultra` renders the
 * clouds at full scene resolution, which costs roughly twice the cloud pixels
 * of `high` and is a deliberate opt-in rather than a starting point.
 */
export const DEFAULT_RENDER_QUALITY: RenderQuality = 'high';

/** Narrows an untrusted string — console input, stored settings — to a tier. */
export function isRenderQuality(value: unknown): value is RenderQuality {
  return (
    typeof value === 'string' &&
    (RENDER_QUALITIES as readonly string[]).includes(value)
  );
}

/**
 * Fraction of the CSS size the scene draws at. The UI always draws at the
 * device pixel ratio, whatever this is.
 */
export type RenderScale = 0.5 | 0.75 | 0.9 | 1;

/** Every render scale, smallest first. */
export const RENDER_SCALES: readonly RenderScale[] = [0.5, 0.75, 0.9, 1];

export const DEFAULT_RENDER_SCALE: RenderScale = 0.75;

/** Narrows an untrusted value, such as a stored setting, to a render scale. */
export function isRenderScale(value: unknown): value is RenderScale {
  return (
    typeof value === 'number' &&
    (RENDER_SCALES as readonly number[]).includes(value)
  );
}

/**
 * How the scene gets from the render scale to the screen. `off` stretches it
 * with a bilinear filter. `taau` rebuilds it at twice its size from jittered
 * frames (TemporalUpscalePass), then stretches the rest of the way.
 */
export type Upscaler = 'off' | 'taau';

/** Every upscaler, in the order the settings list them. */
export const UPSCALERS: readonly Upscaler[] = ['off', 'taau'];

export const DEFAULT_UPSCALER: Upscaler = 'taau';

/** Narrows an untrusted value, such as a stored setting, to an upscaler. */
export function isUpscaler(value: unknown): value is Upscaler {
  return (
    typeof value === 'string' &&
    (UPSCALERS as readonly string[]).includes(value)
  );
}

/**
 * A subsystem that can be pinned to its own tier, independently of the app-wide
 * one
 */
export type QualityAspect =
  | 'clouds'
  | 'cloudShadows'
  | 'shadows'
  | 'godRays'
  | 'bloom'
  | 'terrain'
  | 'water'
  | 'ao'
  | 'heatShimmer'
  | 'drawDistance';

/** Every aspect. Useful for iterating a settings form or a stored override map. */
export const QUALITY_ASPECTS: readonly QualityAspect[] = [
  'clouds',
  'cloudShadows',
  'shadows',
  'godRays',
  'bloom',
  'terrain',
  'water',
  'ao',
  'heatShimmer',
  'drawDistance',
];

/** Narrows an untrusted key — stored settings — to an aspect. */
export function isQualityAspect(value: unknown): value is QualityAspect {
  return (
    typeof value === 'string' &&
    (QUALITY_ASPECTS as readonly string[]).includes(value)
  );
}

/** Per-aspect tiers. An absent entry means "follow the app-wide level". */
export type QualityOverrides = Partial<Record<QualityAspect, RenderQuality>>;
