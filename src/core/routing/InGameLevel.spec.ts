import { Container, Graph, StateMachine } from 'rewild-routing';
import { Asset3D } from 'rewild-routing/lib/testUtils';
import { assetActionId, TRAVEL, TRIGGER_VOLUME } from '../graph/gameNodes';
import { createLevelGraph } from '../graph/levelGraph';
import { InGameLevel } from './InGameLevel';

function setup(graph: Graph, data: unknown = null) {
  const root = () => new Asset3D('Root', 'root') as never;
  const level = new InGameLevel('Test', root(), graph);
  const machine = new StateMachine(data);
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

  it('travels when the player enters a linked volume', () => {
    const graph = createLevelGraph([]);
    graph.nodes.push(
      {
        id: 'volume',
        definitionId: TRIGGER_VOLUME,
        version: 1,
        params: { volume: 'v1' },
      },
      {
        id: 'travel',
        definitionId: TRAVEL,
        version: 1,
        params: { level: 'next' },
      }
    );
    graph.links.push({
      from: { node: 'volume', pin: 'entered' },
      to: { node: 'travel', pin: 'start' },
    });
    const travelTo = jest.fn();
    const { machine, level } = setup(graph, { gameManager: { travelTo } });

    level.queueEvent({ type: 'volume-enter', data: { volume: 'v2' } });
    level.queueEvent({ type: 'volume-exit', data: { volume: 'v1' } });
    machine.OnLoop(0.1, 0);
    expect(travelTo).not.toHaveBeenCalled();

    level.queueEvent({ type: 'volume-enter', data: { volume: 'v1' } });
    machine.OnLoop(0.1, 0);
    expect(travelTo).toHaveBeenCalledTimes(1);
    expect(travelTo).toHaveBeenCalledWith('next');
  });

  it('tells an asset in a container to do an action', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const graph = createLevelGraph([]);
    for (const portal of ['p1', 'gone']) {
      graph.nodes.push({
        id: portal,
        definitionId: assetActionId('portal', 'unlock'),
        version: 1,
        params: { portal },
      });
      graph.links.push({
        from: { node: 'start', pin: 'start' },
        to: { node: portal, pin: 'start' },
      });
    }
    const { machine, a } = setup(graph);
    const doAction = jest.fn();
    const portal = new Asset3D('Portal', 'p1');
    portal.data = { id: 'p1', name: 'Portal', type: 'portal' };
    a.addAsset(Object.assign(portal, { doAction }) as never);

    machine.OnLoop(0.1, 0);
    expect(doAction).toHaveBeenCalledTimes(1);
    expect(doAction).toHaveBeenCalledWith('unlock');
    expect(warn).toHaveBeenCalledWith(
      'Level Test has no asset gone that can unlock'
    );
  });

  it('leaves out an unknown node with a warning, and runs the rest', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const graph = createLevelGraph(STARTUP);
    graph.nodes.push({
      id: 'old',
      definitionId: 'rewild.portal.gone',
      version: 1,
      params: {},
    });
    graph.links.unshift({
      from: { node: 'start', pin: 'start' },
      to: { node: 'old', pin: 'start' },
    });
    const { machine, a } = setup(graph);
    expect(warn).toHaveBeenCalledWith(
      'Level Test left out graph node old: rewild.portal.gone version 1 is not available'
    );
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(true);
  });

  it('rejects an invalid graph', () => {
    const graph = createLevelGraph(STARTUP);
    graph.links[0].to.pin = 'gone';
    expect(() => setup(graph)).toThrow('Invalid graph');
  });
});
