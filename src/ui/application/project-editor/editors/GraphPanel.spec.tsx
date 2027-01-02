import 'rewild-ui/compiler/jsx';
import { GraphActivity } from 'rewild-routing';
import { Input } from 'rewild-ui';
import {
  createLevelGraph,
  getContainerGraphs,
} from 'src/core/graph/levelGraph';
import { graphStore } from 'src/ui/stores/GraphStore';
import { liveGraphStore, SAMPLE_INTERVAL } from 'src/ui/stores/LiveGraphStore';
import { projectStore } from 'src/ui/stores/ProjectStore';
import { sceneGraphStore } from 'src/ui/stores/SceneGraphStore';
import { emptySceneGraph } from 'src/test-utils';
import { GraphPanel } from './GraphPanel';
import { Properties } from './Properties';
import { PropertyValue } from './PropertyValue';

const CONTAINERS = [
  {
    id: 'c1',
    name: 'Cave',
    type: 'container',
    pod: { asset3D: [] },
    actors: [
      { id: 'p1', name: 'Door', type: 'portal' },
      { id: 'v1', name: 'Mat', type: 'trigger-volume' },
    ],
  },
];

describe('the graph editor', () => {
  let panel: GraphPanel;
  let properties: Properties;

  const all = (root: HTMLElement, selector: string) =>
    Array.from(root.shadowRoot!.querySelectorAll<HTMLElement>(selector));
  const fire = (element: HTMLElement, type: string) =>
    element.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true })
    );
  const pressKey = (key: string, shiftKey = false) =>
    all(panel, '.panel')[0].dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey, bubbles: true })
    );
  const picker = () =>
    panel.shadowRoot!.querySelector<HTMLElement>('x-node-picker');
  const rows = () => all(picker()!, '.row');
  const pick = (name: string) =>
    rows()
      .find((row) => row.querySelector('.name')!.textContent === name)!
      .click();
  const links = () =>
    graphStore.graph!.links.map(({ from, to }) => `${from.node}>${to.node}`);
  const card = (title: string) =>
    all(panel, '.node').find(
      (e) => e.querySelector('.title')!.textContent === title
    )!;
  const pin = (title: string, name: string) =>
    Array.from(card(title).querySelectorAll<HTMLElement>('.pin')).find(
      (e) => e.textContent === name
    )!;
  const details = () =>
    properties.shadow!.querySelector('x-graph-node-properties') as HTMLElement;
  const field = () =>
    details().shadowRoot!.querySelector(
      'x-property-value'
    ) as PropertyValue<any>;

  beforeEach(() => {
    projectStore.level = {
      graph: createLevelGraph(CONTAINERS),
      sceneGraph: emptySceneGraph(),
    } as never;
    (projectStore as any).syncedContainers = new Set(['c1']);
    projectStore.containerGraphs = getContainerGraphs(CONTAINERS);
    sceneGraphStore.buildTreeFromSceneGraph({
      ...emptySceneGraph(),
      containers: CONTAINERS as never,
    });
    graphStore.open([]);
    panel = (<GraphPanel />) as GraphPanel;
    properties = (<Properties />) as Properties;
    document.body.append(panel, properties);
  });

  afterEach(() => {
    document.body.replaceChildren();
    projectStore.level = null;
    projectStore.containerGraphs.clear();
    sceneGraphStore.nodes = [];
  });

  it('names nodes after their containers and draws their links', () => {
    expect(card('Cave')).toBeTruthy();
    expect(all(panel, '.link')).toHaveLength(1);
    expect(all(panel, '.order')).toHaveLength(0);
  });

  it('marks the nodes that are events', () => {
    expect(card('Level start').classList).toContain('event');
    expect(card('Cave').classList).not.toContain('event');
  });

  it('numbers the links of an output that has several', () => {
    graphStore.addNode('rewild.delay');
    fire(pin('Level start', 'start'), 'mousedown');
    fire(pin('Delay', 'start'), 'mousedown');
    expect(all(panel, '.order').map((e) => e.textContent)).toEqual(['1', '2']);
  });

  it('removes a selected link with the Delete key, and keeps its nodes', () => {
    fire(all(panel, '.link')[0], 'mousedown');
    expect(all(panel, '.link.selected')).toHaveLength(1);
    pressKey('Delete');
    expect(all(panel, '.link')).toHaveLength(0);
    expect(all(panel, '.node')).toHaveLength(2);
  });

  it('adds a node after the selected one with Shift+A', () => {
    graphStore.select('start');
    pressKey('A', true);
    expect(rows().length).toBeGreaterThan(5);
    pick('Delay');
    expect(picker()).toBeNull();
    expect(links()).toEqual(['start>delay', 'delay>c1']);
    expect(card('Delay').classList).toContain('selected');
  });

  it('adds a node at the plus at the end of the graph', () => {
    expect(all(panel, '.plus')).toHaveLength(1);
    fire(all(panel, '.plus')[0], 'mousedown');
    pick('Delay');
    expect(links()).toEqual(['start>c1', 'c1>delay']);
    expect(all(panel, '.plus')).toHaveLength(1);
  });

  it('keeps a plus when no node can be followed', () => {
    projectStore.level!.graph = { nodes: [], links: [] };
    projectStore.dispatcher.dispatch({ kind: 'changed' });
    fire(all(panel, '.plus')[0], 'mousedown');
    pick('Travel');
    expect(card('Travel')).toBeTruthy();
    expect(all(panel, '.plus')).toHaveLength(1);
  });

  it('adds a node to the end of a link dropped on the background', () => {
    fire(pin('Cave', 'Exit'), 'mousedown');
    all(panel, '.viewport')[0].dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, clientX: 50 })
    );
    const row = rows().find((e) => e.textContent!.startsWith('Trigger volume'));
    expect(row!.classList).toContain('unlinked');
    pick('Delay');
    expect(links()).toEqual(['start>c1', 'c1>delay']);
  });

  it('searches and picks with the keyboard, and closes with Escape', () => {
    const type = (key: string) =>
      picker()!
        .shadowRoot!.querySelector('.picker')!
        .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const input = () => picker()!.shadowRoot!.querySelector('x-input') as Input;

    pressKey('A', true);
    type('Escape');
    expect(picker()).toBeNull();

    pressKey('A', true);
    input().props.onInput!('next frame');
    expect(rows()).toHaveLength(1);
    type('Enter');
    expect(graphStore.selectedNodeId).toBe('next-frame');

    pressKey('A', true);
    input().props.onInput!('no such node');
    type('Enter');
    expect(picker()).toBeTruthy();
  });

  it('drops a link dragged to a node it cannot end at', () => {
    fire(pin('Cave', 'Exit'), 'mousedown');
    card('Level start').dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, clientX: 50 })
    );
    expect(graphStore.pendingPin).toBeNull();
  });

  it('pans with a drag, zooms with the wheel, and deselects on a click', () => {
    const viewport = all(panel, '.viewport')[0];
    const transform = () => all(panel, '.world')[0].style.transform;
    const mouse = (type: string, clientX: number) =>
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
    graphStore.select('start');

    viewport.dispatchEvent(mouse('mousedown', 0));
    window.dispatchEvent(mouse('mousemove', 50));
    window.dispatchEvent(mouse('mouseup', 50));
    expect(transform()).toBe('translate(82px, 32px) scale(1)');
    expect(graphStore.selectedNodeId).toBe('start');

    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    expect(transform()).toContain(`scale(${Math.exp(0.15)})`);

    viewport.dispatchEvent(mouse('mousedown', 0));
    window.dispatchEvent(mouse('mouseup', 0));
    expect(graphStore.selectedNodeId).toBeNull();
  });

  it('links pins by pressing one and then the other', () => {
    graphStore.addNode('rewild.delay');
    fire(pin('Cave', 'Exit'), 'mousedown');
    fire(pin('Cave', 'Exit'), 'mouseup');
    expect(pin('Delay', 'start').classList).toContain('linkable');
    expect(pin('Delay', 'seconds').classList).toContain('dimmed');
    fire(pin('Delay', 'start'), 'mousedown');
    expect(all(panel, '.link')).toHaveLength(2);
  });

  it('links pins by dragging', () => {
    graphStore.addNode('rewild.delay');
    fire(pin('Cave', 'Exit'), 'mousedown');
    fire(pin('Delay', 'start'), 'mouseup');
    expect(all(panel, '.link')).toHaveLength(2);
  });

  it('removes the selected node with the Delete key', () => {
    graphStore.addNode('rewild.delay');
    pressKey('Delete');
    expect(card('Delay')).toBeUndefined();
  });

  it('edits a param within its limits', () => {
    graphStore.addNode('rewild.delay');
    field().props.onChange!(4);
    expect(card('Delay').textContent).toContain('4');
    expect(field().props.value).toBe(4);
    field().props.onChange!(-2);
    expect(field().props.value).toBe(0);
    const stale = field();
    stale.props.onChange!(-2);
    expect(field()).not.toBe(stale);
    expect(field().props.value).toBe(0);
  });

  it('edits a message on several lines', () => {
    graphStore.addNode('rewild.message-user');
    const area = Array.from(
      details().shadowRoot!.querySelectorAll('x-property-value')
    )
      .map((e) => e.shadowRoot!.querySelector('textarea'))
      .find((e) => e)!;
    area.value = 'One\nTwo';
    area.dispatchEvent(new FocusEvent('blur'));
    expect(graphStore.selectedNode!.params.message).toBe('One\nTwo');
  });

  it('opens a container, and goes back along the path', () => {
    const crumbs = () => all(panel, '.crumb').map((e) => e.textContent);
    expect(crumbs()).toEqual(['Level']);
    fire(card('Cave').querySelector<HTMLElement>('.open')!, 'mousedown');
    expect(crumbs()).toEqual(['Level', 'Cave']);
    expect(card('Start')).toBeTruthy();
    expect(card('End')).toBeTruthy();
    fire(all(panel, '.crumb')[0], 'mousedown');
    expect(card('Level start')).toBeTruthy();
  });

  it('opens the graph of a container picked in the scene graph', () => {
    sceneGraphStore.setSelectedNode(sceneGraphStore.findNodeById('c1'));
    const button = properties.shadow!.querySelector('x-button') as any;
    button.props.onClick();
    expect(graphStore.path).toEqual(['c1']);
  });

  it('edits the pins of a container at its start', () => {
    graphStore.open(['c1']);
    graphStore.select('start');
    const add = () =>
      details().shadowRoot!.querySelector<HTMLElement>('[title="Add param"]')!;
    const pins = () =>
      Array.from(details().shadowRoot!.querySelectorAll('.pin'));
    expect(pins()[0].textContent).toContain('Enter');
    expect(pins()[0].querySelector('x-property-value')).toBeNull();
    fire(add(), 'mousedown');
    expect(pins()).toHaveLength(2);
    const name = () =>
      pins()[1].querySelector('x-property-value') as PropertyValue<any>;
    name().props.onChange!('door');
    expect(pin('Start', 'door')).toBeTruthy();
    name().props.onChange!('Enter');
    expect(name().props.value).toBe('door');
    fire(
      details().shadowRoot!.querySelector<HTMLElement>('[title="Remove pin"]')!,
      'mousedown'
    );
    expect(pin('Start', 'door')).toBeUndefined();
  });

  it('lists what an input sets off under it, and nowhere else', () => {
    graphStore.open(['c1']);
    graphStore.addPin('inputs');
    graphStore.select('start');
    graphStore.addNode('rewild.delay', graphStore.insertPoint);
    graphStore.select('start');
    const text = Array.from(
      details().shadowRoot!.querySelectorAll('.pin.fixed, .indented')
    ).map((e) => e.textContent);
    expect(text).toHaveLength(3);
    expect(text[1]).toBe('1. Delay ▸ start');
    expect(text[2]).toBe('No links');
  });

  it('gives a result its value under its pin', () => {
    graphStore.open(['c1']);
    graphStore.addPin('results');
    graphStore.select('end');
    const value = details().shadowRoot!.querySelector(
      '.indented x-property-value'
    ) as PropertyValue<any>;
    value.props.onChange!(7);
    expect(graphStore.selectedNode!.params).toEqual({ result: 7 });
  });

  it('marks a node that names an asset out of its reach', () => {
    graphStore.addNode('rewild.portal.unlock');
    expect(field().props.options).toEqual([{ value: '', label: 'None' }]);
    graphStore.setParam('portal-unlock', 'portal', 'p1');
    expect(card('Portal unlock').querySelector('.issue')!.textContent).toBe('');
    expect(graphStore.issues[0].message).toBe(
      'Door is in Cave, whose assets this graph cannot use'
    );
  });

  it('offers only assets of the type the param is for', () => {
    graphStore.open(['c1']);
    graphStore.addNode('rewild.portal.unlock');
    expect(field().props.options).toEqual([
      { value: '', label: 'None' },
      { value: 'p1', label: 'Door (Cave)' },
    ]);
    field().props.onChange!('p1');
    expect(card('Portal unlock').textContent).toContain('Door');
    field().props.onChange!('');
    expect(graphStore.selectedNode!.params.portal).toBeNull();
  });

  it('keeps the fields that an edit does not change', () => {
    graphStore.addNode('rewild.delay');
    const kept = field();
    graphStore.moveLink(0, 1);
    projectStore.dispatcher.dispatch({ kind: 'changed' });
    expect(field()).toBe(kept);
  });

  it('moves and removes links in the Properties panel', () => {
    graphStore.addNode('rewild.delay');
    fire(pin('Level start', 'start'), 'mousedown');
    fire(pin('Delay', 'start'), 'mousedown');
    graphStore.select('start');

    const labels = () =>
      Array.from(details().shadowRoot!.querySelectorAll('.link-label')).map(
        (e) => e.textContent
      );
    const button = (title: string) =>
      details().shadowRoot!.querySelector<HTMLElement>(
        `[title="${title}"]:not(:disabled)`
      )!;
    expect(labels()).toEqual(['1. Cave ▸ Enter', '2. Delay ▸ start']);
    fire(button('Fire earlier'), 'mousedown');
    expect(labels()).toEqual(['1. Delay ▸ start', '2. Cave ▸ Enter']);
    fire(button('Remove link'), 'mousedown');
    expect(labels()).toEqual(['1. Cave ▸ Enter']);
  });

  it('still shows a graph with a link to a missing node', () => {
    const graph = graphStore.graph!;
    const link = {
      from: { node: 'start', pin: 'start' },
      to: { node: 'gone', pin: 'start' },
    };
    projectStore.level!.graph = { ...graph, links: [link, ...graph.links] };
    projectStore.dispatcher.dispatch({ kind: 'changed' });
    expect(all(panel, '.node')).toHaveLength(2);
    expect(all(panel, '.link')).toHaveLength(1);
  });

  describe('while the level runs', () => {
    let activity: GraphActivity | null;
    const sample = () => jest.advanceTimersByTime(SAMPLE_INTERVAL);
    const flashing = () => all(panel, '.link.flash');
    const cross = (crossings: number) => ({
      ...activity!,
      links: [{ link: graphStore.graph!.links[0], crossings }],
    });

    beforeEach(() => {
      jest.useFakeTimers();
      projectStore.level!.id = 'level';
      activity = { graph: '', run: 1, links: [], nodes: [] };
      liveGraphStore.attach((levelId, graph) =>
        levelId === 'level' && activity ? { ...activity, graph } : null
      );
    });

    afterEach(() => {
      liveGraphStore.detach();
      jest.useRealTimers();
    });

    it('flashes a link each time a trigger crosses it', () => {
      sample();
      expect(flashing()).toHaveLength(0);
      activity = cross(1);
      sample();
      expect(flashing()).toHaveLength(1);

      flashing()[0].classList.remove('flash');
      sample();
      expect(flashing()).toHaveLength(0);
      activity = cross(2);
      sample();
      expect(flashing()).toHaveLength(1);
    });

    it('flashes again when the level restarts', () => {
      activity = cross(1);
      sample();
      flashing()[0].classList.remove('flash');
      activity = { ...cross(1), run: 2 };
      sample();
      expect(flashing()).toHaveLength(1);
    });

    it('does not flash what a graph did before it was opened', () => {
      sample();
      graphStore.open(['c1']);
      graphStore.addNode('rewild.delay');
      sample();
      graphStore.open([]);
      activity = cross(3);
      sample();
      expect(flashing()).toHaveLength(0);
    });

    it('shows running nodes, their progress and what params last read', () => {
      graphStore.addNode('rewild.delay');
      const before = pin('Delay', 'seconds').title;
      activity!.nodes = [
        {
          id: 'delay',
          running: true,
          progress: { elapsed: 1, total: 4 },
          params: { seconds: 4.00001 },
        },
      ];
      sample();
      const shows = () => {
        expect(card('Delay').classList).toContain('running');
        expect(card('Delay').querySelector('.remaining')!.textContent).toBe(
          '3.0 s'
        );
        expect(pin('Delay', 'seconds').title).toBe(`${before}\nLast read: 4`);
      };
      shows();
      projectStore.dispatcher.dispatch({ kind: 'changed' });
      shows();

      liveGraphStore.detach();
      expect(card('Delay').classList).not.toContain('running');
      expect(card('Delay').classList).not.toContain('timed');
      expect(pin('Delay', 'seconds').title).toBe(before);
    });
  });

  it('marks a node the game does not have', () => {
    const graph = graphStore.graph!;
    projectStore.level!.graph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        { id: 'x', definitionId: 'rewild.gone', version: 1, params: {} },
      ],
    };
    projectStore.dispatcher.dispatch({ kind: 'changed' });
    expect(card('Gone').querySelector('.issue')).toBeTruthy();
  });
});
