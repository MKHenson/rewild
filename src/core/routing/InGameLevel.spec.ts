import { Container, createSubgraph, Graph, StateMachine } from 'rewild-routing';
import { Asset3D } from 'rewild-routing/lib/testUtils';
import {
  assetActionId,
  LEVEL_READY,
  MESSAGE_USER,
  TRAVEL,
  TRIGGER_VOLUME,
} from '../graph/gameNodes';
import { addContainer, createLevelGraph } from '../graph/levelGraph';
import { InGameLevel } from './InGameLevel';

function setup(
  graph: Graph,
  data: unknown = null,
  graphs: { a?: Graph; b?: Graph } = {}
) {
  const root = () => new Asset3D('Root', 'root') as never;
  const level = new InGameLevel(
    'Test',
    root(),
    graph,
    new Map([
      ['a', graphs.a ?? createSubgraph()],
      ['b', graphs.b ?? createSubgraph()],
    ])
  );
  const machine = new StateMachine(data);
  machine.addNode(level, true);
  const a = new Container('A', root());
  const b = new Container('B', root());
  level.addContainer('a', a);
  level.addContainer('b', b);
  return { level, machine, a, b };
}

/** A graph with both containers, where the level starts only `a`. */
function startA(): Graph {
  const graph = createLevelGraph([{ id: 'a' }, { id: 'b' }]);
  return { ...graph, links: graph.links.filter(({ to }) => to.node === 'a') };
}

const link = (from: string, to: string) => {
  const ref = (text: string) => {
    const [node, pin] = text.split('.');
    return { node, pin };
  };
  return { from: ref(from), to: ref(to) };
};

/** A container's graph with a trigger volume that leads to its exit. */
function exitAt(volume: string): Graph {
  const graph = createSubgraph();
  graph.nodes.push({
    id: 'volume',
    definitionId: TRIGGER_VOLUME,
    version: 1,
    params: { volume },
  });
  graph.links.push(link('volume.entered', 'end.Exit'));
  return graph;
}

/** A container's graph that unlocks portals when it is entered. */
function unlocking(...portals: string[]): Graph {
  const graph = createSubgraph();
  for (const portal of portals) {
    graph.nodes.push({
      id: portal,
      definitionId: assetActionId('portal', 'unlock'),
      version: 1,
      params: { portal },
    });
    graph.links.push(link('start.Enter', `${portal}.start`));
  }
  return graph;
}

function addPortal(container: Container, id: string) {
  const doAction = jest.fn();
  const portal = new Asset3D('Portal', id);
  portal.data = { id, name: 'Portal', type: 'portal' };
  container.addAsset(Object.assign(portal, { doAction }) as never);
  return doAction;
}

