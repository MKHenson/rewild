import { Renderer } from '../..';
import { GltfModel, GltfNode } from '../../core/GltfLoader';
import { Geometry } from '../../geometry/Geometry';
import { ScatterInstancedPass } from '../../materials/ScatterInstancedPass';
import { createStandardPass } from '../../managers/MaterialManager';
import {
  ScatterLayer,
  ScatterWind,
  getScatterLayer,
  meshTierCount,
} from './ScatterLayers';
import { composeNodeMatrix, modelTop } from './ScatterChunkLayer';
import { ScatterImpostorPass } from '../../materials/ScatterImpostorPass';
import { ScatterImpostorBaker } from './ScatterImpostorBake';

/** One drawable piece of a scatter layer's model: a geometry, the pass that
 *  shades it, and where the piece sits within the model. */
export interface ScatterPrimitive {
  geometry: Geometry;
  pass: ScatterInstancedPass;
  nodeMatrix: Float32Array<ArrayBuffer>;
}

/** The far tier's draw: the shared billboard quad and the pass holding the
 *  layer's baked atlas. */
export interface ScatterImpostorDraw {
  geometry: Geometry;
  pass: ScatterImpostorPass;
  /** Furthest the billboard reaches from the instance origin at scale 1. */
  reach: number;
}

/**
 * The primitives a scatter layer draws, one list per mesh LOD tier, built once
 * and shared by every chunk that grows the layer.
 *
 * A pass is per (layer, tier, primitive material) rather than per chunk, which
 * is what makes the renderer's existing grouping collapse every chunk of a tier
 * into one group and therefore one pipeline bind for the lot.
 */
export class ScatterModels {
  private tiersByLayer = new Map<string, ScatterPrimitive[][]>();
  private topByLayer = new Map<string, number>();
  private impostorsByLayer = new Map<string, ScatterImpostorDraw | null>();
  private baker = new ScatterImpostorBaker();

  /** Tier 0 is the model itself; the rest are its coarser stand-ins, nearest
   *  first, as many as the layer names handover distances for. */
  tiers(renderer: Renderer, layerName: string): ScatterPrimitive[][] {
    const existing = this.tiersByLayer.get(layerName);
    if (existing) return existing;

    const layer = getScatterLayer(layerName);
    const { geometryManager } = renderer;
    const models = [
      geometryManager.getModel(layer.geometryId),
      ...geometryManager.getModelLods(layer.geometryId),
    ].slice(0, meshTierCount(layer));

    const built = models.map((model, tier) =>
      buildTier(renderer, layer, model, tier)
    );

    this.tiersByLayer.set(layerName, built);
    return built;
  }

  /** Metres from the instance origin up to the top of the layer's model, at
   *  scale 1. Measured once off its nearest tier's bounds. */
  top(renderer: Renderer, layerName: string): number {
    const existing = this.topByLayer.get(layerName);
    if (existing !== undefined) return existing;
    let top = 0;
    for (const { geometry, nodeMatrix } of this.tiers(renderer, layerName)[0])
      top = Math.max(top, modelTop(geometry, nodeMatrix));
    this.topByLayer.set(layerName, top);
    return top;
  }

  /** The layer's impostor, baked off its model on first use; null for a
   *  layer without one. */
  impostor(renderer: Renderer, layerName: string): ScatterImpostorDraw | null {
    const existing = this.impostorsByLayer.get(layerName);
    if (existing !== undefined) return existing;

    const layer = getScatterLayer(layerName);
    let built: ScatterImpostorDraw | null = null;
    if (layer.impostor) {
      const atlas = this.baker.bake(
        renderer,
        layer,
        layer.impostor,
        this.tiers(renderer, layerName)[0]
      );
      built = {
        geometry: this.baker.billboard(),
        pass: new ScatterImpostorPass(atlas),
        reach: atlas.reach,
      };
    }

    this.impostorsByLayer.set(layerName, built);
    return built;
  }

  dispose(): void {
    for (const tiers of this.tiersByLayer.values())
      for (const primitives of tiers)
        for (const primitive of primitives) primitive.pass.dispose();
    this.tiersByLayer.clear();
    for (const impostor of this.impostorsByLayer.values())
      impostor?.pass.dispose();
    this.impostorsByLayer.clear();
    this.topByLayer.clear();
    this.baker.dispose();
  }
}

