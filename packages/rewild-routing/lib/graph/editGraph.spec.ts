import {
  addLink,
  addNode,
  checkLink,
  createGraphNode,
  insertNode,
  moveLink,
  removeLink,
  removeNode,
  setParam,
} from './editGraph';
import { branchNode, delayNode } from './flowNodes';
import { NodeLibrary } from './NodeLibrary';
import { Graph, GraphLink, NodeDefinition } from './types';

const not: NodeDefinition = {
  id: 'not',
  version: 1,
  category: 'Data',
  description: '',
  inputs: [],
  outputs: [],
  params: { value: { type: 'bool' } },
  results: { result: { type: 'bool' } },
};

const library = new NodeLibrary();
library.register(branchNode.definition);
library.register(delayNode.definition);
library.register(not);

const link = (
  fromNode: string,
  fromPin: string,
  toNode: string,
  toPin: string
): GraphLink => ({
  from: { node: fromNode, pin: fromPin },
  to: { node: toNode, pin: toPin },
});

function makeGraph(...links: GraphLink[]): Graph {
  let graph: Graph = { nodes: [], links };
  const add = (definition: NodeDefinition, name: string) => {
    graph = addNode(graph, createGraphNode(graph, definition, name));
  };
  add(branchNode.definition, 'branch');
  add(delayNode.definition, 'delay');
  add(delayNode.definition, 'delay');
  add(not, 'not');
  add(not, 'not');
  return graph;
}

describe('nodes', () => {
  it('numbers an id the graph already has', () => {
    expect(makeGraph().nodes.map((node) => node.id)).toEqual([
      'branch',
      'delay',
      'delay-2',
      'not',
      'not-2',
    ]);
  });

  it('removes a node with its links', () => {
    const kept = link('branch', 'true', 'delay-2', 'start');
    const graph = makeGraph(
      link('branch', 'true', 'delay', 'start'),
      kept,
      link('delay', 'finished', 'branch', 'start')
    );
    const changed = removeNode(graph, 'delay');
    expect(changed.nodes).toHaveLength(4);
    expect(changed.links).toEqual([kept]);
    expect(graph.links).toHaveLength(3);
  });
});

describe('insertNode', () => {
  const start = { node: 'branch', pin: 'true', end: 'from' as const };
  const a = link('branch', 'true', 'delay', 'start');
  const b = link('branch', 'true', 'delay-2', 'start');
  const other = link('branch', 'false', 'delay', 'cancel');

  const insert = (
    graph: Graph,
    definition: NodeDefinition,
    takes: GraphLink[] = []
  ) =>
    insertNode(
      graph,
      createGraphNode(graph, definition, 'new'),
      { pin: start, takes },
      library
    );

  it('links the new node after the others', () => {
    const { graph } = insert(makeGraph(a), delayNode.definition);
    expect(graph.links).toEqual([a, link('branch', 'true', 'new', 'start')]);
  });

  it('goes in the middle of the links it takes, and keeps their order', () => {
    const graph = makeGraph(a, other, b);
    expect(insert(graph, delayNode.definition, [a, b]).graph.links).toEqual([
      link('branch', 'true', 'new', 'start'),
      link('new', 'finished', 'delay', 'start'),
      link('new', 'finished', 'delay-2', 'start'),
      other,
    ]);
    expect(insert(graph, delayNode.definition, [a]).graph.links).toEqual([
      link('branch', 'true', 'new', 'start'),
      link('new', 'finished', 'delay', 'start'),
      other,
      b,
    ]);
  });

  it('leaves the links when the new node has no output for them', () => {
    const end = {
      ...delayNode.definition,
      id: 'end',
      outputs: [],
      results: {},
    };
    library.register(end);
    expect(insert(makeGraph(a), end, [a]).graph.links).toEqual([
      a,
      link('branch', 'true', 'new', 'start'),
    ]);
  });

  it('links a node before an input', () => {
    const graph = makeGraph();
    const at = {
      pin: { node: 'delay', pin: 'start', end: 'to' as const },
      takes: [],
    };
    const node = createGraphNode(graph, branchNode.definition, 'new');
    expect(insertNode(graph, node, at, library).graph.links).toEqual([
      link('new', 'true', 'delay', 'start'),
    ]);
  });

  it('adds a node that cannot be linked on its own', () => {
    const { graph, isLinked } = insert(makeGraph(a), not, [a]);
    expect(isLinked).toBe(false);
    expect(graph.nodes).toHaveLength(6);
    expect(graph.links).toEqual([a]);
  });
});

