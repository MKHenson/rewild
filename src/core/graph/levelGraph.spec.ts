import { Graph, validateGraph } from 'rewild-routing';
import { emptySceneGraph } from '../../test-utils';
import { nodeLibrary } from './gameNodes';
import { createLevelGraph, getLevelGraph, syncLevelGraph } from './levelGraph';

const a = { id: 'a', activeOnStartup: true };
const b = { id: 'b', activeOnStartup: false };
const c = { id: 'c', activeOnStartup: true };

const started = (graph: Graph) =>
  graph.links
    .filter((link) => link.from.node === 'start')
    .map((link) => link.to.node);

describe('createLevelGraph', () => {
  it('gives every container a node and links those active on startup', () => {
    const graph = createLevelGraph([a, b, c]);
    expect(graph.nodes.map((node) => node.id)).toEqual([
      'start',
      'a',
      'b',
      'c',
    ]);
    expect(started(graph)).toEqual(['a', 'c']);
    expect(validateGraph(graph, nodeLibrary)).toEqual([]);
  });

  it('gives a level without containers a start', () => {
    expect(createLevelGraph([]).nodes.map((node) => node.id)).toEqual([
      'start',
    ]);
  });
});

describe('syncLevelGraph', () => {
  it('changes nothing when the containers are the same', () => {
    const graph = createLevelGraph([a, b, c]);
    expect(syncLevelGraph(graph, [a, b, c])).toEqual(graph);
  });

  it('follows a container that is switched on or off', () => {
    const graph = createLevelGraph([a, b]);
    const changed = syncLevelGraph(graph, [
      { ...a, activeOnStartup: false },
      { ...b, activeOnStartup: true },
    ]);
    expect(started(changed)).toEqual(['b']);
    expect(started(graph)).toEqual(['a']);
  });

  it('drops the nodes and links of a deleted container', () => {
    const graph = createLevelGraph([a, b, c]);
    graph.links.push({
      from: { node: 'a', pin: 'Exit' },
      to: { node: 'b', pin: 'Enter' },
    });
    const changed = syncLevelGraph(graph, [b, c]);
    expect(changed.nodes.map((node) => node.id)).toEqual(['start', 'b', 'c']);
    expect(changed.links).toHaveLength(1);
  });

  it('keeps links that are not from the level start', () => {
    const graph = createLevelGraph([a, b]);
    const link = {
      from: { node: 'a', pin: 'Exit' },
      to: { node: 'b', pin: 'Enter' },
    };
    graph.links.push(link);
    expect(syncLevelGraph(graph, [a, b]).links).toContainEqual(link);
  });

  it('gives a new container a free node id', () => {
    const graph = createLevelGraph([a]);
    graph.nodes[1].params.container = 'c';
    const changed = syncLevelGraph(graph, [a, c]);
    expect(changed.nodes.map((node) => node.id)).toEqual(['start', 'a', 'a-2']);
    expect(changed.nodes[2].params.container).toBe('a');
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

  it('uses the saved graph over the startup flags', () => {
    const graph = createLevelGraph([]);
    expect(getLevelGraph({ sceneGraph, graph })).toEqual(graph);
  });
});
