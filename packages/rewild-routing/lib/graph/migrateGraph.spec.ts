import { migrateGraph, migrateSavedNode } from './migrateGraph';
import { NodeLibrary } from './NodeLibrary';
import { Graph, SavedNode } from './types';

function createLibrary(): NodeLibrary {
  const library = new NodeLibrary();
  library.register(
    {
      id: 'test.move',
      version: 3,
      category: 'Test',
      description: '',
      inputs: ['start'],
      outputs: ['finished'],
      params: { seconds: { type: 'number' } },
      results: { progress: { type: 'number' } },
    },
    [
      {
        rename: {
          inputs: { go: 'start' },
          outputs: { done: 'finished' },
          params: { duration: 'time' },
          results: { amount: 'progress' },
        },
      },
      {
        rename: { params: { time: 'seconds' } },
        params: (params) => ({
          ...params,
          seconds: (params.seconds as number) / 1000,
        }),
        state: ({ ms }) => ({ left: (ms as number) / 1000 }),
      },
    ]
  );
  return library;
}

describe('migrateGraph', () => {
  const saved: Graph = {
    nodes: [
      {
        id: 'a',
        definitionId: 'test.move',
        version: 1,
        params: { duration: 2000 },
      },
      { id: 'b', definitionId: 'test.move', version: 2, params: { time: 500 } },
    ],
    links: [
      { from: { node: 'a', pin: 'done' }, to: { node: 'b', pin: 'start' } },
      { from: { node: 'a', pin: 'amount' }, to: { node: 'b', pin: 'time' } },
      { from: { node: 'b', pin: 'finished' }, to: { node: 'a', pin: 'go' } },
    ],
  };

  it('runs each missing step on params and links', () => {
    const before = JSON.stringify(saved);

    expect(migrateGraph(saved, createLibrary())).toEqual({
      nodes: [
        {
          id: 'a',
          definitionId: 'test.move',
          version: 3,
          params: { seconds: 2 },
        },
        {
          id: 'b',
          definitionId: 'test.move',
          version: 3,
          params: { seconds: 0.5 },
        },
      ],
      links: [
        {
          from: { node: 'a', pin: 'finished' },
          to: { node: 'b', pin: 'start' },
        },
        {
          from: { node: 'a', pin: 'progress' },
          to: { node: 'b', pin: 'seconds' },
        },
        {
          from: { node: 'b', pin: 'finished' },
          to: { node: 'a', pin: 'start' },
        },
      ],
    });
    expect(JSON.stringify(saved)).toBe(before);
  });

  it('leaves current, newer and unknown nodes alone', () => {
    const graph: Graph = {
      nodes: [
        { id: 'a', definitionId: 'test.move', version: 3, params: {} },
        { id: 'b', definitionId: 'test.move', version: 9, params: {} },
        { id: 'c', definitionId: 'missing', version: 1, params: {} },
      ],
      links: [],
    };
    expect(migrateGraph(graph, createLibrary())).toBe(graph);
  });
});

describe('migrateSavedNode', () => {
  const saved: SavedNode = {
    id: 'a',
    definitionId: 'test.move',
    version: 1,
    running: true,
    state: { ms: 1500 },
    results: { amount: 0.5 },
  };

  it('runs each missing step on state and results', () => {
    const before = JSON.stringify(saved);
    expect(migrateSavedNode(saved, createLibrary())).toEqual({
      ...saved,
      version: 3,
      state: { left: 1.5 },
      results: { progress: 0.5 },
    });
    expect(JSON.stringify(saved)).toBe(before);
  });

  it('returns null for an unknown definition or a newer version', () => {
    const library = createLibrary();
    expect(
      migrateSavedNode({ ...saved, definitionId: 'gone' }, library)
    ).toBeNull();
    expect(migrateSavedNode({ ...saved, version: 4 }, library)).toBeNull();
  });
});
