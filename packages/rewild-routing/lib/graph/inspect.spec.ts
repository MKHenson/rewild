import { flowNodes } from './flowNodes';
import { GraphRunner } from './GraphRunner';
import { NodeImplementation } from './nodeImplementation';
import { NodeLibrary } from './NodeLibrary';
import { createSubgraph } from './signature';
import { Graph, GraphNode } from './types';

class TestLibrary extends NodeLibrary {
  subgraphOf(node: GraphNode): string | null {
    return node.definitionId === 'sub' ? 'inner' : null;
  }
}

const PINS = {
  version: 1,
  category: 'Test',
  description: '',
  inputs: [],
  outputs: [],
  params: {},
  results: {},
};

const link = (from: string, to: string) => {
  const ref = (text: string) => {
    const [node, pin] = text.split('.');
    return { node, pin };
  };
  return { from: ref(from), to: ref(to) };
};

const node = (id: string, definitionId: string, params = {}): GraphNode => ({
  id,
  definitionId,
  version: 1,
  params,
});

function setup() {
  const library = new TestLibrary();
  const implementations = new Map<string, NodeImplementation>();
  for (const { definition, implementation } of flowNodes) {
    library.register(definition);
    implementations.set(definition.id, implementation);
  }
  library.register({ ...PINS, id: 'on', outputs: ['out'] });
  implementations.set('on', {
    events: ['go'],
    onEvent: (context) => context.fire('out'),
  });
  library.register({
    ...PINS,
    id: 'sub',
    inputs: ['Enter'],
    outputs: ['Exit'],
  });
  implementations.set('sub', {});

  const inner = createSubgraph();
  inner.nodes.push(node('wait', 'rewild.delay', { seconds: 4 }));
  inner.links.push(
    link('start.Enter', 'wait.start'),
    link('wait.finished', 'end.Exit')
  );
  const main: Graph = {
    nodes: [node('on', 'on'), node('a', 'sub')],
    links: [link('on.out', 'a.Enter')],
  };
  const runner = new GraphRunner(
    main,
    library,
    implementations,
    new Map([['inner', inner]])
  );
  const find = (graph: string, id: string) =>
    runner.inspect(graph)!.nodes.find((found) => found.id === id)!;
  return { runner, main, inner, find };
}

const GO = [{ type: 'go' }];

describe('GraphRunner.inspect', () => {
  it('counts the triggers that cross each link', () => {
    const { runner, main, inner } = setup();
    expect(runner.inspect('')!.links).toEqual([]);
    runner.update(0, GO);
    runner.update(0, GO);
    expect(runner.inspect('')!.links).toEqual([
      { link: main.links[0], crossings: 2 },
    ]);
    expect(runner.inspect('inner')!.links).toEqual([
      { link: inner.links[0], crossings: 2 },
    ]);
  });

  it('shows what runs and how far it is', () => {
    const { runner, find } = setup();
    expect(find('inner', 'wait')).toEqual({
      id: 'wait',
      running: false,
      progress: null,
      params: {},
    });
    runner.update(0, GO);
    runner.update(1);
    expect(find('', 'a').running).toBe(true);
    expect(find('inner', 'wait')).toEqual({
      id: 'wait',
      running: true,
      progress: { elapsed: 1, total: 4 },
      params: { seconds: 4 },
    });
    runner.update(3);
    expect(find('', 'a').running).toBe(false);
    expect(find('inner', 'wait')).toMatchObject({
      running: false,
      progress: null,
      params: { seconds: 4 },
    });
  });

  it('shows nothing running once stopped', () => {
    const { runner, find } = setup();
    runner.update(0, GO);
    runner.stop();
    expect(find('', 'a').running).toBe(false);
  });

  it('gives each runner its own run, and null for an unknown graph', () => {
    const { runner } = setup();
    expect(setup().runner.inspect('')!.run).not.toBe(runner.inspect('')!.run);
    expect(runner.inspect('gone')).toBeNull();
  });
});
