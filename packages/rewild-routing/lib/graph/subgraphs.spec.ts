import { flowNodes } from './flowNodes';
import { GraphRunner } from './GraphRunner';
import { NodeImplementation } from './nodeImplementation';
import { NodeLibrary } from './NodeLibrary';
import {
  createSubgraph,
  EMPTY_SIGNATURE,
  END,
  signatureOf,
  START,
} from './signature';
import {
  Graph,
  GraphNode,
  GraphState,
  NodeDefinition,
  PinSignature,
  PinValue,
} from './types';

/** Shows a `sub` node with the pins of the graph that its `graph` param names. */
class TestLibrary extends NodeLibrary {
  constructor(private graphs: ReadonlyMap<string, Graph>) {
    super();
  }

  definitionOf(node: GraphNode, graph: Graph): NodeDefinition | null {
    const definition = super.definitionOf(node, graph);
    const inner = this.graphs.get(this.subgraphOf(node) ?? '');
    if (!definition || !inner) return definition;
    const signature = signatureOf(inner);
    return {
      ...definition,
      ...signature,
      params: { ...definition.params, ...signature.params },
    };
  }

  subgraphOf(node: GraphNode): string | null {
    return node.definitionId === 'sub' ? (node.params.graph as string) : null;
  }
}

/** Builds a graph from `id: [definitionId, params]` and `a.out > b.in` links. */
function graphOf(
  nodes: Record<string, [string, Record<string, PinValue>?]>,
  links: string[],
  signature?: Partial<PinSignature>
): Graph {
  const ref = (text: string) => {
    const [node, pin] = text.trim().split('.');
    return { node, pin };
  };
  const inner = signature && createSubgraph();
  return {
    nodes: [
      ...(inner?.nodes ?? []),
      ...Object.entries(nodes).map(([id, [definitionId, params]]) => ({
        id,
        definitionId,
        version: 1,
        params: params ?? {},
      })),
    ],
    links: links.map((link) => {
      const [from, to] = link.split('>');
      return { from: ref(from), to: ref(to) };
    }),
    signature: signature && { ...EMPTY_SIGNATURE, ...signature },
  };
}

function setup(main: Graph, subgraphs: Record<string, Graph> = {}) {
  const graphs = new Map(Object.entries(subgraphs));
  const library = new TestLibrary(graphs);
  const implementations = new Map<string, NodeImplementation>();
  const add = (
    id: string,
    pins: Partial<PinSignature>,
    implementation: NodeImplementation
  ) => {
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
    implementations.set(id, implementation);
  };
  for (const { definition, implementation } of flowNodes) {
    library.register(definition);
    implementations.set(definition.id, implementation);
  }
  add('sub', { params: { graph: { type: 'string' } } }, {});
  add(
    'event',
    { outputs: ['out'], params: { name: { type: 'string' } } },
    {
      events: ['event'],
      onEvent(context, event) {
        if (event.data?.name === context.param('name')) context.fire('out');
      },
    }
  );
  add(
    'log',
    { inputs: ['in'], params: { text: { type: 'string' } } },
    {
      onEnter: (context) =>
        context.emit({ type: 'log', data: { text: context.param('text') } }),
    }
  );
  const runner = new GraphRunner(main, library, implementations, graphs);
  const describeAll = (commands: ReturnType<typeof runner.update>) =>
    commands.map(({ type, data }) =>
      type === 'log'
        ? data.text
        : `${type.split('-')[0]} ${(data as { subgraph: string }).subgraph}`
    );
  return {
    runner,
    send: (name: string, graph?: string) =>
      describeAll(runner.update(0, [{ type: 'event', graph, data: { name } }])),
    step: (delta: number) => describeAll(runner.update(delta)),
  };
}

const log = (text: string): [string, Record<string, PinValue>] => [
  'log',
  { text },
];
const on = (name: string): [string, Record<string, PinValue>] => [
  'event',
  { name },
];
const sub = (
  graph: string,
  params: Record<string, PinValue> = {}
): [string, Record<string, PinValue>] => ['sub', { graph, ...params }];

