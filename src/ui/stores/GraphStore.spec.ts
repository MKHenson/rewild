import 'rewild-ui/compiler/jsx';
import { createLevelGraph } from 'src/core/graph/levelGraph';
import { createSubgraph, PinEnd } from 'rewild-routing';
import { graphStore } from './GraphStore';
import { projectStore } from './ProjectStore';
import { sceneGraphStore } from './SceneGraphStore';

const from = (node: string, pin: string): PinEnd => ({
  node,
  pin,
  end: 'from',
});
const to = (node: string, pin: string): PinEnd => ({ node, pin, end: 'to' });

const links = () =>
  graphStore.graph!.links.map(
    (link) =>
      `${link.from.node}.${link.from.pin}>${link.to.node}.${link.to.pin}`
  );

describe('GraphStore', () => {
  beforeEach(() => {
    projectStore.level = { graph: createLevelGraph([]) } as never;
    projectStore.dirty = false;
    graphStore.open([]);
  });

  afterEach(() => {
    projectStore.level = null;
    projectStore.containerGraphs.clear();
  });

  it('adds a node, selects it and marks the level unsaved', () => {
    graphStore.addNode('rewild.delay');
    expect(graphStore.selectedNode).toMatchObject({
      id: 'delay',
      definitionId: 'rewild.delay',
    });
    expect(projectStore.dirty).toBe(true);
  });

  it('has a new node selected by the time it is announced', () => {
    let selected: string | null = null;
    const listener = () => (selected ??= graphStore.selectedNodeId);
    projectStore.dispatcher.add(listener);
    graphStore.addNode('rewild.delay');
    projectStore.dispatcher.remove(listener);
    expect(selected).toBe('delay');
  });

  it('inserts after the selected node, and again after the new one', () => {
    graphStore.addNode('rewild.delay', {
      pin: from('start', 'start'),
      takes: [],
    });
    graphStore.select('start');
    graphStore.addNode('rewild.next-frame', graphStore.insertPoint);
    graphStore.addNode('rewild.branch', graphStore.insertPoint);
    expect(links()).toEqual([
      'start.start>next-frame.start',
      'next-frame.next>branch.start',
      'branch.true>delay.start',
    ]);
  });

  it('inserts in the middle of the selected link', () => {
    const at = { pin: from('start', 'start'), takes: [] };
    graphStore.addNode('rewild.delay', at);
    graphStore.addNode('rewild.branch', at);
    graphStore.selectLink(graphStore.graph!.links[1]);
    graphStore.addNode('rewild.next-frame', graphStore.insertPoint);
    expect(links()).toEqual([
      'start.start>delay.start',
      'start.start>next-frame.start',
      'next-frame.next>branch.start',
    ]);
  });

  it('has nowhere to insert after a node without outputs', () => {
    expect(graphStore.insertPoint).toBeNull();
    graphStore.addNode('rewild.travel');
    expect(graphStore.insertPoint).toBeNull();
  });

  it('links two pins pressed in either order', () => {
    graphStore.addNode('rewild.delay');
    graphStore.pressPin(from('start', 'start'));
    graphStore.pressPin(to('delay', 'start'));
    graphStore.pressPin(to('delay', 'restart'));
    graphStore.pressPin(from('delay', 'finished'));
    expect(links()).toEqual([
      'start.start>delay.start',
      'delay.finished>delay.restart',
    ]);
    expect(graphStore.pendingPin).toBeNull();
  });

  it('starts again from a pin the link cannot end at', () => {
    graphStore.addNode('rewild.delay');
    graphStore.pressPin(from('start', 'start'));
    expect(graphStore.canLinkTo(to('delay', 'seconds'))).toBe(false);
    graphStore.pressPin(to('delay', 'seconds'));
    expect(links()).toEqual([]);
    expect(graphStore.pendingPin).toEqual(to('delay', 'seconds'));
  });

  it('cancels a link at the pin it started from', () => {
    graphStore.pressPin(from('start', 'start'));
    graphStore.pressPin(from('start', 'start'));
    expect(graphStore.pendingPin).toBeNull();
  });

  it('clears the selection when its node is removed', () => {
    graphStore.addNode('rewild.delay');
    graphStore.removeNode('delay');
    expect(graphStore.selectedNodeId).toBeNull();
    expect(graphStore.graph!.nodes.map((node) => node.id)).toEqual(['start']);
  });

  it('gives way to a selection in the scene graph, and takes it back', () => {
    const resource = { id: 'a', name: 'A', type: 'actor' };
    graphStore.select('start');
    sceneGraphStore.setSelectedNode({ name: 'A', resource } as never);
    expect(graphStore.selectedNodeId).toBeNull();

    graphStore.select('start');
    expect(sceneGraphStore.selectedResource).toBeNull();
    expect(graphStore.selectedNodeId).toBe('start');
  });

  describe('containers', () => {
    beforeEach(() => {
      projectStore.level!.graph = createLevelGraph([{ id: 'a' }]);
      for (const id of ['a', 'b'])
        projectStore.containerGraphs.set(id, createSubgraph());
      graphStore.open(['a']);
    });

    const levelNode = () =>
      projectStore.level!.graph!.nodes.find((node) => node.id === 'a')!;

    it('edits the graph of the open container', () => {
      graphStore.addNode('rewild.delay', graphStore.insertPoint);
      expect(graphStore.graph!.nodes.map((node) => node.id)).toEqual([
        'start',
        'end',
        'delay',
      ]);
      expect(projectStore.level!.graph!.nodes).toHaveLength(2);
      expect(projectStore.dirty).toBe(true);
    });

    it('goes back to the last container that is still there', () => {
      graphStore.open(['a', 'b']);
      projectStore.containerGraphs.delete('b');
      expect(graphStore.graphId).toBe('a');
      projectStore.containerGraphs.delete('a');
      expect(graphStore.graph).toBe(projectStore.level!.graph);
    });

    it('keeps the start and end, and adds no others', () => {
      graphStore.removeNode('start');
      graphStore.addNode('rewild.end');
      graphStore.addNode('rewild.level-start');
      expect(graphStore.graph!.nodes.map((node) => node.id)).toEqual([
        'start',
        'end',
      ]);
    });

    it('refuses a container inside itself, directly or through others', () => {
      const nest = (id: string) => {
        graphStore.addNode('rewild.container');
        graphStore.setParam('container', 'container', id);
        return graphStore.findNode('container')!.params.container ?? null;
      };
      expect(nest('a')).toBeNull();
      graphStore.setParam('container', 'container', 'b');
      graphStore.open(['a', 'b']);
      expect(nest('a')).toBeNull();
    });

    it('shows a new pin on the nodes of the container', () => {
      expect(graphStore.addPin('params')).toBe('param');
      expect(graphStore.addPin('inputs')).toBe('input');
      expect(graphStore.addPin('inputs')).toBe('input-2');
      expect(
        graphStore.definitionOf(graphStore.findNode('start')!)
      ).toMatchObject({
        outputs: ['Enter', 'input', 'input-2'],
        results: { param: { type: 'number' } },
      });
      graphStore.open([]);
      expect(graphStore.definitionOf(levelNode())).toMatchObject({
        inputs: ['Enter', 'input', 'input-2'],
        params: { param: { type: 'number' } },
      });
    });

    it('takes links and values along when a pin is renamed', () => {
      graphStore.addPin('inputs');
      graphStore.addPin('params');
      graphStore.addNode('rewild.delay');
      graphStore.pressPin(from('start', 'input'));
      graphStore.pressPin(to('delay', 'start'));
      graphStore.pressPin(from('start', 'param'));
      graphStore.pressPin(to('delay', 'seconds'));
      graphStore.open([]);
      graphStore.pressPin(from('start', 'start'));
      graphStore.pressPin(to('a', 'input'));
      graphStore.setParam('a', 'param', 4);

      graphStore.open(['a']);
      expect(graphStore.renamePin('inputs', 'input', ' poke ')).toBe(true);
      expect(graphStore.renamePin('params', 'param', 'wait')).toBe(true);
      expect(links()).toEqual([
        'start.poke>delay.start',
        'start.wait>delay.seconds',
      ]);
      graphStore.open([]);
      expect(links()).toEqual(['start.start>a.Enter', 'start.start>a.poke']);
      expect(levelNode().params).toEqual({ container: 'a', wait: 4 });
      expect(graphStore.issues).toEqual([]);
    });

    it('refuses names that are taken, and changes to Enter and Exit', () => {
      graphStore.addPin('inputs');
      graphStore.addPin('params');
      const rename = (name: string) =>
        graphStore.renamePin('params', 'param', name);
      expect(rename('input')).toBe(false);
      expect(rename('container')).toBe(false);
      expect(rename(' ')).toBe(false);
      expect(graphStore.renamePin('inputs', 'Enter', 'go')).toBe(false);
      graphStore.removePin('outputs', 'Exit');
      expect(graphStore.graph!.signature!.outputs).toEqual(['Exit']);
    });

    it('drops links and values that no longer fit a pin', () => {
      graphStore.addPin('params');
      graphStore.addNode('rewild.delay');
      graphStore.pressPin(from('start', 'param'));
      graphStore.pressPin(to('delay', 'seconds'));
      graphStore.open([]);
      graphStore.setParam('a', 'param', 4);

      graphStore.open(['a']);
      graphStore.setPinType('params', 'param', 'vec3');
      expect(links()).toEqual([]);
      expect(levelNode().params).toEqual({ container: 'a' });

      graphStore.removePin('params', 'param');
      expect(graphStore.graph!.signature!.params).toEqual({});
    });

    it('drops links when a node comes to stand for another container', () => {
      graphStore.addPin('inputs');
      graphStore.open([]);
      graphStore.pressPin(from('start', 'start'));
      graphStore.pressPin(to('a', 'input'));
      graphStore.setParam('a', 'container', 'b');
      expect(links()).toEqual(['start.start>a.Enter']);
    });
  });

  it('leaves the level saved when an edit changes nothing', () => {
    graphStore.addNode('rewild.delay');
    projectStore.dirty = false;
    graphStore.setParam('delay', 'seconds', 1);
    graphStore.moveLink(0, 1);
    expect(projectStore.dirty).toBe(false);
  });
});
