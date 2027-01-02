import { NodeLookup } from './NodeLibrary';
import {
  Graph,
  GraphLink,
  GraphNode,
  NodeDefinition,
  PinRef,
  PinValue,
} from './types';
import { GraphIssue, validateGraph } from './validateGraph';
import { clampValue, defaultValue, isValidValue } from './values';

/** A pin, and which end of a link it can be. */
export interface PinEnd extends PinRef {
  end: 'from' | 'to';
}

/** Where a new node joins a graph. */
export interface InsertPoint {
  /** The pin the new node is linked to. */
  pin: PinEnd;
  /** Links of that pin which the new node goes in the middle of. */
  takes: GraphLink[];
}

// Edits return a new graph and leave the given one as it is. An edit that
// changes nothing, or is not allowed, returns the given graph.

/** Makes a node whose id is `name`, numbered when the graph already has it. */
export function createGraphNode(
  graph: Graph,
  definition: NodeDefinition,
  name: string,
  params: GraphNode['params'] = {}
): GraphNode {
  let id = name;
  for (let i = 2; graph.nodes.some((node) => node.id === id); i++)
    id = `${name}-${i}`;
  return {
    id,
    definitionId: definition.id,
    version: definition.version,
    params,
  };
}

export function addNode(graph: Graph, node: GraphNode): Graph {
  return { ...graph, nodes: [...graph.nodes, node] };
}

/**
 * Adds a node, linked at `at` by the first of its pins that fits. The links in
 * `at.takes` then leave from the new node. They stay where they are when it has
 * no pin that can take them all.
 */
export function insertNode(
  graph: Graph,
  node: GraphNode,
  at: InsertPoint | null,
  library: NodeLookup
): { graph: Graph; isLinked: boolean } {
  const added = addNode(graph, node);
  const definition = library.definitionOf(node, added);
  if (!at || !definition) return { graph: added, isLinked: false };

  const { inputs, outputs, params, results } = definition;
  const pinsAt = (end: PinEnd['end']): PinEnd[] =>
    (end === 'to'
      ? [...inputs, ...Object.keys(params)]
      : [...outputs, ...Object.keys(results)]
    ).map((pin) => ({ node: node.id, pin, end }));

  const link = pinsAt(at.pin.end === 'from' ? 'to' : 'from')
    .map((pin) => makeLink(at.pin, pin))
    .find((candidate) => !checkLink(added, candidate, library));
  if (!link) return { graph: added, isLinked: false };

  const { takes } = at;
  const rest = {
    ...added,
    links: added.links.filter((other) => !takes.includes(other)),
  };
  const moved = pinsAt('from')
    .map(({ pin }) =>
      takes.map(({ to }) => ({ from: { node: node.id, pin }, to }))
    )
    .find((links) =>
      links.every((moving) => !checkLink(rest, moving, library))
    );
  if (!takes.length || !moved)
    return { graph: addLink(added, link, library), isLinked: true };

  const links = added.links.flatMap((other) =>
    other === takes[0] ? [link, ...moved] : takes.includes(other) ? [] : [other]
  );
  return { graph: { ...added, links }, isLinked: true };
}

/** Removes a node and its links. */
export function removeNode(graph: Graph, id: string): Graph {
  if (!graph.nodes.some((node) => node.id === id)) return graph;
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => node.id !== id),
    links: graph.links.filter(
      ({ from, to }) => from.node !== id && to.node !== id
    ),
  };
}

/** The value set on a node's param, or the param's default. */
export function getParam(
  node: GraphNode,
  name: string,
  definition: NodeDefinition
): PinValue {
  return name in node.params
    ? node.params[name]
    : defaultValue(definition.params[name]);
}

/**
 * Sets a param, within its limits. A node that comes to stand for another graph
 * loses what does not fit its new pins.
 */
export function setParam(
  graph: Graph,
  nodeId: string,
  name: string,
  value: PinValue,
  library: NodeLookup
): Graph {
  const node = graph.nodes.find(({ id }) => id === nodeId);
  const definition = node && library.definitionOf(node, graph);
  const param = definition?.params[name];
  if (!node || !definition || !param) return graph;

  const clamped = clampValue(value, param);
  if (
    !isValidValue(clamped, param) ||
    JSON.stringify(clamped) === JSON.stringify(getParam(node, name, definition))
  )
    return graph;

  const changed = { ...node, params: { ...node.params, [name]: clamped } };
  const next = replaceNode(graph, changed);
  return library.subgraphOf(node) === library.subgraphOf(changed)
    ? next
    : repairNode(next, nodeId, library);
}

