/** What using an item does to the player. Each value is added to the stat. */
export interface ItemEffect {
  /** Hunger points, 0 to 100. */
  hunger?: number;
  /** Health points, 0 to 100. */
  health?: number;
}

/** What uses an item: the player, or a test stand-in. */
export interface ItemUser {
  hunger: number;
  heal(amount: number): void;
}

/** An item that the player uses directly. Using it takes one from the stack. */
export interface ItemUse {
  /** The verb the inventory shows, such as `Eat`. */
  verb: string;
  effect: ItemEffect;
}

/** A dropped item drawn as a plain shape. */
export interface ShapeModel {
  shape: 'sphere' | 'box';
  /** Metres along x, y and z. A sphere uses x as its diameter. */
  size: [number, number, number];
  /** Linear RGB, 0 to 1. */
  color: [number, number, number];
  roughness?: number;
}

/**
 * A dropped item drawn with a loaded model, such as the scatter instance or
 * the creature it was taken from. It lies on its side, so it does not look
 * planted or alive.
 */
export interface GltfModel {
  /** The model's id in the geometries template. */
  geometryId: string;
  /** Metres from its centre to its farthest point, for aiming at it. */
  radius: number;
  /** Metres its origin sits above the ground as it lies. */
  rest: number;
}

/** The shape a dropped item takes in the world. */
export type ItemModel = ShapeModel | GltfModel;

export function isGltfModel(model: ItemModel): model is GltfModel {
  return 'geometryId' in model;
}

export interface ItemDef {
  id: string;
  name: string;
  /** The icon's path under the shared assets. */
  icon: string;
  /** Kilograms each. */
  weight: number;
  /** The most of the item one slot holds. */
  stack: number;
  use?: ItemUse;
  /** Without a model, the item cannot be dropped. */
  model?: ItemModel;
}

export const APPLE: ItemDef = {
  id: 'apple',
  name: 'Apple',
  icon: 'ui/inventory-items/apple.webp',
  weight: 0.2,
  stack: 10,
  use: { verb: 'Eat', effect: { hunger: 10 } },
  model: {
    shape: 'sphere',
    size: [0.08, 0.08, 0.08],
    color: [0.7, 0.04, 0.03],
    roughness: 0.4,
  },
};

export const SANDWICH: ItemDef = {
  id: 'sandwich',
  name: 'Sandwich',
  icon: 'ui/inventory-items/sandwhich.webp',
  weight: 0.3,
  stack: 5,
  use: { verb: 'Eat', effect: { hunger: 30 } },
  model: {
    shape: 'box',
    size: [0.12, 0.04, 0.1],
    color: [0.9, 0.9, 0.88],
    roughness: 0.8,
  },
};

export const CARDINAL_FLOWER: ItemDef = {
  id: 'cardinal_flower',
  name: 'Cardinal flower',
  icon: 'ui/inventory-items/cardinal-flower.webp',
  weight: 0.05,
  stack: 20,
  use: { verb: 'Use', effect: { health: 10 } },
  model: { geometryId: 'cardinal-flower-01', radius: 0.3, rest: 0.02 },
};

export const TROUT: ItemDef = {
  id: 'trout',
  name: 'Trout',
  icon: 'ui/inventory-items/trout.webp',
  weight: 0.6,
  stack: 5,
  use: { verb: 'Eat', effect: { hunger: 25 } },
  model: { geometryId: 'trout', radius: 0.25, rest: 0.03 },
};

/** Every item, by id. */
export const ITEMS: ReadonlyMap<string, ItemDef> = new Map(
  [APPLE, SANDWICH, CARDINAL_FLOWER, TROUT].map((item) => [item.id, item])
);

export function itemDef(id: string): ItemDef {
  const item = ITEMS.get(id);
  if (!item) throw new Error(`No item "${id}"`);
  return item;
}

/** Applies an item's effect to its user. */
export function applyEffect(effect: ItemEffect, user: ItemUser): void {
  if (effect.hunger) user.hunger += effect.hunger;
  if (effect.health) user.heal(effect.health);
}
