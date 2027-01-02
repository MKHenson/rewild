import { Dispatcher } from 'rewild-common';
import {
  addLink,
  checkLink,
  createGraphNode,
  getParam,
  Graph,
  GraphLink,
  GraphNode,
  GraphIssue,
  insertNode,
  InsertPoint,
  isBoundaryNode,
  isFixedPin,
  isFreeName,
  isSamePin,
  MAIN_GRAPH,
  makeLink,
  moveLink,
  PinEnd,
  PinKind,
  pinNames,
  PinSignature,
  PinType,
  PinValue,
  removeLink,
  removeNode,
  renamePin,
  renameSignaturePin,
  repairNode,
  setParam,
  setSignaturePin,
  signatureOf,
  START,
  END,
  validateGraph,
} from 'rewild-routing';
import { findReach, isInside } from 'src/core/graph/containerTree';
import {
  CONTAINER,
  CONTAINER_PARAM,
  LEVEL_START,
} from 'src/core/graph/gameNodes';
import { containerOf, LevelLibrary } from 'src/core/graph/LevelLibrary';
import { projectStore } from './ProjectStore';
import { sceneGraphStore } from './SceneGraphStore';

export type GraphStoreEvents = { kind: 'changed' };

const NEW_PIN_NAMES: Record<PinKind, string> = {
  inputs: 'input',
  outputs: 'output',
  params: 'param',
  results: 'result',
};

/**
 * Edits a graph of the open level: the level's own, or that of the container
 * opened last. The graphs are kept in `projectStore` and an edit is announced
 * there. This store announces only which graph is open, what is selected and
 * the link being made.
 */
export class GraphStore {
  selectedNodeId: string | null = null;
  /** The link picked in the graph. The node that Properties lists it on is selected too. */
  selectedLink: GraphLink | null = null;
  /** The pin a new link starts at, while its other end is being chosen. */
  pendingPin: PinEnd | null = null;
  /** The node types that the level's graphs can use, with their pins. */
  readonly library = new LevelLibrary(
    (id) => projectStore.containerGraphs.get(id) ?? null
  );
  private opened: string[] = [];

  readonly dispatcher = new Dispatcher<GraphStoreEvents>();

  constructor() {
    projectStore.dispatcher.add((event) => {
      if (event.kind === 'loading-completed') this.open([]);
    });
    sceneGraphStore.dispatcher.add((event) => {
      if (event.kind === 'resource-selected' && event.node) this.select(null);
    });
  }

  /** The containers opened to get to the open graph, outermost first. */
  get path(): string[] {
    const { containerGraphs } = projectStore;
    const gone = this.opened.findIndex((id) => !containerGraphs.has(id));
    return gone < 0 ? this.opened : this.opened.slice(0, gone);
  }

  /** The id of the open graph: a container's, or `MAIN_GRAPH`. */
  get graphId(): string {
    const { path } = this;
    return path[path.length - 1] ?? MAIN_GRAPH;
  }

  get graph(): Graph | null {
    return projectStore.graphs.get(this.graphId) ?? null;
  }

  /** The containers whose assets the open graph can use. */
  get reach(): ReadonlySet<string> {
    return findReach(projectStore.graphs).get(this.graphId) ?? new Set();
  }

  /** Everything wrong with the open graph. */
  get issues(): GraphIssue[] {
    const { graph, library, reach } = this;
    if (!graph) return [];
    const issues = validateGraph(graph, library);
    for (const node of graph.nodes) {
      const definition = library.definitionOf(node, graph);
      for (const [pin, param] of Object.entries(definition?.params ?? {})) {
        const id = param.type === 'asset' && node.params[pin];
        const isLinked = graph.links.some(({ to }) =>
          isSamePin(to, { node: node.id, pin })
        );
        const asset =
          id && !isLinked && sceneGraphStore.findNodeById(id as string);
        const container = asset && asset.parent?.resource;
        if (!container || reach.has(container.id)) continue;
        issues.push({
          reason: 'out-of-reach',
          message: `${asset.resource!.name} is in ${
            container.name
          }, whose assets this graph cannot use`,
          node: node.id,
          pin,
        });
      }
    }
    return issues;
  }

  /** Shows the graph of the last container in `path`, or the level's when empty. */
  open(path: string[]) {
    this.opened = path;
    this.select(null);
  }

  /** True when the open graph can hold a container: one that does not hold it. */
  canHold(container: string): boolean {
    return !isInside(projectStore.graphs, this.graphId, container);
  }

  /** True when nodes of this type can be added to the open graph. */
  canAdd(definitionId: string): boolean {
    if (definitionId === START || definitionId === END) return false;
    return definitionId !== LEVEL_START || this.graphId === MAIN_GRAPH;
  }