function buildTier(
  renderer: Renderer,
  layer: ScatterLayer,
  model: GltfModel,
  tier: number
): ScatterPrimitive[] {
  const cutout: CutoutShading = {
    authoredNormals: !!layer.authoredNormals,
    foliage: !!layer.foliage,
    foliageNormalMap: !!layer.foliageNormalMap,
  };

  const built: ScatterPrimitive[] = [];
  for (const root of model.roots)
    collectPrimitives(
      renderer,
      layer.name,
      layer.materialId,
      cutout,
      layer.wind ?? null,
      root,
      null,
      built
    );

  if (built.length === 0)
    throw new Error(
      `Scatter layer '${layer.name}' model '${layer.geometryId}' LOD ${tier} has no drawable primitives.`
    );

  // Every piece folds, the stalks with the blades, or they part at the surface.
  if (layer.waterCeiling !== undefined)
    for (const piece of built) piece.pass.waterCeiling = true;

  // These flags name the cutout piece, so a model with none of one has
  // quietly ignored them. The symptom is half a canopy going black, a long
  // way from whatever was actually changed.
  const asked = (Object.keys(cutout) as (keyof CutoutShading)[]).filter(
    (key) => cutout[key]
  );
  if (asked.length && !built.some((piece) => piece.pass.alphaMode === 'MASK'))
    throw new Error(
      `Scatter layer '${layer.name}' sets ${asked.join(', ')}, but model '${
        layer.geometryId
      }' LOD ${tier} has no alpha-masked primitive for it to apply to.`
    );

  return built;
}

/** The layer flags that apply to a model's alpha-masked primitives. */
interface CutoutShading {
  authoredNormals: boolean;
  foliage: boolean;
  foliageNormalMap: boolean;
}

function collectPrimitives(
  renderer: Renderer,
  layerName: string,
  materialId: string | undefined,
  cutout: CutoutShading,
  wind: ScatterWind | null,
  node: GltfNode,
  parent: Float32Array<ArrayBuffer> | null,
  out: ScatterPrimitive[]
): void {
  const nodeMatrix = composeNodeMatrix(
    node.translation,
    node.rotation,
    node.scale,
    parent,
    layerName
  );

  for (const primitive of node.primitives) {
    // The material manager holds the per-mesh pass built from the same
    // template; scatter needs its own pipeline, so the template is rebuilt
    // rather than the pass reused.
    const templateName = materialId ?? primitive.materialKey;
    const template = renderer.materialManager.standardTemplate(templateName);
    if (!template)
      throw new Error(
        materialId
          ? `Scatter layer '${layerName}' names material '${materialId}', which is not a standard material in templates/materials.json.`
          : `Scatter layer '${layerName}' primitive has no material template for '${primitive.materialKey}'.`
      );

    const pass = createStandardPass(
      renderer,
      template,
      'standard-scatter'
    ) as ScatterInstancedPass;
    // Only an imported material carries a sampler; a materials.json entry
    // leaves StandardMaterial on its default.
    const sampler = (template as { sampler?: GPUSamplerDescriptor }).sampler;
    if (sampler)
      pass.material.sampler = renderer.samplerManager.getOrCreate(
        renderer.device,
        sampler
      );

    // The cutout piece only. A tree ships bark and leaves as two materials and
    // these flags describe the leaves; a trunk's normals are its own.
    if (pass.alphaMode === 'MASK') {
      if (cutout.authoredNormals || primitive.authoredNormals)
        pass.authoredNormals = true;
      if (cutout.foliage) pass.foliage = true;
      if (cutout.foliageNormalMap) pass.foliageNormalMap = true;
    }

    // Per primitive, because the weights are: a model whose trunk ships
    // without COLOR_0 keeps the trunk rigid and sways only what was painted.
    if (wind && primitive.geometry.colors) pass.wind = wind;

    out.push({ geometry: primitive.geometry, pass, nodeMatrix });
  }

  for (const child of node.children)
    collectPrimitives(
      renderer,
      layerName,
      materialId,
      cutout,
      wind,
      child,
      nodeMatrix,
      out
    );
}
