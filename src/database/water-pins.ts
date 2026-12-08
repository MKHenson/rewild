// Deep import: only the pin format, not the renderer's root index (which
// drags in WGSL assets that plain ts tooling/jest cannot load).
import {
  WaterPin,
  WaterPinProvider,
  deserializeWaterPins,
  serializeWaterPins,
} from 'rewild-renderer/lib/renderers/terrain/WaterPins';
import { db } from './database';
import type { AssetReader, LevelRef } from './local-asset-store';

// One blob per level beside its chunk files, so clearing a level's chunks
// clears it too: projects/{projectId}/levels/{levelId}/chunk/water-pins.json.
export const WATER_PINS_FILENAME = 'water-pins.json';

// Reads the level's files, like the chunk providers. Resolves no pins when
// none were saved or the blob is unusable.
export function createWaterPinProvider(read: AssetReader): WaterPinProvider {
  return async () => {
    const buffer = await read('chunk', WATER_PINS_FILENAME);
    if (!buffer) return [];

    try {
      return deserializeWaterPins(buffer);
    } catch (err) {
      console.warn(`Ignoring unusable ${WATER_PINS_FILENAME}:`, err);
      return [];
    }
  };
}

// Persists the level's pins, local first. Returns the asset id.
export function writeWaterPins(
  level: LevelRef,
  pins: Iterable<WaterPin>
): Promise<string> {
  return db.assets.write(
    { ...level, assetType: 'chunk', filename: WATER_PINS_FILENAME },
    serializeWaterPins(pins)
  );
}
