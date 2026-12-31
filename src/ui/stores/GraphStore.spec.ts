import 'rewild-ui/compiler/jsx';
import { createLevelGraph } from 'src/core/graph/levelGraph';
import { PinEnd } from 'rewild-routing';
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
    graphStore.select(null);
  });

  afterEach(() => {
    projectStore.level = null;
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

  it('leaves the level saved when an edit changes nothing', () => {
    graphStore.addNode('rewild.delay');
    projectStore.dirty = false;
    graphStore.setParam('delay', 'seconds', 1);
    graphStore.moveLink(0, 1);
    expect(projectStore.dirty).toBe(false);
  });
});
