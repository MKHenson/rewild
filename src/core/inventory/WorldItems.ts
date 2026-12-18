import { Quaternion, Ray, Sphere, Vector3 } from 'rewild-common';
import {
  Mesh,
  Renderer,
  SkinnedInstance,
  StandardPass,
  Transform,
  instantiateGltfModel,
} from 'rewild-renderer';
import { ItemStack } from './Inventory';
import { GltfModel, ItemDef, ShapeModel, isGltfModel, itemDef } from './Items';

/** Metres past its own size that a dropped item can be aimed at. */
const AIM_MARGIN = 0.06;

/** A stack lying in the world, drawn with its item's model. */
export interface WorldItem {
  readonly stack: ItemStack;
  readonly transform: Transform;
  /** A sphere around its model, a little larger, that the player aims at. */
  readonly bounds: Sphere;
  /** The pose of a skinned model, freed when the item goes. */
  readonly skinned: SkinnedInstance | null;
}

const _ray = new Ray();
const _hit = new Vector3();
const _yaw = new Quaternion();
const _lie = new Quaternion();
const _up = new Vector3(0, 1, 0);
const _forward = new Vector3(0, 0, 1);

/**
 * The stacks the player has dropped. Each is its item's model, resting where
 * it was put down: a plain shape, or the model of the scatter or the creature
 * it came from, on its side. They last for one play session.
 */
export class WorldItems {
  private readonly list: WorldItem[] = [];
  private readonly root = new Transform();
  private readonly passes = new Map<string, StandardPass>();

  constructor(private readonly renderer: Renderer) {
    this.root.name = 'world-items';
    renderer.scene.addChild(this.root);
  }

  get items(): readonly WorldItem[] {
    return this.list;
  }

  /**
   * Puts the stack down on `ground`, turned `yaw` radians about the vertical.
   * A model not loaded shows its stand-in. False when its item has no model,
   * or its model is not loaded and has no stand-in.
   */
  drop(stack: ItemStack, ground: Vector3, yaw = 0): boolean {
    const item = itemDef(stack.id);
    const model = item.model;
    if (!model) return false;
    let placed: Omit<WorldItem, 'stack'> | null;
    if (!isGltfModel(model)) placed = this.placeShape(item, model, ground, yaw);
    else if (this.renderer.geometryManager.hasModel(model.geometryId))
      placed = this.placeModel(model, ground, yaw);
    else
      placed = model.standIn
        ? this.placeShape(item, model.standIn, ground, yaw)
        : null;
    if (!placed) return false;
    this.root.addChild(placed.transform);
    this.list.push({ stack: { ...stack }, ...placed });
    return true;
  }

  /**
   * Leaves the stack in the world as `transform` already shows it, such as a
   * thrown spear stuck where it struck. Aimed at within `radius` metres of
   * `centre`. The item frees `skinned` when it goes.
   */
  adopt(
    stack: ItemStack,
    transform: Transform,
    skinned: SkinnedInstance | null,
    centre: Vector3,
    radius: number
  ): void {
    this.root.addChild(transform);
    this.list.push({
      stack: { ...stack },
      transform,
      bounds: new Sphere(centre.clone(), radius + AIM_MARGIN),
      skinned,
    });
  }

  /** The nearest item the ray meets within `reach` metres, or null. */
  aimed(origin: Vector3, dir: Vector3, reach: number): WorldItem | null {
    let best: WorldItem | null = null;
    let bestAt = Infinity;
    _ray.set(origin, dir);
    for (const item of this.list) {
      if (!_ray.intersectSphere(item.bounds, _hit)) continue;
      const at = _hit.distanceTo(origin);
      if (at <= reach && at < bestAt) {
        best = item;
        bestAt = at;
      }
    }
    return best;
  }

  /** Takes the item out of the world and gives its stack. */
  take(item: WorldItem): ItemStack {
    const i = this.list.indexOf(item);
    if (i >= 0) this.list.splice(i, 1);
    this.release(item);
    return item.stack;
  }

  /** Takes every item out of the world. */
  clear(): void {
    for (const item of this.list) this.release(item);
    this.list.length = 0;
  }

  dispose(): void {
    this.clear();
    this.root.removeFromParent();
    for (const pass of this.passes.values()) pass.dispose();
    this.passes.clear();
  }

  private release(item: WorldItem): void {
    item.transform.removeFromParent();
    item.skinned?.dispose();
  }

  // A sphere sits on its bottom, and a box on its base.
  private placeShape(
    item: ItemDef,
    model: ShapeModel,
    ground: Vector3,
    yaw: number
  ): Omit<WorldItem, 'stack'> {
    const [x, y, z] = model.size;
    const sphere = model.shape === 'sphere';
    const mesh = new Mesh(
      this.renderer.geometryManager.get(sphere ? 'sphere' : 'box'),
      this.pass(item, model)
    );
    const transform = mesh.transform;
    if (sphere) transform.scale.set(x / 2, x / 2, x / 2);
    else transform.scale.set(x, y, z);
    const centre = new Vector3(
      ground.x,
      ground.y + (sphere ? x / 2 : y / 2),
      ground.z
    );
    transform.position.copy(centre);
    transform.quaternion.setFromAxisAngle(_up, yaw);
    const radius = sphere ? x / 2 : Math.hypot(x, y, z) / 2;
    return {
      transform,
      bounds: new Sphere(centre, radius + AIM_MARGIN),
      skinned: null,
    };
  }

  // A model lies on its side: rolled a quarter turn about its length, then
  // turned to `yaw`. A skinned one holds its rest pose.
  private placeModel(
    model: GltfModel,
    ground: Vector3,
    yaw: number
  ): Omit<WorldItem, 'stack'> {
    const renderer = this.renderer;
    const { geometryManager, materialManager } = renderer;
    const gltf = geometryManager.getModel(model.geometryId);
    let skinned: SkinnedInstance | null = null;
    let transform: Transform;
    if (gltf.skeleton) {
      skinned = new SkinnedInstance(renderer, model.geometryId);
      transform = skinned.transform;
    } else
      transform = instantiateGltfModel(gltf, (primitive) =>
        materialManager.get(primitive.materialKey)
      );
    transform.position.set(ground.x, ground.y + model.rest, ground.z);
    const scale = model.scale ?? 1;
    transform.scale.set(scale, scale, scale);
    _yaw.setFromAxisAngle(_up, yaw);
    _lie.setFromAxisAngle(_forward, Math.PI / 2);
    transform.quaternion.multiplyQuaternions(_yaw, _lie);
    const centre = new Vector3(ground.x, ground.y + model.rest, ground.z);
    return {
      transform,
      bounds: new Sphere(centre, model.radius + AIM_MARGIN),
      skinned,
    };
  }

  private pass(item: ItemDef, model: ShapeModel): StandardPass {
    let pass = this.passes.get(item.id);
    if (!pass) {
      pass = new StandardPass();
      pass.material.baseColorFactor = [...model.color, 1];
      pass.material.roughness = model.roughness ?? 0.6;
      pass.material.metallic = 0;
      this.passes.set(item.id, pass);
    }
    return pass;
  }
}
