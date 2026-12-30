import { NodeLibrary } from './NodeLibrary';
import { Graph, GraphLink, GraphNode, PinSignature } from './types';
import { splitUnusableNodes, validateGraph } from './validateGraph';

const library = new NodeLibrary();

function register(id: string, pins: Partial<PinSignature>): void {
  library.register({
    id,
    version: 1,
    category: 'Test',
    description: '',
    inputs: [],
    outputs: [],
    params: {},
    results: {},
    ...pins,
  });
}

register('move', {
  inputs: ['start'],
  outputs: ['finished'],
  params: {
    target: { type: 'asset' },
    seconds: { type: 'number', default: 2, min: 0 },
  },
  results: { progress: { type: 'number' } },
});
register('add', {
  params: { a: { type: 'number' }, b: { type: 'number' } },
  results: { sum: { type: 'number' } },
});

function node(id: string, definitionId: string, params = {}): GraphNode {
  return { id, definitionId, version: 1, params };
}

function link(from: string, to: string): GraphLink {
  const [fromNode, fromPin] = from.split('.');
  const [toNode, toPin] = to.split('.');
  return {
    from: { node: fromNode, pin: fromPin },
    to: { node: toNode, pin: toPin },
  };
}

function check(nodes: GraphNode[], links: GraphLink[] = []) {
  const graph: Graph = { nodes, links };
  return validateGraph(graph, library).map(({ message, ...issue }) => issue);
}

describe('validateGraph', () => {
  const moves = [node('m1', 'move', { target: 'door' }), node('m2', 'move')];

  it('accepts triggers, data, fan-out and trigger loops', () => {
    const nodes = [...moves, node('m3', 'move'), node('sum', 'add')];
    expect(
      check(nodes, [
        link('m1.finished', 'm2.start'),
        link('m1.finished', 'm3.start'),
        link('m2.finished', 'm1.start'),
        link('m1.progress', 'sum.a'),
        link('sum.sum', 'm2.seconds'),
        link('sum.sum', 'm3.seconds'),
      ])
    ).toEqual([]);
  });

  it('reports bad nodes', () => {
    expect(
      check([
        node('a', 'missing'),
        { ...node('b', 'move'), version: 2 },
        node('c', 'move', { seconds: -1, toString: 'x' }),
        node('c', 'move'),
      ])
    ).toEqual([
      { reason: 'unknown-definition', node: 'a' },
      { reason: 'wrong-version', node: 'b' },
      { reason: 'invalid-value', node: 'c', pin: 'seconds' },
      { reason: 'unknown-pin', node: 'c', pin: 'toString' },
      { reason: 'duplicate-node', node: 'c' },
    ]);
  });

  it.each<[string, GraphLink[], object]>([
    [
      'a missing node',
      [link('m1.finished', 'gone.start')],
      { reason: 'unknown-node', node: 'gone', pin: 'start', link: 0 },
    ],
    [
      'a missing pin',
      [link('m1.start', 'm2.start')],
      { reason: 'unknown-pin', node: 'm1', pin: 'start', link: 0 },
    ],
    [
      'a trigger linked to data',
      [link('m1.finished', 'm2.seconds')],
      { reason: 'kind-mismatch', node: 'm2', pin: 'seconds', link: 0 },
    ],
    [
      'types that do not convert',
      [link('m1.progress', 'm2.target')],
      { reason: 'type-mismatch', node: 'm2', pin: 'target', link: 0 },
    ],
    [
      'a repeated link',
      [link('m1.finished', 'm2.start'), link('m1.finished', 'm2.start')],
      { reason: 'duplicate-link', node: 'm2', pin: 'start', link: 1 },
    ],
    [
      'a param with two links',
      [link('m1.progress', 'm2.seconds'), link('m2.progress', 'm2.seconds')],
      { reason: 'param-already-linked', node: 'm2', pin: 'seconds', link: 1 },
    ],
  ])('reports %s', (_, links, issue) => {
    expect(check(moves, links)).toEqual([issue]);
  });

  it('reports a loop of nodes without triggers', () => {
    const issues = check(
      [node('x', 'add'), node('y', 'add')],
      [link('x.sum', 'y.a'), link('y.sum', 'x.a')]
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].reason).toBe('data-loop');
  });

  it('allows a data loop through a node with triggers', () => {
    expect(
      check(
        [node('m', 'move'), node('x', 'add')],
        [link('m.progress', 'x.a'), link('x.sum', 'm.seconds')]
      )
    ).toEqual([]);
  });
});

describe('splitUnusableNodes', () => {
  const node = (id: string, definitionId = 'move', version = 1): GraphNode => ({
    id,
    definitionId,
    version,
    params: {},
  });
  const link = (from: string, to: string): GraphLink => ({
    from: { node: from, pin: 'finished' },
    to: { node: to, pin: 'start' },
  });

  it('takes out unknown nodes and their links, and keeps the rest', () => {
    const saved: Graph = {
      nodes: [node('a'), node('b', 'gone'), node('c', 'move', 9), node('d')],
      links: [link('a', 'b'), link('a', 'd'), link('c', 'd')],
    };
    const { graph, unusable } = splitUnusableNodes(saved, library);
    expect(unusable.map(({ id }) => id)).toEqual(['b', 'c']);
    expect(graph.nodes.map(({ id }) => id)).toEqual(['a', 'd']);
    expect(graph.links).toEqual([link('a', 'd')]);
    expect(validateGraph(graph, library)).toEqual([]);
  });

  it('gives back the same graph when every node is usable', () => {
    const saved: Graph = { nodes: [node('a')], links: [] };
    expect(splitUnusableNodes(saved, library).graph).toBe(saved);
  });
});
