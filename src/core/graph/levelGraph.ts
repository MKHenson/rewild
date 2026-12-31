import { IContainer, ILevel } from 'models';
import {
  addLink,
  addNode,
  createGraphNode,
  Graph,
  GraphNode,
  migrateGraph,
  removeNode,
} from 'rewild-routing';
import { CONTAINER, LEVEL_START, nodeLibrary } from './gameNodes';

/** A level's graph, or one made from its containers when it has none saved. */
export function getLevelGraph(
  level: Pick<ILevel, 'graph' | 'sceneGraph'>
): Graph {
  return level.graph
    ? migrateGraph(level.graph, nodeLibrary)
    : createLevelGraph(level.sceneGraph?.containers ?? []);
}

/** A graph that enters every container when the level starts. */
export function createLevelGraph(containers: Pick<IContainer, 'id'>[]): Graph {
  return containers.reduce(
    (graph, { id }) => addContainer(graph, id),
    withStart({ nodes: [], links: [] })
  );
}

/** Adds a node for a container, linked from the level's start. */
export function addContainer(graph: Graph, id: string): Graph {
  const node = createGraphNode(graph, nodeLibrary.get(CONTAINER)!, id, {
    container: id,
  });
  const started = withStart(addNode(graph, node));
  const start = started.nodes.find(isStart)!;
  return addLink(
    started,
    {
      from: { node: start.id, pin: 'start' },
      to: { node: node.id, pin: 'Enter' },
    },
    nodeLibrary
  );
}

/** Removes every node of a container, with their links. */
export function removeContainer(graph: Graph, id: string): Graph {
  return graph.nodes
    .filter((node) => isNodeOf(node, id))
    .reduce((result, node) => removeNode(result, node.id), graph);
}

function withStart(graph: Graph): Graph {
  if (graph.nodes.some(isStart)) return graph;
  const start = createGraphNode(graph, nodeLibrary.get(LEVEL_START)!, 'start');
  return { ...graph, nodes: [start, ...graph.nodes] };
}

function isStart(node: GraphNode): boolean {
  return node.definitionId === LEVEL_START;
}

function isNodeOf(node: GraphNode, container: string): boolean {
  return node.definitionId === CONTAINER && node.params.container === container;
}