/** Removes the param values and links of a node that do not fit its pins. */
export function repairNode(
  graph: Graph,
  nodeId: string,
  library: NodeLookup
): Graph {
  const node = graph.nodes.find(({ id }) => id === nodeId);
  const definition = node && library.definitionOf(node, graph);
  if (!node || !definition) return graph;

  const values = Object.entries(node.params);
  const kept = values.filter(
    ([name, value]) =>
      Object.prototype.hasOwnProperty.call(definition.params, name) &&
      isValidValue(value, definition.params[name])
  );
  const next =
    kept.length < values.length
      ? replaceNode(graph, { ...node, params: Object.fromEntries(kept) })
      : graph;

  const broken = new Set(
    validateGraph(next, library).map((issue) => issue.link)
  );
  const links = next.links.filter(
    ({ from, to }, i) =>
      !broken.has(i) || (from.node !== nodeId && to.node !== nodeId)
  );
  return links.length < next.links.length ? { ...next, links } : next;
}

/** Gives a node's pin a new name, in its links and its param values. */
export function renamePin(
  graph: Graph,
  { node: nodeId, pin, end }: PinEnd,
  name: string
): Graph {
  const rename = (ref: PinRef) =>
    ref.node === nodeId && ref.pin === pin ? { ...ref, pin: name } : ref;
  const node = graph.nodes.find(({ id }) => id === nodeId);
  const next =
    end === 'to' && node && pin in node.params
      ? replaceNode(graph, {
          ...node,
          params: Object.fromEntries(
            Object.entries(node.params).map(([key, value]) => [
              key === pin ? name : key,
              value,
            ])
          ),
        })
      : graph;
  return {
    ...next,
    links: next.links.map((link) => ({ ...link, [end]: rename(link[end]) })),
  };
}

/** Why `link` cannot be added, or null when it can. */
export function checkLink(
  graph: Graph,
  link: GraphLink,
  library: NodeLookup
): GraphIssue | null {
  const next = withLink(graph, link, library);
  const added = next.links.length - 1;
  const ends = [link.from.node, link.to.node];
  return (
    validateGraph(next, library).find(
      (issue) =>
        issue.link === added ||
        issue.reason === 'data-loop' ||
        ((issue.reason === 'unknown-definition' ||
          issue.reason === 'wrong-version') &&
          ends.includes(issue.node))
    ) ?? null
  );
}

/** Adds a link after the others. It takes the place of a param's link. */
export function addLink(
  graph: Graph,
  link: GraphLink,
  library: NodeLookup
): Graph {
  return checkLink(graph, link, library)
    ? graph
    : withLink(graph, link, library);
}

/** Removes the link at `index` in the graph's list. */
export function removeLink(graph: Graph, index: number): Graph {
  if (!graph.links[index]) return graph;
  return { ...graph, links: graph.links.filter((_, i) => i !== index) };
}

/**
 * Makes the link at `index` fire one place earlier or later among the links of
 * its output.
 */
export function moveLink(graph: Graph, index: number, by: -1 | 1): Graph {
  const link = graph.links[index];
  if (!link) return graph;

  let other = index + by;
  while (graph.links[other] && !isSamePin(graph.links[other].from, link.from))
    other += by;
  if (!graph.links[other]) return graph;

  const links = graph.links.slice();
  links[index] = links[other];
  links[other] = link;
  return { ...graph, links };
}

/** The link that joins two pins, given in either order. */
export function makeLink(a: PinEnd, b: PinEnd): GraphLink {
  const [from, to] = a.end === 'from' ? [a, b] : [b, a];
  return {
    from: { node: from.node, pin: from.pin },
    to: { node: to.node, pin: to.pin },
  };
}

export function isSamePin(a: PinRef, b: PinRef): boolean {
  return a.node === b.node && a.pin === b.pin;
}

function replaceNode(graph: Graph, node: GraphNode): Graph {
  return {
    ...graph,
    nodes: graph.nodes.map((other) => (other.id === node.id ? node : other)),
  };
}

function withLink(graph: Graph, link: GraphLink, library: NodeLookup): Graph {
  const { to } = link;
  const target = graph.nodes.find((node) => node.id === to.node);
  const isParam =
    !!target && !!library.definitionOf(target, graph)?.params[to.pin];
  const isReplaced = (other: GraphLink) =>
    isParam && isSamePin(other.to, to) && !isSamePin(other.from, link.from);
  return {
    ...graph,
    links: [...graph.links.filter((other) => !isReplaced(other)), link],
  };
}
