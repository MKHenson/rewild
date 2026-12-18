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
  /** Uniform scale on the model. Left out, 1. */
  scale?: number;
  /** Drawn instead while the model is not loaded. */
  standIn?: ShapeModel;
}

/** The shape a dropped item takes in the world. */
export type ItemModel = ShapeModel | GltfModel;

export function isGltfModel(model: ItemModel): model is GltfModel {
  return 'geometryId' in model;
}

/** A place and a turn in the eye's space: +X right, +Y up, −Z ahead. */
export interface HeldPose {
  /** Metres. */
  position: [number, number, number];
  /** Radians about X, then Y, then Z. */
  rotation: [number, number, number];
}

/**
 * How an item shows in front of the camera while the player holds it. The
 * model's origin is its grip, and it points along −Z.
 */
export interface HeldDef {
  /** Standing still. */
  rest: HeldPose;
  /** Moving fast: tucked in to the body. */
  tuck: HeldPose;
  /** Poses the item's actions move it to, by name. */
  actions?: Readonly<Record<string, HeldPose>>;
}

/** What an item does while held, beyond showing. */
export type ToolKind = 'spear';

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
  /** Using it from a quick slot holds it, or puts it away. */
  held?: HeldDef;
  tool?: ToolKind;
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
  use: { verb: 'Eat', effect: { hunger: 6 } },
  model: { geometryId: 'trout', radius: 0.25, rest: 0.03 },
};

export const SARDINE: ItemDef = {
  id: 'sardine',
  name: 'Sardine',
  icon: 'ui/inventory-items/sardine.webp',
  weight: 0.1,
  stack: 10,
  use: { verb: 'Eat', effect: { hunger: 3 } },
  model: { geometryId: 'sardine', radius: 0.1, rest: 0.02 },
};

export const MACKEREL: ItemDef = {
  id: 'mackerel',
  name: 'Mackerel',
  icon: 'ui/inventory-items/sardine.webp',
  weight: 0.4,
  stack: 10,
  use: { verb: 'Eat', effect: { hunger: 6 } },
  model: { geometryId: 'mackerel', radius: 0.3, rest: 0.05, scale: 3 },
};

export const MINNOW: ItemDef = {
  id: 'minnow',
  name: 'Minnow',
  icon: 'ui/inventory-items/sardine.webp',
  weight: 0.05,
  stack: 10,
  use: { verb: 'Eat', effect: { hunger: 3 } },
  model: { geometryId: 'sardine', radius: 0.08, rest: 0.02 },
};

export const CRAB: ItemDef = {
  id: 'crab',
  name: 'Crab',
  icon: 'ui/inventory-items/crab.webp',
  weight: 0.4,
  stack: 5,
  use: { verb: 'Eat', effect: { hunger: 6 } },
  model: { geometryId: 'crab', radius: 0.2, rest: 0.03 },
};

export const SPEAR: ItemDef = {
  id: 'spear',
  name: 'Wooden spear',
  icon: 'ui/inventory-items/spear-wooden.webp',
  weight: 1.5,
  stack: 5,
  model: {
    geometryId: 'spear',
    radius: 0.9,
    rest: 0.03,
    standIn: {
      shape: 'box',
      size: [0.03, 0.03, 1.8],
      color: [0.45, 0.32, 0.2],
      roughness: 0.8,
    },
  },
  held: {
    rest: { position: [0.24, -0.3, 0.05], rotation: [0.08, 0.06, 0] },
    tuck: { position: [0.3, -0.36, -0.05], rotation: [-0.3, 0.35, 0.35] },
    actions: {
      thrust: { position: [0.12, -0.38, -0.45], rotation: [0.25, 0.08, 0] },
      aim: { position: [0.3, 0.12, 0.15], rotation: [0.04, 0.03, 0] },
    },
  },
  tool: 'spear',
};

/** Every item, by id. */
export const ITEMS: ReadonlyMap<string, ItemDef> = new Map(
  [APPLE, SANDWICH, CARDINAL_FLOWER, TROUT, SARDINE, MACKEREL, MINNOW, CRAB, SPEAR].map(
    (item) => [item.id, item]
  )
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
