// Placed water pins: the only authored water. A pin is a point where water
// starts and how much flows in; the pour decides where it stands (see
// WaterPours). Saved as one blob per level.

export const WATER_PINS_VERSION = 1;

/** Cubic metres a second a new pin starts with. */
export const DEFAULT_PIN_FLOW = 0.05;
/** The least and most cubic metres a second a pin carries. Seeded pins pick
 *  theirs between them (PIN_FLOW_MIN and PIN_FLOW_MAX in lakes.rs). */
export const PIN_FLOW_MIN = 0.0005;
export const PIN_FLOW_MAX = 5;

const SECONDS_PER_YEAR = 365.25 * 24 * 3600;

export interface WaterPin {
  id: number;
  /** World position of the pin. */
  x: number;
  z: number;
  /** Cubic metres a second flowing in. Sets the largest the lake can grow. */
  flow: number;
}

/**
 * Async lookup for a level's saved pins, injected by the host app. Resolves
 * an empty list when none were saved.
 */
export type WaterPinProvider = () => Promise<WaterPin[]>;

/** Square metres a lake fed `flow` can cover where its surface loses
 *  `evaporation` metres a year. Mirrors `largest_area` in pour.rs. */
export function pinLargestArea(flow: number, evaporation: number): number {
  return (flow * SECONDS_PER_YEAR) / evaporation;
}

/** An id no pin in `pins` holds. */
export function nextPinId(pins: readonly WaterPin[]): number {
  let id = 1;
  for (const pin of pins) id = Math.max(id, pin.id + 1);
  return id;
}

export function serializeWaterPins(pins: Iterable<WaterPin>): ArrayBuffer {
  const records = [...pins].map(({ id, x, z, flow }) => ({ id, x, z, flow }));
  const json = JSON.stringify({ version: WATER_PINS_VERSION, pins: records });
  return new TextEncoder().encode(json).buffer as ArrayBuffer;
}

/** Throws on anything malformed; callers treat a throw as no pins. */
export function deserializeWaterPins(buffer: ArrayBuffer): WaterPin[] {
  const data = JSON.parse(new TextDecoder().decode(buffer));
  if (data?.version !== WATER_PINS_VERSION)
    throw new Error(`Unsupported water pins version ${data?.version}.`);
  if (!Array.isArray(data.pins))
    throw new Error('Water pins blob has no pin list.');
  return data.pins.map((p: any): WaterPin => {
    if (
      !Number.isInteger(p?.id) ||
      p.id <= 0 ||
      !Number.isFinite(p.x) ||
      !Number.isFinite(p.z) ||
      !Number.isFinite(p.flow) ||
      p.flow <= 0
    )
      throw new Error('Malformed water pin.');
    return { id: p.id, x: p.x, z: p.z, flow: p.flow };
  });
}
