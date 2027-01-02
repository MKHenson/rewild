import { GraphRunner, MAX_TRIGGERS } from './GraphRunner';
import { NodeImplementation } from './nodeImplementation';
import { NodeLibrary } from './NodeLibrary';
import { GraphLink, GraphNode, GraphState, PinSignature } from './types';

const library = new NodeLibrary();
const implementations = new Map<string, NodeImplementation>();

function register<S>(
  id: string,
  pins: Partial<PinSignature>,
  implementation: NodeImplementation<S>
): void {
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
}

register(
  'begin',
  { outputs: ['out'] },
  { events: ['begin'], onEvent: (context) => context.fire('out') }
);
register(
  'log',
  {
    inputs: ['in'],
    outputs: ['out'],
    params: {
      text: { type: 'string', default: 'none' },
      target: { type: 'asset', default: 'door' },
      amount: { type: 'number', min: 0, max: 10 },
    },
  },
  {
    onEnter(context) {
      context.emit({
        type: 'log',
        data: {
          text: context.param('text'),
          amount: context.param('amount'),
          target: context.param('target'),
        },
      });
      context.fire('out');
    },
  }
);
register(
  'delay',
  {
    inputs: ['start', 'cancel'],
    outputs: ['finished'],
    params: { seconds: { type: 'number', default: 1 } },
    results: { remaining: { type: 'number', default: -1 } },
  },
  {
    createState: () => ({ left: 0 }),
    onEnter(context, input, state) {
      if (input === 'cancel') return context.stop();
      state.left = context.param('seconds') as number;
      context.setResult('remaining', state.left);
      context.run();
    },
    onUpdate(context, delta, state) {
      state.left -= delta;
      context.setResult('remaining', state.left);
      if (state.left > 0) return;
      context.stop();
      context.fire('finished');
    },
    onGraphStop(context) {
      context.emit({ type: 'cleanup', data: {} });
      context.fire('finished');
    },
  }
);
register(
  'add',
  {
    params: { a: { type: 'number' }, b: { type: 'number' } },
    results: { sum: { type: 'number' } },
  },
  {
    evaluate(context) {
      const a = context.param('a') as number;
      const b = context.param('b') as number;
      context.setResult('sum', a + b);
    },
  }
);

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

function run(nodes: GraphNode[], links: GraphLink[]): GraphRunner {
  return new GraphRunner(
    { nodes: [node('begin', 'begin'), ...nodes], links },
    library,
    implementations
  );
}

const BEGIN = [{ type: 'begin' }];

const texts = (commands: ReturnType<GraphRunner['update']>) =>
  commands.map((command) => command.data.text);