describe('InGameLevel', () => {
  afterEach(() => jest.restoreAllMocks());

  it('enters only the containers its graph starts', () => {
    const { machine, a, b } = setup(startA());
    machine.OnLoop(0.1, 0);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(true);
    expect(b.mounted).toBe(false);
  });

  it('runs what follows a container exit, and stays active', () => {
    const graph = startA();
    graph.links.push({
      from: { node: 'a', pin: 'Exit' },
      to: { node: 'b', pin: 'Enter' },
    });
    const { machine, level, a, b } = setup(graph, null, { a: exitAt('v') });
    a.addAsset(new Asset3D('Volume', 'v') as never);
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(true);

    level.queueEvent({ type: 'volume-enter', data: { volume: 'v' } });
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(false);
    expect(b.mounted).toBe(true);
    expect(level.mounted).toBe(true);
  });

  it('starts its graph again when it is mounted again', () => {
    const { machine, level, a } = setup(startA());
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
    const { machine } = setup(createLevelGraph([{ id: 'gone' }]));
    machine.OnLoop(0.1, 0);
    expect(warn).toHaveBeenCalledWith('Level Test has no container gone');
  });

  it('travels when the player enters a linked volume', () => {
    const graph = createSubgraph();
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
    graph.links.push(link('volume.entered', 'travel.start'));
    const travelTo = jest.fn();
    const { machine, level, a } = setup(
      startA(),
      { gameManager: { travelTo } },
      { a: graph }
    );
    a.addAsset(new Asset3D('Volume', 'v1') as never);
    a.addAsset(new Asset3D('Volume', 'v2') as never);
    machine.OnLoop(0.1, 0);

    level.queueEvent({ type: 'volume-enter', data: { volume: 'v2' } });
    level.queueEvent({ type: 'volume-exit', data: { volume: 'v1' } });
    machine.OnLoop(0.1, 0);
    expect(travelTo).not.toHaveBeenCalled();

    level.queueEvent({ type: 'volume-enter', data: { volume: 'v1' } });
    machine.OnLoop(0.1, 0);
    expect(travelTo).toHaveBeenCalledTimes(1);
    expect(travelTo).toHaveBeenCalledWith('next');
  });

  function setupMessage(params: Record<string, string | boolean>) {
    const graph = createLevelGraph([]);
    graph.nodes.push(
      { id: 'message', definitionId: MESSAGE_USER, version: 1, params },
      {
        id: 'travel',
        definitionId: TRAVEL,
        version: 1,
        params: { level: 'next' },
      }
    );
    graph.links.push(
      {
        from: { node: 'start', pin: 'start' },
        to: { node: 'message', pin: 'start' },
      },
      {
        from: { node: 'message', pin: 'exit' },
        to: { node: 'travel', pin: 'start' },
      }
    );
    const travelTo = jest.fn();
    const showMessage = jest.fn();
    const { machine, level } = setup(graph, {
      gameManager: { travelTo, showMessage },
    });
    machine.OnLoop(0.1, 0);
    const isRunning = () =>
      level.inspectGraph('')!.nodes.find(({ id }) => id === 'message')!.running;
    return { machine, level, travelTo, showMessage, isRunning };
  }

  it('shows a message, and carries on once its dialog closes', () => {
    const { machine, travelTo, showMessage } = setupMessage({
      title: 'Hello',
      message: 'One\n\nTwo',
    });
    const [message, options] = showMessage.mock.calls[0];
    expect(message).toEqual({ title: 'Hello', paragraphs: ['One', 'Two'] });
    expect(options).toMatchObject({ openModal: true, addToAssistant: true });

    machine.OnLoop(0.1, 0);
    expect(travelTo).not.toHaveBeenCalled();
    options.onClose();
    machine.OnLoop(0.1, 0);
    expect(travelTo).toHaveBeenCalledTimes(1);
  });

  it('runs a message until all its dialogs have closed', () => {
    const { machine, level, showMessage, isRunning } = setupMessage({});
    level.queueEvent({ type: 'level-start' });
    machine.OnLoop(0.1, 0);
    expect(showMessage).toHaveBeenCalledTimes(2);
    const close = (call: number) => {
      showMessage.mock.calls[call][1].onClose();
      machine.OnLoop(0.1, 0);
    };
    expect(isRunning()).toBe(true);
    close(0);
    expect(isRunning()).toBe(true);
    close(1);
    expect(isRunning()).toBe(false);
  });

  it('carries on at once from a message without a dialog', () => {
    const { travelTo, showMessage, isRunning } = setupMessage({
      image: 'https://example.com/a.png',
      openModal: false,
    });
    expect(showMessage.mock.calls[0][0].image).toBe(
      'https://example.com/a.png'
    );
    expect(travelTo).toHaveBeenCalledTimes(1);
    expect(isRunning()).toBe(false);
  });

  it('mounts a container before its graph acts on its assets', () => {
    const { machine, a } = setup(startA(), null, { a: unlocking('p') });
    const doAction = addPortal(a, 'p');
    doAction.mockImplementation(() => expect(a.mounted).toBe(true));
    machine.OnLoop(0.1, 0);
    expect(doAction).toHaveBeenCalledTimes(1);
    expect(doAction).toHaveBeenCalledWith('unlock');
  });

  it('reaches the assets of containers around a graph, and no others', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const outer = addContainer(unlocking('p-b'), 'b');
    outer.links.push(link('start.Enter', 'b.Enter'));
    const { machine, a, b } = setup(startA(), null, {
      a: outer,
      b: unlocking('p-a'),
    });
    // The level holds `b` too until its node there goes.
    const inA = addPortal(a, 'p-a');
    const inB = addPortal(b, 'p-b');
    machine.OnLoop(0.1, 0);
    expect(b.mounted).toBe(true);
    expect(inA).not.toHaveBeenCalled();
    expect(inB).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'A cannot reach an asset p-b that can unlock'
    );

    const nested = setup(createLevelGraph([{ id: 'a' }]), null, {
      a: outer,
      b: unlocking('p-a'),
    });
    const reached = addPortal(nested.a, 'p-a');
    nested.machine.OnLoop(0.1, 0);
    expect(reached).toHaveBeenCalledWith('unlock');
  });

  it('tells each graph once that the level is ready, whenever it is entered', () => {
    const travelling = (level: string, graph = createSubgraph()) => {
      graph.nodes.push(
        { id: 'ready', definitionId: LEVEL_READY, version: 1, params: {} },
        { id: 'go', definitionId: TRAVEL, version: 1, params: { level } }
      );
      graph.links.push(link('ready.ready', 'go.start'));
      return graph;
    };
    const main = travelling('main', startA());
    main.links.push(link('a.Exit', 'b.Enter'));
    const a = travelling('a', exitAt('v'));
    const travelTo = jest.fn();
    const ground = { terrainLoaded: false };
    const game = setup(
      main,
      { gameManager: { travelTo }, player: { movement: { ground } } },
      { a, b: travelling('b') }
    );
    game.a.addAsset(new Asset3D('Volume', 'v') as never);
    const loop = () => {
      for (let i = 0; i < 3; i++) game.machine.OnLoop(0.1, 0);
      return travelTo.mock.calls.map(([level]) => level);
    };
    expect(game.a.mounted).toBe(false);
    expect(loop()).toEqual([]);
    expect(game.a.mounted).toBe(true);

    ground.terrainLoaded = true;
    expect(loop()).toEqual(['main', 'a']);

    game.level.queueEvent({ type: 'volume-enter', data: { volume: 'v' } });
    expect(loop()).toEqual(['main', 'a', 'b']);
  });

  it('unmounts the containers inside one that exits', () => {
    const outer = addContainer(exitAt('v'), 'b');
    outer.links.push(link('start.Enter', 'b.Enter'));
    const { machine, level, a, b } = setup(
      createLevelGraph([{ id: 'a' }]),
      null,
      { a: outer }
    );
    a.addAsset(new Asset3D('Volume', 'v') as never);
    machine.OnLoop(0.1, 0);
    expect(b.mounted).toBe(true);
    level.queueEvent({ type: 'volume-enter', data: { volume: 'v' } });
    machine.OnLoop(0.1, 0);
    expect(a.mounted).toBe(false);
    expect(b.mounted).toBe(false);
    expect(machine.activeNodes).toEqual([level]);
  });

  it('leaves out an unknown node with a warning, and runs the rest', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const graph = startA();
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
    const graph = startA();
    graph.links[0].to.pin = 'gone';
    expect(() => setup(graph)).toThrow('Invalid graph');
  });
});
