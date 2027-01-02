import {
  Graph,
  GraphLink,
  GraphNode,
  InsertPoint,
  isSamePin,
  NodeDefinition,
  ParamDefinition,
  PinEnd,
  PinRef,
} from 'rewild-routing';
import { Card, Component, Icon, register, theme } from 'rewild-ui';
import { containerOf } from 'src/core/graph/LevelLibrary';
import { graphStore } from 'src/ui/stores/GraphStore';
import { linkKey, liveGraphStore } from 'src/ui/stores/LiveGraphStore';
import { levelsStore } from 'src/ui/stores/LevelsStore';
import { projectStore } from 'src/ui/stores/ProjectStore';
import { sceneGraphStore } from 'src/ui/stores/SceneGraphStore';
import {
  isEvent,
  lastReadLabel,
  nodeLabels,
  pinLabel,
  valueLabel,
} from 'src/ui/utils/graphLabels';
import { layoutGraph, LinkRoute, Point } from 'src/ui/utils/layoutGraph';
import { DRAG_DISTANCE, PanZoom } from 'src/ui/utils/panZoom';
import { press } from 'src/ui/utils/press';
import { wireMiddle, wirePath } from 'src/ui/utils/wirePath';
import { NodePicker } from './NodePicker';

interface Props {}

const PLUS_SIZE = 32;

/**
 * A graph of the open level, laid out from left to right. A container's node
 * opens its graph, and the path at the top leads back. Shift+A adds a node
 * after the selected one, and the plus at each end of the graph adds one there.
 * Dragging from one pin to another links them, as does pressing one and then
 * the other. The Properties panel edits the selected node. While the level runs,
 * links flash as triggers cross them and running nodes glow.
 */