describe('subgraphs', () => {
  const single = (inner: Graph) =>
    setup(
      graphOf({ go: on('go'), a: sub('a'), after: log('after') }, [
        'go.out > a.Enter',
        'a.Exit > after.in',
      ]),
      { a: inner }
    );

  it('runs a subgraph and what follows it in one step', () => {
    const { send } = single(
      graphOf(
        { hi: log('hi') },
        ['start.Enter > hi.in', 'start.Enter > end.Exit'],
        {}
      )
    );
    expect(send('go')).toEqual(['enter a', 'hi', 'exit a', 'after']);
  });

  it('enters its graph again without starting it twice', () => {
    const { send } = single(
      graphOf({ hi: log('hi') }, ['start.Enter > hi.in'], {})
    );
    expect(send('go')).toEqual(['enter a', 'hi']);
    expect(send('go')).toEqual(['hi']);
  });

  it('ignores other inputs and events until it is entered', () => {
    const { send } = setup(
      graphOf({ go: on('go'), poke: on('poke'), a: sub('a') }, [
        'go.out > a.Enter',
        'poke.out > a.poke',
      ]),
      {
        a: graphOf(
          { hi: log('hi'), event: on('inner'), heard: log('heard') },
          ['start.poke > hi.in', 'event.out > heard.in'],
          { inputs: ['Enter', 'poke'] }
        ),
      }
    );
    expect(send('poke')).toEqual([]);
    expect(send('inner')).toEqual([]);
    send('go');
    expect(send('poke')).toEqual(['hi']);
    expect(send('inner')).toEqual(['heard']);
    expect(send('inner', '')).toEqual([]);
    expect(send('inner', 'a')).toEqual(['heard']);
  });

  it('runs nothing more in a graph once it exits', () => {
    const { send } = single(
      graphOf(
        { late: log('late') },
        ['start.Enter > end.Exit', 'start.Enter > late.in'],
        {}
      )
    );
    expect(send('go')).toEqual(['enter a', 'exit a', 'after']);
  });

  it('starts fresh after it exits', () => {
    const { send, step } = setup(
      graphOf({ go: on('go'), a: sub('a') }, ['go.out > a.Enter']),
      {
        a: graphOf(
          {
            wait: ['rewild.delay', { seconds: 2 }],
            leave: on('leave'),
            done: log('done'),
          },
          [
            'start.Enter > wait.start',
            'wait.finished > done.in',
            'leave.out > end.Exit',
          ],
          {}
        ),
      }
    );
    send('go');
    expect(step(1.5)).toEqual([]);
    expect(send('leave')).toEqual(['exit a']);
    expect(step(5)).toEqual([]);
    send('go');
    expect(step(1.5)).toEqual([]);
    expect(step(1)).toEqual(['done']);
  });

  it('stops the subgraphs inside it first', () => {
    const nested = setup(
      graphOf({ go: on('go'), a: sub('a') }, ['go.out > a.Enter']),
      {
        a: graphOf(
          { b: sub('b'), leave: on('leave') },
          ['start.Enter > b.Enter', 'leave.out > end.Exit'],
          {}
        ),
        b: graphOf(
          { poke: on('poke'), hi: log('hi') },
          ['poke.out > hi.in'],
          {}
        ),
      }
    );
    expect(nested.send('go')).toEqual(['enter a', 'enter b']);
    expect(nested.send('leave')).toEqual(['exit b', 'exit a']);
    expect(nested.send('poke')).toEqual([]);
  });

  it('reads params from the node that triggered it last', () => {
    const { send } = setup(
      graphOf(
        {
          one: on('one'),
          two: on('two'),
          a: sub('a', { word: 'first' }),
          b: sub('a', { word: 'second' }),
        },
        ['one.out > a.Enter', 'two.out > b.Enter']
      ),
      {
        a: graphOf(
          { say: ['log'] },
          ['start.Enter > say.in', 'start.word > say.text'],
          { params: { word: { type: 'string' } } }
        ),
      }
    );
    expect(send('one')).toEqual(['enter a', 'first']);
    expect(send('two')).toEqual(['second']);
  });

  it('fires its outputs on every node, and shares its results until it exits', () => {
    const inner = graphOf(
      { leave: on('leave') },
      ['start.Enter > end.open', 'leave.out > end.Exit'],
      { outputs: ['Exit', 'open'], results: { word: { type: 'string' } } }
    );
    inner.nodes[1].params.word = 'here';
    const { send } = setup(
      graphOf(
        {
          go: on('go'),
          read: on('read'),
          a: sub('a'),
          b: sub('a'),
          fromA: log('from a'),
          fromB: log('from b'),
          say: ['log'],
        },
        [
          'go.out > a.Enter',
          'a.open > fromA.in',
          'b.open > fromB.in',
          'read.out > say.in',
          'b.word > say.text',
        ]
      ),
      {
        a: inner,
      }
    );
    expect(send('go')).toEqual(['enter a', 'from a', 'from b']);
    expect(send('read')).toEqual(['here']);
    send('leave');
    expect(send('read')).toEqual(['']);
  });

  it('passes a result out of a subgraph as it stands', () => {
    const inner = graphOf(
      { wait: ['rewild.delay', { seconds: 3 }], leave: on('leave') },
      [
        'start.Enter > wait.start',
        'wait.remaining > end.left',
        'leave.out > end.Exit',
      ],
      { results: { left: { type: 'number' } } }
    );
    const { send, step } = setup(
      graphOf({ go: on('go'), read: on('read'), a: sub('a'), say: ['log'] }, [
        'go.out > a.Enter',
        'read.out > say.in',
        'a.left > say.text',
      ]),
      { a: inner }
    );
    expect(send('read')).toEqual(['0']);
    send('go');
    step(1);
    expect(send('read')).toEqual(['2']);
    send('leave');
    expect(send('read')).toEqual(['0']);
  });

  it('gives the default to a value that leads back to itself', () => {
    const { send } = setup(
      graphOf({ go: on('go'), a: sub('a'), say: ['log'] }, [
        'go.out > a.Enter',
        'a.Exit > say.in',
        'go.out > say.in',
        'a.back > a.word',
        'a.back > say.text',
      ]),
      {
        a: graphOf({}, ['start.word > end.back'], {
          params: { word: { type: 'string' } },
          results: { back: { type: 'string' } },
        }),
      }
    );
    expect(send('go')).toEqual(['enter a', '']);
  });

  it('stops graphs that enter each other without end', () => {
    const { runner, send } = setup(
      graphOf({ go: on('go'), a: sub('a') }, [
        'go.out > a.Enter',
        'a.Exit > a.Enter',
      ]),
      { a: graphOf({}, ['start.Enter > end.Exit'], {}) }
    );
    send('go');
    expect(runner.error?.reason).toBe('trigger-limit');
    expect(runner.isStopped).toBe(true);
  });

  it('carries on from a save', () => {
    const make = () =>
      setup(
        graphOf({ go: on('go'), a: sub('a', { word: 'saved' }) }, [
          'go.out > a.Enter',
        ]),
        {
          a: graphOf(
            { wait: ['rewild.delay', { seconds: 2 }], say: ['log'] },
            [
              'start.Enter > wait.start',
              'wait.finished > say.in',
              'start.word > say.text',
            ],
            { params: { word: { type: 'string' } } }
          ),
        }
      );
    const original = make();
    original.send('go');
    original.step(1);
    const saved: GraphState = JSON.parse(
      JSON.stringify(original.runner.serialize())
    );
    const restored = make();
    expect(restored.runner.restore(saved)).toEqual([]);
    expect(restored.runner.serialize()).toEqual(saved);
    expect(restored.step(1)).toEqual(['saved']);

    saved.subgraphs![0].id = 'gone';
    expect(make().runner.restore(saved)).toEqual(['gone']);
  });

  it('has a start and an end that show its signature', () => {
    const graph = graphOf({}, [], {
      inputs: ['Enter', 'poke'],
      params: { word: { type: 'string' } },
    });
    const library = new NodeLibrary();
    for (const { definition } of flowNodes) library.register(definition);
    const [start, end] = graph.nodes;
    expect(start.definitionId).toBe(START);
    expect(library.definitionOf(start, graph)).toMatchObject({
      outputs: ['Enter', 'poke'],
      results: { word: { type: 'string' } },
    });
    expect(end.definitionId).toBe(END);
    expect(library.definitionOf(end, graph)).toMatchObject({
      inputs: ['Exit'],
    });
  });
});
