import { IOption, IResource } from 'models';
import {
  Graph,
  GraphNode,
  NodeDefinition,
  ParamDefinition,
  PinRef,
  PinValue,
} from 'rewild-routing';
import { traverseTree } from 'rewild-ui';
import { containerOf } from 'src/core/graph/LevelLibrary';
import { graphStore } from '../stores/GraphStore';
import { levelsStore } from '../stores/LevelsStore';
import { sceneGraphStore } from '../stores/SceneGraphStore';

/** A node type's name: `rewild.level-start` is "Level start". */
export function definitionLabel(definitionId: string): string {
  const words = definitionId.replace(/^rewild\./, '').replace(/[.-]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** True for a node type that starts a chain when something happens in the game. */
export function isEvent({ category }: NodeDefinition): boolean {
  return category === 'Events';
}

/**
 * The name of each node, by id. A container's node is named after it. Nodes
 * that would share a name are numbered.
 */
export function nodeLabels(graph: Graph): Map<string, string> {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const node of graph.nodes) {
    const label = containerName(node) ?? definitionLabel(node.definitionId);
    const count = (counts.get(label) ?? 0) + 1;
    counts.set(label, count);
    labels.set(node.id, count > 1 ? `${label} ${count}` : label);
  }
  return labels;
}

export function pinLabel(labels: Map<string, string>, pin: PinRef): string {
  return `${labels.get(pin.node) ?? pin.node} ▸ ${pin.pin}`;
}

/** The assets or containers a param of the open graph can name, or null for any other type. */
export function referenceOptions(param: ParamDefinition): IOption[] | null {
  if (param.type !== 'asset' && param.type !== 'container') return null;

  const { reach } = graphStore;
  const options: IOption[] = [];
  traverseTree(sceneGraphStore.nodes, (node, parent) => {
    const resource = node.resource as IResource | undefined;
    if (!resource) return false;
    const { id, name, type } = resource;
    if (param.type === 'container') {
      if (type === 'container' && graphStore.canHold(id))
        options.push({ value: id, label: name });
    } else if (
      parent?.resource &&
      reach.has(parent.resource.id) &&
      (!param.assetType || param.assetType === type)
    )
      options.push({ value: id, label: `${name} (${parent.resource.name})` });
    return false;
  });
  return options;
}

/** A param's value as short text. */
export function valueLabel(value: PinValue, param: ParamDefinition): string {
  if (value === null || value === '') return 'None';
  if (param.type === 'asset' || param.type === 'container')
    return (
      sceneGraphStore.findNodeById(value as string)?.resource?.name ?? 'Missing'
    );
  if (param.type === 'level')
    return levelsStore.levels.find(({ id }) => id === value)?.name ?? 'Missing';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/** What a param last read in the running game, as short text. */
export function lastReadLabel(
  value: PinValue | undefined,
  param: ParamDefinition
): string {
  return value === undefined
    ? 'Not read yet'
    : `Last read: ${valueLabel(rounded(value), param)}`;
}

function rounded(value: PinValue): PinValue {
  if (Array.isArray(value)) return value.map(rounded);
  return typeof value === 'number' ? Number(value.toFixed(3)) : value;
}

function containerName(node: GraphNode): string | null {
  const id = containerOf(node);
  return id && (sceneGraphStore.findNodeById(id)?.resource?.name ?? null);
}
