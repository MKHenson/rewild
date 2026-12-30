import { Container, Graph, StateMachine } from 'rewild-routing';
import { Asset3D } from 'rewild-routing/lib/testUtils';
import { createLevelGraph } from '../graph/levelGraph';
import { InGameLevel } from './InGameLevel';

function setup(graph: Graph) {
  const root = () => new Asset3D('Root', 'root') as never;
  const level = new InGameLevel('Test', root(), graph);
  const machine = new StateMachine();
  machine.addNode(level, true);
  const a = new Container('A', root());
  const b = new Container('B', root());
  level.addContainer('a', a);
  level.addContainer('b', b);
  return { level, machine, a, b };
}

const STARTUP = [
  { id: 'a', activeOnStartup: true },
  { id: 'b', activeOnStartup: false },
];

describe('InGameLevel', () => {
  afterEach(() => jest.restoreAllMocks());

  it('enters only the containers its graph starts', () => {
    const { machine, a, b } = setup(createLevelGraph(STARTUP));
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(true);
    expect(b.mounted).toBe(false);
  });

  it('runs what follows a container exit, and stays active', () => {
    const graph = createLevelGraph(STARTUP);
    graph.links.push({
      from: { node: 'a', pin: 'Exit' },
      to: { node: 'b', pin: 'Enter' },
    });
    const { machine, level, a, b } = setup(graph);
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);

    machine.sendSignal(a.getPin('Exit')!, true);
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(false);
    expect(b.mounted).toBe(true);
    expect(level.mounted).toBe(true);
  });

  it('starts its graph again when it is mounted again', () => {
    const { machine, level, a } = setup(createLevelGraph(STARTUP));
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    level.onPinTriggered(level.getPin('Exit')!);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(false);

    machine.triggerPin(level.getPin('Enter')!);
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(true);
  });

  it('warns about a container the level does not have', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const { machine } = setup(
      createLevelGraph([{ id: 'gone', activeOnStartup: true }])
    );
    machine.OnLoop(0.1, 0);
    expect(warn).toHaveBeenCalledWith('Level Test has no container gone');
  });

  it('rejects an invalid graph', () => {
    const graph = createLevelGraph(STARTUP);
    graph.nodes[0].definitionId = 'gone';
    expect(() => setup(graph)).toThrow('Invalid graph');
  });
});