describe('setParam', () => {
  const secondsOf = (graph: Graph) => graph.nodes[1].params.seconds;

  it('sets a value within the limits of the param', () => {
    const graph = makeGraph();
    expect(secondsOf(setParam(graph, 'delay', 'seconds', 3, library))).toBe(3);
    expect(secondsOf(setParam(graph, 'delay', 'seconds', -3, library))).toBe(0);
    expect(secondsOf(graph)).toBeUndefined();
  });

  it('changes nothing for the same value, a wrong type or an unknown param', () => {
    const graph = makeGraph();
    expect(setParam(graph, 'delay', 'seconds', 1, library)).toBe(graph);
    expect(setParam(graph, 'delay', 'seconds', 'x', library)).toBe(graph);
    expect(setParam(graph, 'delay', 'nope', 1, library)).toBe(graph);
  });
});

describe('addLink', () => {
  it('adds a link after the others', () => {
    const first = link('branch', 'true', 'delay', 'start');
    const second = link('branch', 'true', 'delay-2', 'start');
    expect(addLink(makeGraph(first), second, library).links).toEqual([
      first,
      second,
    ]);
  });

  it('replaces the link of a param', () => {
    const next = link('not-2', 'result', 'branch', 'condition');
    const graph = makeGraph(link('not', 'result', 'branch', 'condition'));
    expect(addLink(graph, next, library).links).toEqual([next]);
  });

  it.each([
    ['kind-mismatch', link('branch', 'true', 'delay', 'seconds')],
    ['type-mismatch', link('delay', 'remaining', 'branch', 'condition')],
    ['duplicate-link', link('branch', 'true', 'delay', 'start')],
    ['duplicate-link', link('not', 'result', 'not-2', 'value')],
    ['data-loop', link('not-2', 'result', 'not', 'value')],
    ['unknown-node', link('gone', 'true', 'delay', 'start')],
  ])('refuses a link with %s', (reason, added) => {
    const graph = makeGraph(
      link('branch', 'true', 'delay', 'start'),
      link('not', 'result', 'not-2', 'value')
    );
    expect(checkLink(graph, added, library)?.reason).toBe(reason);
    expect(addLink(graph, added, library)).toBe(graph);
  });

  it('refuses a link to a node the library does not have', () => {
    const graph = makeGraph();
    graph.nodes[1] = { ...graph.nodes[1], definitionId: 'gone' };
    const added = link('branch', 'true', 'delay', 'start');
    expect(addLink(graph, added, library)).toBe(graph);
  });
});

describe('link order', () => {
  const a = link('branch', 'true', 'delay', 'start');
  const other = link('branch', 'false', 'delay', 'cancel');
  const b = link('branch', 'true', 'delay-2', 'start');

  it('moves a link among those of the same output', () => {
    const graph = makeGraph(a, other, b);
    expect(moveLink(graph, 0, 1).links).toEqual([b, other, a]);
    expect(moveLink(graph, 2, -1).links).toEqual([b, other, a]);
  });

  it('leaves the first and last links where they are', () => {
    const graph = makeGraph(a, other, b);
    expect(moveLink(graph, 0, -1)).toBe(graph);
    expect(moveLink(graph, 2, 1)).toBe(graph);
    expect(moveLink(graph, 1, 1)).toBe(graph);
  });

  it('removes a link', () => {
    expect(removeLink(makeGraph(a, other, b), 1).links).toEqual([a, b]);
  });
});