  definitionOf(node: GraphNode) {
    return this.graph && this.library.definitionOf(node, this.graph);
  }

  get selectedNode(): GraphNode | null {
    return this.findNode(this.selectedNodeId);
  }

  findNode(id: string | null): GraphNode | null {
    return this.graph?.nodes.find((node) => node.id === id) ?? null;
  }

  /** Selects a node in place of anything selected in the scene graph. */
  select(id: string | null) {
    if (id !== null) sceneGraphStore.setSelectedNode(null);
    this.selectedNodeId = id;
    this.selectedLink = null;
    this.pendingPin = null;
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Selects a link, with the node whose output or param it belongs to. */
  selectLink(link: GraphLink) {
    const target = this.findNode(link.to.node);
    const isData = !!target && !!this.definitionOf(target)?.params[link.to.pin];
    this.select(isData ? link.to.node : link.from.node);
    this.selectedLink = link;
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Removes the selected link, or the selected node when there is none. */
  removeSelected() {
    const index = this.selectedLink
      ? this.graph?.links.indexOf(this.selectedLink) ?? -1
      : -1;
    if (index >= 0) this.removeLink(index);
    else if (this.selectedNodeId !== null) this.removeNode(this.selectedNodeId);
  }

  /**
   * Where a new node goes: the end of the link being made, the middle of the
   * selected link, or after the selected node, by its first output.
   */
  get insertPoint(): InsertPoint | null {
    if (this.pendingPin) return { pin: this.pendingPin, takes: [] };
    if (this.selectedLink)
      return {
        pin: { ...this.selectedLink.from, end: 'from' },
        takes: [this.selectedLink],
      };

    const node = this.selectedNode;
    const output = node && this.definitionOf(node)?.outputs[0];
    if (!node || !output) return null;
    const pin: PinEnd = { node: node.id, pin: output, end: 'from' };
    const takes = this.graph!.links.filter(({ from }) => isSamePin(from, pin));
    return { pin, takes };
  }

  /** Adds a node of the given type and selects it. */
  addNode(definitionId: string, at: InsertPoint | null = null) {
    const inserted = this.insert(definitionId, at);
    if (!inserted) return;
    // Selected first, so whoever draws the new node knows to show it.
    this.selectedNodeId = inserted.node.id;
    this.selectedLink = null;
    this.pendingPin = null;
    this.apply(inserted.graph);
    this.select(inserted.node.id);
  }

  /** True when a new node of this type would be linked at `at`. */
  canInsert(definitionId: string, at: InsertPoint): boolean {
    return !!this.insert(definitionId, at)?.isLinked;
  }

  removeNode(id: string) {
    const node = this.findNode(id);
    if (!this.graph || !node || isBoundaryNode(node)) return;
    this.apply(removeNode(this.graph, id));
    if (this.pendingPin?.node === id) this.pendingPin = null;
    if (this.selectedNodeId === id) this.select(null);
  }

  getParam(nodeId: string, name: string): PinValue {
    const node = this.findNode(nodeId);
    const definition = node && this.definitionOf(node);
    return definition?.params[name] ? getParam(node!, name, definition) : null;
  }

  setParam(nodeId: string, name: string, value: PinValue) {
    const node = this.findNode(nodeId);
    if (!this.graph || !node) return;
    const isContainer =
      node.definitionId === CONTAINER && name === CONTAINER_PARAM;
    if (isContainer && value !== null && !this.canHold(value as string)) return;
    this.apply(setParam(this.graph, nodeId, name, value, this.library));
  }

  /** Adds a pin to the open container, and gives its name. */
  addPin(kind: PinKind): string | null {
    const { graph } = this;
    if (!graph) return null;
    const base = NEW_PIN_NAMES[kind];
    let name = base;
    for (let i = 2; !this.isFreePinName(kind, name); i++) name = `${base}-${i}`;
    this.editSignature(kind, (signature) =>
      setSignaturePin(signature, kind, name, 'number')
    );
    return name;
  }

  /** Changes a data pin's type. Links and values that no longer fit are lost. */
  setPinType(kind: 'params' | 'results', name: string, type: PinType) {
    const { graph } = this;
    if (!graph || signatureOf(graph)[kind][name]?.type === type) return;
    this.editSignature(kind, (signature) =>
      setSignaturePin(signature, kind, name, type)
    );
  }

  /** Removes a pin of the open container, with its links in every graph. */
  removePin(kind: PinKind, name: string) {
    if (!this.hasOwnPin(kind, name)) return;
    this.editSignature(kind, (signature) =>
      renameSignaturePin(signature, kind, name, null)
    );
  }

  /** Renames a pin of the open container, in every graph. False when it cannot. */
  renamePin(kind: PinKind, from: string, to: string): boolean {
    const name = to.trim();
    if (!this.hasOwnPin(kind, from) || !this.isFreePinName(kind, name))
      return false;
    this.editSignature(
      kind,
      (signature) => renameSignaturePin(signature, kind, from, name),
      { from, to: name }
    );
    return true;
  }

  private hasOwnPin(kind: PinKind, name: string): boolean {
    return (
      !!this.graph &&
      !isFixedPin(kind, name) &&
      pinNames(signatureOf(this.graph), kind).includes(name)
    );
  }

  private isFreePinName(kind: PinKind, name: string): boolean {
    const isIncoming = kind === 'inputs' || kind === 'params';
    return (
      !!this.graph &&
      isFreeName(signatureOf(this.graph), kind, name) &&
      !(isIncoming && name === CONTAINER_PARAM)
    );
  }

  /**
   * Changes the pins of the open container. Its start or end, and its nodes in
   * other graphs, follow a renamed pin and lose what no longer fits.
   */
  private editSignature(
    kind: PinKind,
    edit: (signature: PinSignature) => PinSignature,
    renamed?: { from: string; to: string }
  ) {
    const { graph, graphId, library } = this;
    if (!graph || graphId === MAIN_GRAPH) return;
    const isIncoming = kind === 'inputs' || kind === 'params';
    const boundary = isIncoming ? START : END;

    const follow = (
      start: Graph,
      isAffected: (node: GraphNode) => boolean,
      end: PinEnd['end']
    ) =>
      start.nodes
        .filter(isAffected)
        .reduce(
          (result, { id }) =>
            renamed
              ? renamePin(
                  result,
                  { node: id, pin: renamed.from, end },
                  renamed.to
                )
              : repairNode(result, id, library),
          start
        );

    projectStore.setGraph(
      graphId,
      follow(
        { ...graph, signature: edit(signatureOf(graph)) },
        (node) => node.definitionId === boundary,
        isIncoming ? 'from' : 'to'
      )
    );
    for (const [id, other] of projectStore.graphs)
      if (id !== graphId)
        projectStore.setGraph(
          id,
          follow(
            other,
            (node) => containerOf(node) === graphId,
            isIncoming ? 'to' : 'from'
          )
        );
    this.selectedLink = null;
    this.pendingPin = null;
    this.announceEdit();
  }

  /**
   * Starts a link at a pin, or ends the one being made there. A pin that the
   * link cannot end at starts a new one, and the pin it started at cancels it.
   */
  pressPin(pin: PinEnd) {
    const pending = this.pendingPin;
    if (pending && this.completeLink(pin)) return;
    const isSame =
      !!pending && pending.end === pin.end && isSamePin(pending, pin);
    this.pendingPin = isSame ? null : pin;
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Ends the link being made at a pin, if it can end there. */
  completeLink(pin: PinEnd): boolean {
    if (!this.canLinkTo(pin)) return false;
    const graph = addLink(
      this.graph!,
      makeLink(this.pendingPin!, pin),
      this.library
    );
    this.pendingPin = null;
    this.apply(graph);
    this.dispatcher.dispatch({ kind: 'changed' });
    return true;
  }

  cancelLink() {
    if (!this.pendingPin) return;
    this.pendingPin = null;
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** True when the link being made can end at `pin`. */
  canLinkTo(pin: PinEnd): boolean {
    const pending = this.pendingPin;
    return (
      !!this.graph &&
      !!pending &&
      pending.end !== pin.end &&
      !checkLink(this.graph, makeLink(pending, pin), this.library)
    );
  }

  removeLink(index: number) {
    if (!this.graph) return;
    if (this.graph.links[index] === this.selectedLink) this.selectedLink = null;
    this.apply(removeLink(this.graph, index));
  }

  /** Makes a link fire earlier or later among those of its output. */
  moveLink(index: number, by: -1 | 1) {
    if (this.graph) this.apply(moveLink(this.graph, index, by));
  }

  private insert(definitionId: string, at: InsertPoint | null) {
    const definition = this.library.get(definitionId);
    if (!this.graph || !definition || !this.canAdd(definitionId)) return null;
    const name = definitionId.replace(/^rewild\./, '').replace(/\./g, '-');
    const node = createGraphNode(this.graph, definition, name);
    return { node, ...insertNode(this.graph, node, at, this.library) };
  }

  private apply(graph: Graph) {
    if (graph === this.graph) return;
    projectStore.setGraph(this.graphId, graph);
    this.announceEdit();
  }

  private announceEdit() {
    projectStore.dirty = true;
    projectStore.dispatcher.dispatch({ kind: 'changed' });
  }
}

export const graphStore = new GraphStore();
