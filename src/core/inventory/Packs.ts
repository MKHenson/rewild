/** A slot's top left corner, in pixels on the pack's image. */
export interface PackSlot {
  x: number;
  y: number;
}

/** A backpack: its art, where its slots sit on it, and what it lets the player carry. */
export interface PackDef {
  id: string;
  name: string;
  /** The open pack's image, under the shared assets. */
  image: string;
  /** The image's size in CSS pixels, as drawn. The file can have more texels. */
  width: number;
  height: number;
  /** The width and height of each slot, in pixels. */
  slotSize: number;
  slots: PackSlot[];
  /** Kilograms the pack adds to what the player carries. */
  carry: number;
}

/** Slots in rows and columns, centred on an image of the given size. */
export function gridSlots(
  columns: number,
  rows: number,
  slotSize: number,
  gap: number,
  width: number,
  height: number
): PackSlot[] {
  const left = (width - columns * slotSize - (columns - 1) * gap) / 2;
  const top = (height - rows * slotSize - (rows - 1) * gap) / 2;
  const slots: PackSlot[] = [];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++)
      slots.push({
        x: left + column * (slotSize + gap),
        y: top + row * (slotSize + gap),
      });
  return slots;
}

export const SMALL_PACK: PackDef = {
  id: 'small-pack',
  name: 'Small pack',
  image: 'ui/small-pack.webp',
  width: 400,
  height: 439,
  slotSize: 64,
  slots: gridSlots(3, 2, 64, 10, 400, 439),
  carry: 10,
};

/** Every pack, by id. */
export const PACKS: ReadonlyMap<string, PackDef> = new Map(
  [SMALL_PACK].map((pack) => [pack.id, pack])
);
