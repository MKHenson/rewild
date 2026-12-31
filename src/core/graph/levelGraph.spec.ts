import { Graph, validateGraph } from 'rewild-routing';
import { emptySceneGraph } from '../../test-utils';
import { nodeLibrary } from './gameNodes';
import {
  addContainer,
  createLevelGraph,
  getLevelGraph,
  removeContainer,
} from './levelGraph';

const a = { id: 'a' };
const b = { id: 'b' };
const c = { id: 'c' };

const started = (graph: Graph) =>
  graph.links
    .filter((link) => link.from.node === 'start')
    .map((link) => link.to.node);

describe('createLevelGraph', () => {
  it('gives every container a node, linked from the start', () => {
    const graph = createLevelGraph([a, b, c]);
    expect(graph.nodes.map((node) => node.id)).toEqual([
      'start',
      'a',
      'b',
      'c',
    ]);
    expect(started(graph)).toEqual(['a', 'b', 'c']);
    expect(validateGraph(graph, nodeLibrary)).toEqual([]);
  });

  it('gives a level without containers a start', () => {
    expect(createLevelGraph([]).nodes.map((node) => node.id)).toEqual([
      'start',
    ]);
  });
});

describe('addContainer', () => {
  it('gives a container a free node id', () => {
    const graph = createLevelGraph([a]);
    graph.nodes[1].params.container = 'c';
    const changed = addContainer(graph, 'a');
    expect(changed.nodes.map((node) => node.id)).toEqual(['start', 'a', 'a-2']);
    expect(changed.nodes[2].params.container).toBe('a');
    expect(started(changed)).toEqual(['a', 'a-2']);
  });

  it('gives the graph a start when it has none', () => {
    const changed = addContainer({ nodes: [], links: [] }, 'a');
    expect(started(changed)).toEqual(['a']);
  });
});

describe('removeContainer', () => {
  it('drops the nodes and links of the container only', () => {
    const graph = createLevelGraph([a, b, c]);
    graph.links.push({
      from: { node: 'a', pin: 'Exit' },
      to: { node: 'b', pin: 'Enter' },
    });
    const changed = removeContainer(graph, 'a');
    expect(changed.nodes.map((node) => node.id)).toEqual(['start', 'b', 'c']);
    expect(started(changed)).toEqual(['b', 'c']);
    expect(changed.links).toHaveLength(2);
  });
});

describe('getLevelGraph', () => {
  const sceneGraph = {
    ...emptySceneGraph(),
    containers: [a as never],
  };

  it('makes a graph for a level saved without one', () => {
    const expected = createLevelGraph([a]);
    expect(getLevelGraph({ sceneGraph })).toEqual(expected);
    expect(getLevelGraph({ sceneGraph, graph: null })).toEqual(expected);
  });

  it('uses the saved graph when there is one', () => {
    const graph = createLevelGraph([]);
    expect(getLevelGraph({ sceneGraph, graph })).toEqual(graph);
  });
});
