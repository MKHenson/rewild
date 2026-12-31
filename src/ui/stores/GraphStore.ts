import { Dispatcher } from 'rewild-common';
import {
  addLink,
  checkLink,
  createGraphNode,
  getParam,
  Graph,
  GraphLink,
  GraphNode,
  insertNode,
  InsertPoint,
  isSamePin,
  makeLink,
  moveLink,
  PinEnd,
  PinValue,
  removeLink,
  removeNode,
  setParam,
} from 'rewild-routing';
import { nodeLibrary } from 'src/core/graph/gameNodes';
import { projectStore } from './ProjectStore';
import { sceneGraphStore } from './SceneGraphStore';

export type GraphStoreEvents = { kind: 'changed' };

/**
 * Edits the graph of the open level. The graph itself is kept in `projectStore`
 * and an edit is announced there. This store announces only what is selected
 * and the link being made.
 */
export class GraphStore {
  selectedNodeId: string | null = null;
  /** The link picked in the graph. The node that Properties lists it on is selected too. */
  selectedLink: GraphLink | null = null;
  /** The pin a new link starts at, while its other end is being chosen. */
  pendingPin: PinEnd | null = null;

  readonly dispatcher = new Dispatcher<GraphStoreEvents>();

  constructor() {
    projectStore.dispatcher.add((event) => {
      if (event.kind === 'loading-completed') this.select(null);
    });
    sceneGraphStore.dispatcher.add((event) => {
      if (event.kind === 'resource-selected' && event.node) this.select(null);
    });
  }

  get graph(): Graph | null {
    return projectStore.level?.graph ?? null;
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
    const isData =
      !!target && !!nodeLibrary.get(target.definitionId)?.params[link.to.pin];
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
    const output = node && nodeLibrary.get(node.definitionId)?.outputs[0];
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
    if (!this.graph) return;
    this.apply(removeNode(this.graph, id));
    if (this.pendingPin?.node === id) this.pendingPin = null;
    if (this.selectedNodeId === id) this.select(null);
  }

  getParam(nodeId: string, name: string): PinValue {
    const node = this.findNode(nodeId);
    const definition = node && nodeLibrary.get(node.definitionId);
    return definition?.params[name] ? getParam(node!, name, definition) : null;
  }

  setParam(nodeId: string, name: string, value: PinValue) {
    if (this.graph)
      this.apply(setParam(this.graph, nodeId, name, value, nodeLibrary));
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
      nodeLibrary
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
      !checkLink(this.graph, makeLink(pending, pin), nodeLibrary)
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
    const definition = nodeLibrary.get(definitionId);
    if (!this.graph || !definition) return null;
    const name = definitionId.replace(/^rewild\./, '').replace(/\./g, '-');
    const node = createGraphNode(this.graph, definition, name);
    return { node, ...insertNode(this.graph, node, at, nodeLibrary) };
  }

  private apply(graph: Graph) {
    const level = projectStore.level;
    if (!level || graph === level.graph) return;
    level.graph = graph;
    projectStore.dirty = true;
    projectStore.dispatcher.dispatch({ kind: 'changed' });
  }
}

export const graphStore = new GraphStore();
