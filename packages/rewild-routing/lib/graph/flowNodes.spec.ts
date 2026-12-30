import { flowNodes } from './flowNodes';
import { GraphRunner } from './GraphRunner';
import { NodeImplementation } from './nodeImplementation';
import { NodeLibrary } from './NodeLibrary';
import { GraphNode, NodeDefinition, PinValue } from './types';

const library = new NodeLibrary();
const implementations = new Map<string, NodeImplementation>();

function register(
  definition: NodeDefinition,
  implementation: NodeImplementation
): void {
  library.register(definition);
  implementations.set(definition.id, implementation);
}

for (const { definition, implementation } of flowNodes)
  register(definition, implementation);

const TEST_NODE = {
  version: 1,
  category: 'Test',
  description: '',
  inputs: [],
  outputs: [],
  params: {},
  results: {},
};

register(
  { ...TEST_NODE, id: 'on', outputs: ['out'] },
  { events: ['fire'], onEvent: (context) => context.fire('out') }
);
register(
  {
    ...TEST_NODE,
    id: 'log',
    inputs: ['in'],
    params: { value: { type: 'number' } },
  },
  {
    onEnter: (context) =>
      context.emit({ type: 'log', data: { value: context.param('value') } }),
  }
);

/**
 * A graph around one node called `node`. An event sent to `on-<input>` triggers
 * that input, and each output is logged by a node with the output's name.
 */
function setup(
  id: string,
  params: Record<string, PinValue> = {},
  links: [string, string][] = []
) {
  const { inputs, outputs } = library.get(id)!;
  const node = (
    nodeId: string,
    definitionId: string,
    values: Record<string, PinValue> = {}
  ): GraphNode => ({
    id: nodeId,
    definitionId,
    version: 1,
    params: values,
  });
  const link = (from: string, to: string) => {
    const [fromNode, fromPin] = from.split('.');
    const [toNode, toPin] = to.split('.');
    return {
      from: { node: fromNode, pin: fromPin },
      to: { node: toNode, pin: toPin },
    };
  };

  const graph = {
    nodes: [
      ...inputs.map((input) => node(`on-${input}`, 'on')),
      node('node', id, params),
      ...outputs.map((output) => node(output, 'log')),
    ],
    links: [
      ...inputs.map((input) => link(`on-${input}.out`, `node.${input}`)),
      ...outputs.map((output) => link(`node.${output}`, `${output}.in`)),
      ...links.map(([from, to]) => link(from, to)),
    ],
  };
  const create = () => new GraphRunner(graph, library, implementations);
  let runner = create();

  return {
    /** Runs a frame that triggers `triggered`, and gives the outputs fired. */
    step(delta: number, ...triggered: string[]): string[] {
      const events = triggered.map((input) => ({
        type: 'fire',
        node: `on-${input}`,
      }));
      return runner.update(delta, events).map((command) => command.node);
    },
    /** As `step`, giving the values logged. */
    values(delta: number, ...triggered: string[]): PinValue[] {
      const events = triggered.map((input) => ({
        type: 'fire',
        node: `on-${input}`,
      }));
      return runner.update(delta, events).map((command) => command.data.value);
    },
    saveAndLoad(): void {
      const saved = JSON.parse(JSON.stringify(runner.serialize()));
      runner = create();
      runner.restore(saved);
    },
  };
}

describe('branch', () => {
  it('fires the output that matches its condition', () => {
    expect(
      setup('rewild.branch', { condition: true }).step(0, 'start')
    ).toEqual(['true']);
    expect(setup('rewild.branch').step(0, 'start')).toEqual(['false']);
  });
});

describe('sequence', () => {
  it('fires its outputs in order', () => {
    expect(setup('rewild.sequence').step(0, 'start')).toEqual([
      'first',
      'second',
      'third',
      'fourth',
    ]);
  });
});

describe('delay', () => {
  it('fires once its seconds have passed', () => {
    const { step } = setup('rewild.delay', { seconds: 1 });
    expect(step(5, 'start')).toEqual([]);
    expect(step(0.5)).toEqual([]);
    expect(step(0.5)).toEqual(['finished']);
    expect(step(5)).toEqual([]);
  });

  it('waits a frame when it has no seconds', () => {
    const { step } = setup('rewild.delay', { seconds: 0 });
    expect(step(0, 'start')).toEqual([]);
    expect(step(0)).toEqual(['finished']);
  });

  it('keeps its time when started again, and starts over on restart', () => {
    const { step } = setup('rewild.delay', { seconds: 1 });
    step(0, 'start');
    step(0.75, 'start');
    expect(step(0.25)).toEqual(['finished']);

    step(0, 'start');
    step(0.75, 'restart');
    expect(step(0.25)).toEqual([]);
    expect(step(0.75)).toEqual(['finished']);
  });

  it('starts on restart when it is not waiting', () => {
    const { step } = setup('rewild.delay', { seconds: 1 });
    step(0, 'restart');
    expect(step(1)).toEqual(['finished']);
  });

  it('fires cancelled only when there is a wait to cancel', () => {
    const { step } = setup('rewild.delay', { seconds: 1 });
    expect(step(0, 'cancel')).toEqual([]);
    step(0, 'start');
    expect(step(0.5, 'cancel')).toEqual(['cancelled']);
    expect(step(5)).toEqual([]);
  });

  it('gives the seconds left', () => {
    const { values } = setup('rewild.delay', { seconds: 2 }, [
      ['node.remaining', 'cancelled.value'],
      ['on-start.out', 'cancelled.in'],
    ]);
    expect(values(0, 'start')).toEqual([2]);
    expect(values(0.5, 'start')).toEqual([1.5]);
    expect(values(0, 'cancel')).toEqual([0]);
    expect(values(0, 'start')).toEqual([2]);
  });

  it('can start itself again', () => {
    const { step } = setup('rewild.delay', { seconds: 1 }, [
      ['node.finished', 'node.start'],
    ]);
    step(0, 'start');
    expect(step(1)).toEqual(['finished']);
    expect(step(1)).toEqual(['finished']);
  });

  it('carries on from a save', () => {
    const { step, saveAndLoad } = setup('rewild.delay', { seconds: 1 });
    step(0, 'start');
    step(0.75);
    saveAndLoad();
    expect(step(0.25)).toEqual(['finished']);
  });
});

describe('next frame', () => {
  it('fires once on the frame after it starts', () => {
    const { step } = setup('rewild.next-frame');
    expect(step(0, 'start', 'start')).toEqual([]);
    expect(step(0)).toEqual(['next']);
    expect(step(0)).toEqual([]);
  });

  it('fires every frame when it is linked to itself', () => {
    const { step } = setup('rewild.next-frame', {}, [
      ['node.next', 'node.start'],
    ]);
    step(0, 'start');
    expect(step(0)).toEqual(['next']);
    expect(step(0)).toEqual(['next']);
  });
});
