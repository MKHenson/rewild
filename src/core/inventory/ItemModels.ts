import { Matrix4, Quaternion, Vector3 } from 'rewild-common';
import {
  GltfNode,
  Mesh,
  Renderer,
  SkinnedInstance,
  StandardPass,
  Transform,
  instantiateGltfModel,
} from 'rewild-renderer';
import { ItemDef, ShapeModel, isGltfModel } from './Items';

/** Part of a stand-in's length behind its grip. */
const STAND_IN_BACK = 0.2;

/** A copy of an item's model, its origin at the grip. */
export interface ItemInstance {
  readonly transform: Transform;
  readonly skinned: SkinnedInstance | null;
  /** Model-space tip: the `tip` bone or node, or a stand-in's front end. */
  readonly tip: Vector3 | null;
  /** The transforms that draw, for the scene BVH. */
  readonly drawn: Transform[];
}

const _matrix = new Matrix4();
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();

/**
 * Builds copies of items' models to hold and to throw: the loaded model, or
 * its stand-in while it is not loaded. A stand-in shape lies along Z, with a
 * fifth of its length behind the grip. Shapes of one item share a pass.
 */
export class ItemModels {
  private readonly passes = new Map<string, StandardPass>();

  constructor(private readonly renderer: Renderer) {}

  /** A copy of the item's model, or null when it has none. */
  create(item: ItemDef, castShadow = true): ItemInstance | null {
    const model = item.model;
    if (!model) return null;
    let instance: ItemInstance | null;
    if (!isGltfModel(model)) instance = this.shape(item, model);
    else if (this.renderer.geometryManager.hasModel(model.geometryId)) {
      instance = this.loaded(model.geometryId);
      const scale = model.scale ?? 1;
      instance.transform.scale.set(scale, scale, scale);
    } else instance = model.standIn ? this.shape(item, model.standIn) : null;
    instance?.transform.traverse((t) => {
      const c = t.component as { castShadow?: boolean } | null;
      if (!c) return;
      instance.drawn.push(t);
      if (!castShadow && 'castShadow' in c) c.castShadow = false;
    });
    return instance;
  }

  /** Tells the scene BVH the copy moved, so it is not culled where it was. */
  moved(instance: ItemInstance): void {
    const bvh = this.renderer.sceneBVH;
    if (!bvh) return;
    const drawn = instance.drawn;
    for (let i = 0; i < drawn.length; i++) bvh.markObjectMoved(drawn[i]);
  }

  dispose(): void {
    for (const pass of this.passes.values()) pass.dispose();
    this.passes.clear();
  }

  private loaded(id: string): ItemInstance {
    const renderer = this.renderer;
    const gltf = renderer.geometryManager.getModel(id);
    const tip = new Vector3();
    if (gltf.skeleton) {
      const skinned = new SkinnedInstance(renderer, id);
      const joint = gltf.skeleton.names.indexOf('tip');
      const found = joint >= 0;
      if (found) {
        _matrix.fromArray(gltf.skeleton.inverseBindMatrices, joint * 16);
        tip.setFromMatrixPosition(_matrix.invert());
      }
      return {
        transform: skinned.transform,
        skinned,
        tip: found ? tip : null,
        drawn: [],
      };
    }
    const transform = instantiateGltfModel(gltf, (primitive) =>
      renderer.materialManager.get(primitive.materialKey)
    );
    const found = gltf.roots.some((node) =>
      findNode(node, 'tip', new Matrix4(), tip)
    );
    return { transform, skinned: null, tip: found ? tip : null, drawn: [] };
  }

  private shape(item: ItemDef, model: ShapeModel): ItemInstance {
    const [x, y, z] = model.size;
    const sphere = model.shape === 'sphere';
    const mesh = new Mesh(
      this.renderer.geometryManager.get(sphere ? 'sphere' : 'box'),
      this.pass(item, model)
    );
    if (sphere) mesh.transform.scale.set(x / 2, x / 2, x / 2);
    else mesh.transform.scale.set(x, y, z);
    const length = sphere ? x : z;
    mesh.transform.position.z = -length * (0.5 - STAND_IN_BACK);
    const transform = new Transform();
    transform.addChild(mesh.transform);
    return {
      transform,
      skinned: null,
      tip: new Vector3(0, 0, -length * (1 - STAND_IN_BACK)),
      drawn: [],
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

/** Takes the copy out of the scene and frees its pose. */
export function releaseItemInstance(instance: ItemInstance): void {
  instance.transform.removeFromParent();
  instance.skinned?.dispose();
}

// Writes the model-space place of the node named `name` under `node` into `out`.
function findNode(
  node: GltfNode,
  name: string,
  parent: Matrix4,
  out: Vector3
): boolean {
  _position.fromArray(node.translation);
  _rotation.fromArray(node.rotation);
  _scale.fromArray(node.scale);
  const world = new Matrix4().multiplyMatrices(
    parent,
    _matrix.compose(_position, _rotation, _scale)
  );
  if (node.name === name) {
    out.setFromMatrixPosition(world);
    return true;
  }
  return node.children.some((child) => findNode(child, name, world, out));
}
