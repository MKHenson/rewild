import { IContainer, ILevel } from 'models';
import { Graph, GraphLink, GraphNode, migrateGraph } from 'rewild-routing';
import { CONTAINER, LEVEL_START, nodeLibrary } from './gameNodes';

type StartupContainer = Pick<IContainer, 'id' | 'activeOnStartup'>;

/** A level's graph, or one made from its containers when it has none saved. */
export function getLevelGraph(
  level: Pick<ILevel, 'graph' | 'sceneGraph'>
): Graph {
  return level.graph
    ? migrateGraph(level.graph, nodeLibrary)
    : createLevelGraph(level.sceneGraph?.containers ?? []);
}

/** A graph that enters the startup containers when the level starts. */
export function createLevelGraph(containers: StartupContainer[]): Graph {
  return syncLevelGraph({ nodes: [], links: [] }, containers);
}

/**
 * Matches a graph to its level's containers, and returns the result. Each
 * container gets a node, and the nodes of deleted containers go.
 * `activeOnStartup` adds or removes the link from the level's start to the
 * container. Every other node and link stays.
 */
export function syncLevelGraph(
  graph: Graph,
  containers: StartupContainer[]
): Graph {
  const ids = new Set(containers.map((container) => container.id));
  const nodes = graph.nodes.filter((node) => {
    const container = containerOf(node);
    return container === null || ids.has(container);
  });

  let start = nodes.find((node) => node.definitionId === LEVEL_START);
  if (!start) {
    start = createNode(nodes, 'start', LEVEL_START);
    nodes.unshift(start);
  }

  const kept = new Set(nodes.map((node) => node.id));
  let links = graph.links.filter(
    ({ from, to }) => kept.has(from.node) && kept.has(to.node)
  );

  for (const { id, activeOnStartup } of containers) {
    let own = nodes.filter((node) => containerOf(node) === id);
    if (!own.length) {
      own = [createNode(nodes, id, CONTAINER, { container: id })];
      nodes.push(own[0]);
    }

    const isStartLink = ({ from, to }: GraphLink) =>
      from.node === start!.id &&
      from.pin === 'start' &&
      to.pin === 'Enter' &&
      own.some((node) => node.id === to.node);

    if (!activeOnStartup) links = links.filter((link) => !isStartLink(link));
    else if (!links.some(isStartLink))
      links.push({
        from: { node: start.id, pin: 'start' },
        to: { node: own[0].id, pin: 'Enter' },
      });
  }

  return { ...graph, nodes, links };
}

function containerOf(node: GraphNode): string | null {
  return node.definitionId === CONTAINER
    ? (node.params.container as string | null) ?? null
    : null;
}

function createNode(
  nodes: GraphNode[],
  name: string,
  definitionId: string,
  params: GraphNode['params'] = {}
): GraphNode {
  let id = name;
  for (let i = 2; nodes.some((node) => node.id === id); i++)
    id = `${name}-${i}`;
  const { version } = nodeLibrary.get(definitionId)!;
  return { id, definitionId, version, params };
}