@register('x-graph-panel')
export class GraphPanel extends Component<Props> {
  init() {
    this.on(projectStore.dispatcher, () => this.render());
    this.on(graphStore.dispatcher, () => this.render());
    this.on(levelsStore.dispatcher, () => this.render());
    this.on(liveGraphStore.dispatcher, ({ crossed }) => {
      showActivity();
      for (const link of crossed) flash(wireElements.get(linkKey(link)));
    });

    const cards = new Map<string, HTMLElement>();
    const pinElements = new Map<string, HTMLElement>();
    const wireElements = new Map<string, SVGElement>();
    const pinKey = ({ node, pin }: PinRef, end: PinEnd['end']) =>
      JSON.stringify([node, end, pin]);

    /** Where the mouse went down on a pin, until it comes up. */
    let pinPress: Point | null = null;

    const pinButton = (pin: PinEnd, isData: boolean, title: string) => {
      const pending = graphStore.pendingPin;
      const isPending =
        pending?.node === pin.node &&
        pending.pin === pin.pin &&
        pending.end === pin.end;
      const state = isPending
        ? 'pending'
        : graphStore.canLinkTo(pin)
        ? 'linkable'
        : pending
        ? 'dimmed'
        : '';
      const element = (
        <button
          class={`pin ${pin.end} ${isData ? 'data' : 'trigger'} ${state}`}
          title={title}
          {...press(() => graphStore.pressPin(pin))}
          onmouseup={() => graphStore.completeLink(pin)}>
          <span class="dot" />
          <span>{pin.pin}</span>
        </button>
      ) as HTMLElement;
      pinElements.set(pinKey(pin, pin.end), element);
      return element;
    };

    const pinsOf = (
      graph: Graph,
      node: GraphNode,
      definition: NodeDefinition
    ) => {
      const end = (pin: string, end: PinEnd['end']): PinEnd => ({
        node: node.id,
        pin,
        end,
      });

      return (
        <div class="pins">
          <div class="side">
            {definition.inputs.map((name) =>
              pinButton(end(name, 'to'), false, 'Input')
            )}
            {Object.entries(definition.params).map(([name, param]) => {
              const isLinked = graph.links.some(
                ({ to }) => to.node === node.id && to.pin === name
              );
              return (
                <div class="pin-row">
                  {pinButton(end(name, 'to'), true, paramTitle(param))}
                  {!isLinked && (
                    <span class="param-value">
                      {valueLabel(graphStore.getParam(node.id, name), param)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <div class="side outgoing">
            {definition.outputs.map((name) =>
              pinButton(end(name, 'from'), false, 'Output')
            )}
            {Object.entries(definition.results).map(([name, result]) =>
              pinButton(
                end(name, 'from'),
                true,
                `Result, ${result.type}. ${result.description ?? ''}`
              )
            )}
          </div>
        </div>
      );
    };

    /** Shows which nodes run, how far they are, and what params last read. */
    const showActivity = () => {
      const { graph, graphId } = graphStore;
      const { activity } = liveGraphStore;
      const live = new Map(
        activity?.graph === graphId
          ? activity.nodes.map((node) => [node.id, node])
          : []
      );
      for (const node of graph?.nodes ?? []) {
        const card = cards.get(node.id);
        if (!card) continue;
        const now = live.get(node.id);
        const progress = now?.progress;
        card.classList.toggle('running', !!now?.running);
        card.classList.toggle('timed', !!progress);
        if (progress) {
          const { elapsed, total } = progress;
          const share = total > 0 ? elapsed / total : 1;
          card.querySelector('.remaining')!.textContent = `${Math.max(
            0,
            total - elapsed
          ).toFixed(1)} s`;
          card.querySelector<HTMLElement>('.bar')!.style.width = `${
            share * 100
          }%`;
        }
        const params = graphStore.definitionOf(node)?.params ?? {};
        for (const [name, param] of Object.entries(params)) {
          const pin = pinElements.get(
            pinKey({ node: node.id, pin: name }, 'to')
          );
          if (!pin) continue;
          const value = now?.params[name];
          const title = paramTitle(param);
          pin.title =
            !now || param.unlinkable
              ? title
              : `${title}\n${lastReadLabel(value, param)}`;
        }
      }
    };

    const flash = (element: SVGElement | undefined) => {
      if (!element) return;
      element.classList.remove('flash');
      // Reading the layout lets the animation start over.
      element.getBoundingClientRect();
      element.classList.add('flash');
    };

    const crumbs = (<div class="crumbs" />) as HTMLElement;
    const status = (<div class="status" />) as HTMLElement;

    const showPath = () => {
      const { path } = graphStore;
      const nameOf = (id: string) =>
        sceneGraphStore.findNodeById(id)?.resource?.name ?? id;
      const crumb = (name: string, depth: number) => (
        <button
          class="crumb"
          disabled={depth === path.length}
          {...press(() => graphStore.open(path.slice(0, depth)))}>
          {name}
        </button>
      );
      crumbs.replaceChildren(
        crumb('Level', 0),
        ...path.flatMap((id, i) => [
          <Icon icon="chevron-right" size="xs" />,
          crumb(nameOf(id), i + 1),
        ])
      );
    };
    const wires = (<svg class="wires" />) as unknown as SVGElement;
    const pendingWire = (
      <path class="wire pending-wire" />
    ) as unknown as SVGPathElement;
    const nodes = (<div class="nodes" />) as HTMLElement;
    const world = (
      <div class="world">
        {wires}
        {nodes}
      </div>
    ) as HTMLElement;
    const viewport = (<div class="viewport">{world}</div>) as HTMLElement;
    const view = new PanZoom(viewport, world, () => {
      if (graphStore.pendingPin) openPicker(graphStore.insertPoint);
      else graphStore.select(null);
    });

    const pickerSlot = (<div />) as HTMLElement;

    const closePicker = () => {
      pickerSlot.replaceChildren();
      graphStore.cancelLink();
      panel.focus({ preventScroll: true });
    };

    /** Asks for a node type, and adds a node of it at `at`. */
    const openPicker = (at: InsertPoint | null) => {
      if (!graphStore.graph) return;
      pickerSlot.replaceChildren(
        <NodePicker
          canLink={(id) => !at || graphStore.canInsert(id, at)}
          onPick={(id) => {
            graphStore.addNode(id, at);
            closePicker();
          }}
          onClose={closePicker}
        />
      );
    };

    /** The plus at each end of the graph, and the pin it adds a node to. */
    const pluses: { element: HTMLElement; pin: PinEnd | null }[] = [];

    const addPluses = (graph: Graph) => {
      pluses.length = 0;
      const add = (pin: PinEnd | null) => {
        const element = (
          <button
            class="plus"
            title="Add a node here"
            {...press(() => openPicker(pin && { pin, takes: [] }))}>
            <Icon icon="circle-plus" size="s" />
          </button>
        ) as HTMLElement;
        pluses.push({ element, pin });
      };

      for (const node of graph.nodes) {
        const { id } = node;
        const output = graphStore.definitionOf(node)?.outputs[0];
        const isEnd = !graph.links.some(({ from }) => from.node === id);
        if (
          output &&
          isEnd &&
          pinElements.has(pinKey({ node: id, pin: output }, 'from'))
        )
          add({ node: id, pin: output, end: 'from' });
      }
      if (!pluses.length) add(null);
    };

    let layout = layoutGraph([], []);
    /** The node last selected or linked from, which stays put on the screen. */
    let anchorId: string | null = null;
    let lastSelectedId: string | null = null;
    let shownGraphId = graphStore.graphId;
    const fit = () => view.fit(layout.width, layout.height);

    /** How far down its node a pin is, or the title when the node lacks it. */
    const pinY = (pin: PinRef, end: PinEnd['end']) => {
      const element = pinElements.get(pinKey(pin, end));
      return element ? element.offsetTop + element.offsetHeight / 2 : 14;
    };

    const showPendingWire = (mouse: Point | null) => {
      const pin = graphStore.pendingPin;
      const place = pin && layout.nodes.get(pin.node);
      if (!pin || !place || !mouse) {
        pendingWire.remove();
        return;
      }
      const isFrom = pin.end === 'from';
      const start = {
        x: place.x + (isFrom ? cards.get(pin.node)!.offsetWidth : 0),
        y: place.y + pinY(pin, pin.end),
      };
      const points = isFrom ? [start, mouse] : [mouse, start];
      pendingWire.setAttribute('d', wirePath({ points, isReturn: false }));
      if (!pendingWire.parentNode) wires.appendChild(pendingWire);
    };

    const wire = (
      link: GraphLink,
      route: LinkRoute,
      isData: boolean
    ): SVGElement => {
      const { selectedLink, selectedNodeId } = graphStore;
      const isActive =
        link.from.node === selectedNodeId || link.to.node === selectedNodeId;
      const state =
        link === selectedLink
          ? 'selected'
          : isActive && !selectedLink
          ? 'active'
          : '';
      const path = wirePath(route);
      const element = (
        <g class={`link ${isData ? 'data' : 'trigger'} ${state}`}>
          <path class="wire-hit" d={path} />
          <path class="wire" d={path} />
        </g>
      ) as unknown as SVGElement;
      return Object.assign(
        element,
        press(() => graphStore.selectLink(link))
      );
    };

    const showWires = (links: GraphLink[]) => {
      const elements: SVGElement[] = [];
      wireElements.clear();
      links.forEach((link, i) => {
        const isData = !!pinElements
          .get(pinKey(link.to, 'to'))
          ?.classList.contains('data');
        const element = wire(link, layout.routes[i], isData);
        elements.push(element);
        wireElements.set(linkKey(link), element);

        const siblings = links.filter(({ from }) => isSamePin(from, link.from));
        if (isData || siblings.length < 2) return;
        const { x, y } = wireMiddle(layout.routes[i]);
        nodes.append(
          <span
            class="order"
            title="The order the output fires its links in"
            style={`left: ${x}px; top: ${y}px`}>
            {siblings.indexOf(link) + 1}
          </span>
        );
      });
      for (const route of layout.routes.slice(links.length))
        elements.push(
          (
            <path class="wire plus-wire" d={wirePath(route)} />
          ) as unknown as SVGElement
        );
      wires.replaceChildren(...elements);
    };

    const plusId = (index: number) => `plus ${index}`;

    /**
     * Places the cards from their size on the page, and joins them. The view
     * follows the node being worked on, so an edit does not move it away.
     */
    const place = (graph: Graph) => {
      const before = layout.nodes;
      const previousId = anchorId;
      const links = graph.links.filter(
        ({ from, to }) => cards.has(from.node) && cards.has(to.node)
      );
      const plusLinks = pluses.flatMap(({ pin }, i) =>
        pin ? [{ pin, to: plusId(i) }] : []
      );
      layout = layoutGraph(
        [
          ...graph.nodes.map(({ id }) => {
            const { offsetWidth, offsetHeight } = cards.get(id)!;
            return { id, width: offsetWidth, height: offsetHeight };
          }),
          ...pluses.map((_, i) => ({
            id: plusId(i),
            width: PLUS_SIZE,
            height: PLUS_SIZE,
          })),
        ],
        [
          ...links.map(({ from, to }) => ({
            from: from.node,
            to: to.node,
            fromY: pinY(from, 'from'),
            toY: pinY(to, 'to'),
          })),
          ...plusLinks.map(({ pin, to }) => ({
            from: pin.node,
            to,
            fromY: pinY(pin, 'from'),
            toY: PLUS_SIZE / 2,
          })),
        ]
      );
      const elements = new Map(cards);
      pluses.forEach(({ element }, i) => elements.set(plusId(i), element));
      for (const [id, { x, y }] of layout.nodes) {
        const { style } = elements.get(id)!;
        style.left = `${x}px`;
        style.top = `${y}px`;
      }
      showWires(links);

      const { pendingPin, selectedNodeId } = graphStore;
      if (pendingPin) anchorId = pendingPin.node;
      else if (selectedNodeId !== lastSelectedId) anchorId = selectedNodeId;
      lastSelectedId = selectedNodeId;

      const keepInPlace = (id: string | null) => {
        const old = id !== null && before.get(id);
        const now = id !== null && layout.nodes.get(id);
        if (!old || !now) return false;
        view.shift(old.x - now.x, old.y - now.y);
        return true;
      };
      if (keepInPlace(anchorId)) return;
      keepInPlace(previousId);
      const added = anchorId !== null && layout.nodes.get(anchorId);
      if (!added) return;
      const { offsetWidth, offsetHeight } = cards.get(anchorId!)!;
      view.reveal(added, offsetWidth, offsetHeight);
    };

    viewport.addEventListener('mousemove', (e) => {
      if (graphStore.pendingPin)
        showPendingWire(view.toWorld(e.clientX, e.clientY));
    });
    // A link dragged to a node it cannot end at is dropped. One dragged to the
    // background ends at a new node.
    viewport.addEventListener('mouseup', (e) => {
      const from = pinPress;
      pinPress = null;
      if (
        !from ||
        !graphStore.pendingPin ||
        Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_DISTANCE
      )
        return;
      if ((e.target as Element).closest('.node')) graphStore.cancelLink();
      else openPicker(graphStore.insertPoint);
    });

    /** Shows the whole graph once the page has laid the panel out. */
    const fitSoon = () =>
      requestAnimationFrame(() => {
        if (!this.isConnected) return;
        this.render();
        fit();
      });
    this.on(projectStore.dispatcher, (event) => {
      if (event.kind === 'loading-completed') fitSoon();
    });
    this.onMount = fitSoon;
    this.onCleanup = () => view.dispose();

    const onKeyDown = (e: KeyboardEvent) => {
      const { selectedNodeId, pendingPin } = graphStore;
      if (e.key === 'Escape' && pendingPin) graphStore.cancelLink();
      else if (e.key === 'Escape' && selectedNodeId) graphStore.select(null);
      else if (e.key === 'Delete' && selectedNodeId)
        graphStore.removeSelected();
      else if (e.key.toLowerCase() === 'a' && e.shiftKey)
        openPicker(graphStore.insertPoint);
      else if (e.key === 'f' && !e.ctrlKey && !e.metaKey) fit();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };

    const panel = (
      <div
        class="panel"
        tabIndex={-1}
        onkeydown={onKeyDown}
        onmousedown={(e) => {
          const pin = (e.target as Element).closest('.pin');
          pinPress =
            pin && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
          // An open dialog keeps the focus it took.
          if (!pickerSlot.firstChild) panel.focus({ preventScroll: true });
        }}>
        {viewport}
        <div class="info">
          {crumbs}
          {status}
        </div>
        <div class="tools">
          <button
            title="Add a node after the selected one (Shift+A)"
            {...press(() => openPicker(graphStore.insertPoint))}>
            Add
          </button>
          <button title="Show the whole graph (F)" {...press(fit)}>
            Fit
          </button>
        </div>
      </div>
    ) as HTMLElement;

    const html = (
      <Card stretched css={CardCss}>
        {panel}
        {pickerSlot}
      </Card>
    );

    return () => {
      const { graph, graphId, pendingPin, selectedNodeId } = graphStore;
      if (graphId !== shownGraphId) {
        shownGraphId = graphId;
        layout = layoutGraph([], []);
        anchorId = lastSelectedId = null;
        fitSoon();
      }
      showPath();
      cards.clear();
      pinElements.clear();
      status.textContent = '';
      showPendingWire(null);

      if (!graph) {
        nodes.replaceChildren();
        wires.replaceChildren();
      } else {
        const labels = nodeLabels(graph);
        const { issues } = graphStore;

        for (const node of graph.nodes) {
          const definition = graphStore.definitionOf(node);
          const container = containerOf(node);
          const isEventNode = !!definition && isEvent(definition);
          const isUsable = definition?.version === node.version;
          const messages = issues
            .filter((issue) => issue.node === node.id)
            .map((issue) => issue.message);
          cards.set(
            node.id,
            (
              <div
                class={`node ${isEventNode ? 'event' : ''} ${
                  node.id === selectedNodeId ? 'selected' : ''
                }`}
                {...press(() => graphStore.select(node.id))}>
                <div class="header">
                  <button class="title" title={definition?.description ?? ''}>
                    {isEventNode && <Icon icon="zap" size="xs" />}
                    <span class="label">{labels.get(node.id)}</span>
                    {messages.length > 0 && (
                      <span class="issue" title={messages.join('\n')}>
                        <Icon icon="triangle-alert" size="xs" />
                      </span>
                    )}
                  </button>
                  {container !== null &&
                    projectStore.containerGraphs.has(container) && (
                      <button
                        class="open"
                        title="Open this container's graph"
                        {...press(() =>
                          graphStore.open([...graphStore.path, container])
                        )}>
                        <Icon icon="folder-open" size="xs" />
                      </button>
                    )}
                </div>
                {isUsable && pinsOf(graph, node, definition!)}
                <div class="progress">
                  <span class="remaining" />
                  <div class="bar" />
                </div>
              </div>
            ) as HTMLElement
          );
        }

        if (pendingPin)
          status.textContent = `Linking ${pinLabel(
            labels,
            pendingPin
          )}. Press a pin to link it to, or the background to add a node. Escape cancels.`;

        addPluses(graph);
        nodes.replaceChildren(
          ...cards.values(),
          ...pluses.map(({ element }) => element)
        );
        place(graph);
        showActivity();
      }

      return html;
    };
  }

  getStyle() {
    return StyledGraphPanel;
  }
}

function paramTitle({ type, description }: ParamDefinition): string {
  return `Param, ${type}. ${description ?? ''}`;
}

const CardCss = css`
  :host {
    padding: 0;
  }
`;

const StyledGraphPanel = cssStylesheet(css`
  :host {
    display: block;
    height: 100%;
    box-sizing: border-box;
  }

  .panel {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    outline: none;
    font-family: var(--font-family);
    font-size: 13px;
    user-select: none;
  }

  button {
    font: inherit;
    color: inherit;
    background: transparent;
    border: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid ${theme.colors.primary400};
  }

  .viewport {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    cursor: grab;
    background-image: radial-gradient(
      ${theme.colors.subtle500} 1px,
      transparent 1px
    );
  }

  .viewport.panning,
  .viewport.panning * {
    cursor: grabbing;
  }

  .world {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
  }

  .wires {
    position: absolute;
    left: 0;
    top: 0;
    width: 1px;
    height: 1px;
    overflow: visible;
  }

  .link {
    cursor: pointer;
  }

  .wire,
  .wire-hit {
    fill: none;
  }

  .wire {
    stroke: ${theme.colors.onSurfaceLight};
    stroke-width: 2;
    pointer-events: none;
  }

  .wire-hit {
    stroke: transparent;
    stroke-width: 14;
    pointer-events: stroke;
  }

  .link.data .wire {
    stroke: ${theme.colors.secondary400};
    stroke-dasharray: 5 4;
  }

  .link.active .wire {
    stroke-width: 3;
  }

  .link:hover .wire,
  .link.selected .wire,
  .pending-wire {
    stroke: ${theme.colors.primary400};
    stroke-width: 3;
  }

  .link.flash .wire {
    animation: flash 0.6s ease-out;
  }

  @keyframes flash {
    from {
      stroke: ${theme.colors.warning400};
      stroke-width: 7;
    }
  }

  .order {
    position: absolute;
    transform: translate(-50%, -50%);
    min-width: 16px;
    box-sizing: border-box;
    padding: 0 4px;
    border: 1px solid ${theme.colors.onSurfaceBorder};
    border-radius: 8px;
    font-size: 11px;
    line-height: 14px;
    text-align: center;
    background: ${theme.colors.surface};
    pointer-events: none;
  }

  .info,
  .tools {
    position: absolute;
    top: ${theme.space.s};
  }

  .info {
    left: ${theme.space.s};
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: ${theme.space.xs};
    pointer-events: none;
  }

  .crumbs {
    display: flex;
    align-items: center;
    pointer-events: auto;
  }

  .crumb:disabled {
    font-weight: 600;
    cursor: default;
  }

  .status,
  .crumbs,
  .tools button {
    padding: ${theme.space.xs} ${theme.space.s};
    border-radius: ${theme.sizes.radius};
    background: ${theme.colors.subtle400};
  }

  .status:empty {
    display: none;
  }

  .tools {
    right: ${theme.space.s};
    display: flex;
    gap: ${theme.space.xs};
  }

  .tools button:hover {
    background: ${theme.colors.subtle500};
  }

  .plus {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: ${PLUS_SIZE}px;
    height: ${PLUS_SIZE}px;
    border: 1px dashed ${theme.colors.onSurfaceBorder};
    border-radius: ${theme.sizes.radius};
    background: ${theme.colors.surface};
  }

  .plus:hover {
    border-color: ${theme.colors.primary400};
  }

  .plus x-icon {
    color: ${theme.colors.onSurfaceLight};
  }

  .plus:hover x-icon {
    color: ${theme.colors.primaryText};
  }

  .plus-wire {
    stroke-dasharray: 3 5;
    opacity: 0.5;
  }

  .node {
    position: absolute;
    width: max-content;
    min-width: 160px;
    border: 1px solid ${theme.colors.onSurfaceBorder};
    border-radius: ${theme.sizes.radius};
    background: ${theme.colors.surface};
    cursor: pointer;
  }

  .node.event {
    border-color: ${theme.colors.success500};
    border-top-left-radius: 14px;
    border-top-right-radius: 14px;
  }

  .node.selected {
    border-color: ${theme.colors.primary400};
    box-shadow: 0 0 0 1px ${theme.colors.primary400};
  }

  .node.running {
    border-color: ${theme.colors.warning400};
    box-shadow: 0 0 14px 3px ${theme.colors.warning400};
  }

  .node.selected.running {
    border-color: ${theme.colors.primary400};
    box-shadow: 0 0 0 1px ${theme.colors.primary400},
      0 0 14px 4px ${theme.colors.warning400};
  }

  /* Above the card, so it covers no pins and does not change the layout. */
  .progress {
    display: none;
    position: absolute;
    left: 0;
    right: 0;
    bottom: 100%;
    padding-bottom: 3px;
    font-size: 11px;
    line-height: 16px;
    text-align: right;
    pointer-events: none;
  }

  .node.timed .progress {
    display: block;
  }

  .bar {
    height: 3px;
    border-radius: 2px;
    background: ${theme.colors.warning400};
    transition: width 0.1s linear;
  }

  .header {
    display: flex;
    background: ${theme.colors.subtle400};
  }

  .title {
    display: flex;
    flex: 1;
    align-items: center;
    gap: ${theme.space.s};
    padding: ${theme.space.xs} ${theme.space.s};
    font-weight: 600;
  }

  .open {
    display: flex;
    align-items: center;
    padding: 0 ${theme.space.s};
  }

  .open:hover {
    background: ${theme.colors.subtle500};
  }

  .label {
    flex: 1;
  }

  .issue x-icon {
    color: ${theme.colors.error400};
  }

  .event .header {
    border-radius: 13px 13px 0 0;
    color: white;
    background: ${theme.colors.success500};
  }

  .event .title x-icon {
    color: white;
  }

  .pins {
    display: flex;
    justify-content: space-between;
    gap: ${theme.space.l};
    padding: ${theme.space.s} 0;
  }

  .side {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: ${theme.space.xs};
  }

  .outgoing {
    align-items: flex-end;
  }

  .pin-row {
    display: flex;
    align-items: center;
    gap: ${theme.space.s};
  }

  .pin {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0;
    border-radius: ${theme.sizes.radius};
  }

  .pin.from {
    flex-direction: row-reverse;
  }

  /* The dot sits on the edge of the card, where wires meet it. */
  .pin.to .dot {
    margin-left: -5px;
  }

  .pin.from .dot {
    margin-right: -5px;
  }

  .pin:hover {
    background: ${theme.colors.subtle400};
  }

  .dot {
    width: 10px;
    height: 10px;
    background: ${theme.colors.onSurfaceLight};
  }

  .trigger .dot {
    clip-path: polygon(0 0, 100% 50%, 0 100%);
  }

  .pin.data .dot {
    background: ${theme.colors.secondary400};
    border-radius: 50%;
  }

  .pin.pending {
    background: ${theme.colors.primary400};
    color: ${theme.colors.onPrimary400};
  }

  .pin.pending .dot {
    background: ${theme.colors.onPrimary400};
  }

  .pin.linkable {
    box-shadow: 0 0 0 1px ${theme.colors.primary400};
  }

  .pin.linkable .dot {
    background: ${theme.colors.primary400};
  }

  .pin.dimmed {
    opacity: 0.4;
  }

  .param-value {
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: ${theme.colors.onSurfaceLight};
  }
`);