describe('GraphRunner', () => {
  it('rejects an invalid graph', () => {
    expect(() => run([], [link('begin.out', 'gone.in')])).toThrow(
      'There is no node gone'
    );
  });

  it('rejects a node without an implementation', () => {
    expect(
      () =>
        new GraphRunner(
          { nodes: [node('a', 'log')], links: [] },
          library,
          new Map()
        )
    ).toThrow('Node log has no implementation');
  });

  it('finishes the chain of each link before the next link', () => {
    const runner = run(
      [
        node('a', 'log', { text: 'a' }),
        node('b', 'log', { text: 'b' }),
        node('c', 'log', { text: 'c' }),
      ],
      [
        link('begin.out', 'c.in'),
        link('begin.out', 'a.in'),
        link('c.out', 'b.in'),
      ]
    );
    expect(texts(runner.update(0, BEGIN))).toEqual(['c', 'b', 'a']);
  });

  it('names the node that emitted a command', () => {
    const runner = run([node('a', 'log')], [link('begin.out', 'a.in')]);
    expect(runner.update(0, BEGIN)).toEqual([
      {
        type: 'log',
        graph: '',
        node: 'a',
        data: { text: 'none', amount: 0, target: 'door' },
      },
    ]);
    expect(runner.update(0)).toEqual([]);
  });

  it('delivers an addressed event to that node only', () => {
    const runner = run(
      [node('other', 'begin'), node('a', 'log'), node('b', 'log')],
      [link('begin.out', 'a.in'), link('other.out', 'b.in')]
    );
    const commands = runner.update(0, [{ type: 'begin', node: 'other' }]);
    expect(commands.map((command) => command.node)).toEqual(['b']);
  });

  it('keeps a node running until it stops', () => {
    const runner = run(
      [node('wait', 'delay', { seconds: 2 }), node('a', 'log')],
      [link('begin.out', 'wait.start'), link('wait.finished', 'a.in')]
    );
    expect(runner.update(5, BEGIN)).toHaveLength(0);
    expect(runner.update(1)).toHaveLength(0);
    expect(runner.update(1)).toHaveLength(1);
    expect(runner.update(5)).toHaveLength(0);
  });

  it('does not update a node in the frame that started it', () => {
    const runner = run(
      [node('first', 'delay'), node('second', 'delay'), node('a', 'log')],
      [
        link('begin.out', 'first.start'),
        link('first.finished', 'second.start'),
        link('second.finished', 'a.in'),
      ]
    );
    runner.update(0, BEGIN);
    expect(runner.update(1)).toHaveLength(0);
    expect(runner.update(1)).toHaveLength(1);
  });

  it('allows a loop that waits', () => {
    const runner = run(
      [node('wait', 'delay'), node('a', 'log')],
      [
        link('begin.out', 'wait.start'),
        link('wait.finished', 'a.in'),
        link('a.out', 'wait.start'),
      ]
    );
    runner.update(0, BEGIN);
    for (let i = 0; i < 3; i++) expect(runner.update(1)).toHaveLength(1);
    expect(runner.error).toBeNull();
  });

  it('stops a graph that loops without waiting', () => {
    const runner = run(
      [node('wait', 'delay'), node('a', 'log'), node('b', 'log')],
      [
        link('begin.out', 'wait.start'),
        link('begin.out', 'a.in'),
        link('a.out', 'b.in'),
        link('b.out', 'a.in'),
      ]
    );
    const commands = runner.update(0, BEGIN);
    expect(commands).toHaveLength(MAX_TRIGGERS);
    expect(commands[commands.length - 1].type).toBe('cleanup');
    expect(runner.error).toMatchObject({ reason: 'trigger-limit', node: 'b' });
    expect(runner.isStopped).toBe(true);
    expect(runner.update(1, BEGIN)).toHaveLength(0);
  });

  it('cleans up running nodes when stopped, without firing outputs', () => {
    const runner = run(
      [node('wait', 'delay'), node('idle', 'delay'), node('a', 'log')],
      [link('begin.out', 'wait.start'), link('wait.finished', 'a.in')]
    );
    runner.update(0, BEGIN);
    expect(runner.stop()).toEqual([
      { type: 'cleanup', graph: '', node: 'wait', data: {} },
    ]);
    expect(runner.stop()).toEqual([]);
  });

  describe('save and restore', () => {
    const waiting = () =>
      run(
        [
          node('wait', 'delay', { seconds: 3 }),
          node('sum', 'add'),
          node('a', 'log'),
        ],
        [
          link('begin.out', 'wait.start'),
          link('wait.finished', 'a.in'),
          link('wait.remaining', 'a.text'),
        ]
      );

    it('carries on mid-run', () => {
      const original = waiting();
      original.update(0, BEGIN);
      original.update(1);
      const saved: GraphState = JSON.parse(
        JSON.stringify(original.serialize())
      );

      const restored = waiting();
      expect(restored.restore(saved)).toEqual([]);
      expect(restored.serialize()).toEqual(saved);
      for (const runner of [original, restored]) {
        expect(runner.update(1)).toHaveLength(0);
        expect(texts(runner.update(1))).toEqual(['0']);
      }
    });

    it('leaves out pure nodes', () => {
      const ids = waiting()
        .serialize()
        .nodes.map((saved) => saved.id);
      expect(ids).toEqual(['begin', 'wait', 'a']);
    });

    it('does not share data with the save', () => {
      const original = waiting();
      original.update(0, BEGIN);
      const saved = original.serialize();
      const before = JSON.stringify(saved);

      const restored = waiting();
      restored.restore(saved);
      original.update(1);
      restored.update(1);
      expect(JSON.stringify(saved)).toBe(before);
    });

    it('keeps a stopped graph stopped', () => {
      const original = waiting();
      original.stop();
      const restored = waiting();
      restored.restore(original.serialize());
      expect(restored.isStopped).toBe(true);
    });

    it('skips saved nodes the graph no longer matches', () => {
      const original = waiting();
      original.update(0, BEGIN);
      const changed = run([node('wait', 'log'), node('new', 'delay')], []);
      expect(changed.restore(original.serialize())).toEqual(['wait', 'a']);
      expect(changed.update(5)).toHaveLength(0);
    });

    it('keeps defaults for missing state and unusable results', () => {
      const original = waiting();
      original.update(0, BEGIN);
      const saved = original.serialize();
      const wait = saved.nodes.find((savedNode) => savedNode.id === 'wait')!;
      wait.state = {};
      wait.results = { remaining: 'soon', gone: 1 };

      const restored = waiting();
      restored.restore(saved);
      expect(restored.serialize().nodes[1]).toMatchObject({
        running: true,
        state: { left: 0 },
        results: { remaining: -1 },
      });
    });

    it('refuses to restore a graph that has run', () => {
      const runner = waiting();
      const saved = runner.serialize();
      runner.update(0);
      expect(() => runner.restore(saved)).toThrow('before it runs');
    });
  });

  describe('params', () => {
    const amount = (nodes: GraphNode[], links: GraphLink[]) =>
      run(
        [node('a', 'log'), ...nodes],
        [link('begin.out', 'a.in'), ...links]
      ).update(0, BEGIN)[0].data;

    it('reads pure nodes through each other', () => {
      const data = amount(
        [node('x', 'add', { a: 1, b: 2 }), node('y', 'add', { b: 4 })],
        [link('x.sum', 'y.a'), link('y.sum', 'a.amount')]
      );
      expect(data.amount).toBe(7);
    });

    it('keeps a reference that is set to nothing', () => {
      const runner = run(
        [node('a', 'log', { target: null })],
        [link('begin.out', 'a.in')]
      );
      expect(runner.update(0, BEGIN)[0].data.target).toBeNull();
    });

    it('converts a linked value', () => {
      const data = amount(
        [node('x', 'add', { a: 1, b: 2 })],
        [link('x.sum', 'a.text')]
      );
      expect(data.text).toBe('3');
    });

    it('clamps a linked value to the limits of the param', () => {
      const data = amount(
        [node('x', 'add', { a: 100 })],
        [link('x.sum', 'a.amount')]
      );
      expect(data.amount).toBe(10);
    });

    it('reads the default of a node that has not run', () => {
      const data = amount(
        [node('wait', 'delay')],
        [link('wait.remaining', 'a.text')]
      );
      expect(data.text).toBe('-1');
    });

    it('reads a result as it stands at that moment', () => {
      const runner = run(
        [node('wait', 'delay', { seconds: 4 }), node('a', 'log')],
        [
          link('begin.out', 'a.in'),
          link('begin.out', 'wait.start'),
          link('wait.remaining', 'a.text'),
        ]
      );
      expect(texts(runner.update(0, BEGIN))).toEqual(['-1']);
      expect(texts(runner.update(1, BEGIN))).toEqual(['3']);
    });
  });
});
