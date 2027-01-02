import {
  Graph,
  GraphNode,
  NodeDefinition,
  NodeLookup,
  signatureOf,
} from 'rewild-routing';
import { CONTAINER, CONTAINER_PARAM, nodeLibrary } from './gameNodes';

/** The id of the container that a node stands for, or null for any other node. */
export function containerOf(node: GraphNode): string | null {
  if (node.definitionId !== CONTAINER) return null;
  return (node.params[CONTAINER_PARAM] as string | null | undefined) ?? null;
}

/** `nodeLibrary` for one level, where container nodes show their pins. */
export class LevelLibrary implements NodeLookup {
  /** `findGraph` gives a container's graph, or null when there is none. */
  constructor(private findGraph: (container: string) => Graph | null) {}

  get(id: string) {
    return nodeLibrary.get(id);
  }

  getMigrations(id: string) {
    return nodeLibrary.getMigrations(id);
  }

  definitionOf(node: GraphNode, graph: Graph): NodeDefinition | null {
    const definition = nodeLibrary.definitionOf(node, graph);
    const container = containerOf(node);
    const inner = container !== null && this.findGraph(container);
    if (!definition || !inner) return definition;
    const { inputs, outputs, params, results } = signatureOf(inner);
    return {
      ...definition,
      inputs,
      outputs,
      params: { ...definition.params, ...params },
      results,
    };
  }

  subgraphOf(node: GraphNode): string | null {
    return containerOf(node);
  }
}
