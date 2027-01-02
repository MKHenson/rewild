import { createSubgraph, Graph, MAIN_GRAPH } from 'rewild-routing';
import { findReach, isInside } from './containerTree';
import { addContainer, createLevelGraph } from './levelGraph';

/** A container's graph that holds others. */
const holding = (...ids: string[]): Graph =>
  ids.reduce((graph, id) => addContainer(graph, id), createSubgraph());

const reachOf = (graphs: Map<string, Graph>, id: string) =>
  Array.from(findReach(graphs).get(id)!).sort();

describe('findReach', () => {
  it('reaches a container and those around it, and no others', () => {
    const graphs = new Map([
      [MAIN_GRAPH, createLevelGraph([{ id: 'a' }, { id: 'other' }])],
      ['a', holding('b')],
      ['b', holding('c')],
      ['c', holding()],
      ['other', holding()],
    ]);
    expect(reachOf(graphs, MAIN_GRAPH)).toEqual([]);
    expect(reachOf(graphs, 'a')).toEqual(['a']);
    expect(reachOf(graphs, 'c')).toEqual(['a', 'b', 'c']);
    expect(reachOf(graphs, 'other')).toEqual(['other']);
  });

  it('reaches only what all the graphs holding a container share', () => {
    const graphs = new Map([
      [MAIN_GRAPH, createLevelGraph([{ id: 'a' }])],
      ['a', holding('b', 'c')],
      ['b', holding('shared')],
      ['c', holding('shared')],
      ['shared', holding()],
    ]);
    expect(reachOf(graphs, 'shared')).toEqual(['a', 'shared']);
  });

  it('ends for containers inside each other', () => {
    const graphs = new Map([
      ['a', holding('b')],
      ['b', holding('a')],
    ]);
    expect(reachOf(graphs, 'a')).toContain('a');
  });
});

describe('isInside', () => {
  it('finds a container in itself and at any depth', () => {
    const graphs = new Map([
      ['a', holding('b')],
      ['b', holding('c')],
      ['c', holding()],
    ]);
    expect(isInside(graphs, 'a', 'a')).toBe(true);
    expect(isInside(graphs, 'c', 'a')).toBe(true);
    expect(isInside(graphs, 'a', 'c')).toBe(false);
  });
});
