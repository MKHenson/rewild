import { IContainer, ILevel } from 'models';
import {
  addLink,
  addNode,
  createGraphNode,
  createSubgraph,
  Graph,
  GraphNode,
  migrateGraph,
  removeNode,
} from 'rewild-routing';
import {
  CONTAINER,
  CONTAINER_PARAM,
  LEVEL_START,
  nodeLibrary,
} from './gameNodes';
import { containerOf } from './LevelLibrary';

/** A level's graph, or one made from its containers when it has none saved. */
export function getLevelGraph(
  level: Pick<ILevel, 'graph' | 'sceneGraph'>
): Graph {
  return level.graph
    ? migrateGraph(level.graph, nodeLibrary)
    : createLevelGraph(level.sceneGraph?.containers ?? []);
}

/** A container's graph, or an empty one when it has none saved. */
export function getContainerGraph({ graph }: Pick<IContainer, 'graph'>): Graph {
  return graph ? migrateGraph(graph, nodeLibrary) : createSubgraph();
}

/** The graph of every container of a level, by the container's id. */
export function getContainerGraphs(
  containers: Pick<IContainer, 'id' | 'graph'>[]
): Map<string, Graph> {
  return new Map(
    containers.map((container) => [container.id, getContainerGraph(container)])
  );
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
    [CONTAINER_PARAM]: id,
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
    .filter((node) => containerOf(node) === id)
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
