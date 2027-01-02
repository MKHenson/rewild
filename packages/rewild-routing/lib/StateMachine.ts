import { Node } from './Node';
import { Pin } from './Pin';
import { Container } from './Container';
import { IAsset } from './IAsset';

export class StateMachine<T = any> {
  readonly nodes: Node[];
  readonly activeNodes: Node[];
  private inactiveNodes: Node[];
  data: T | null = null;

  constructor(data: T | null = null) {
    this.nodes = [];
    this.activeNodes = [];
    this.inactiveNodes = [];
    this.data = data;
  }

  getAllNodesByType(
    type: typeof Node,
    node?: Node,
    toReturn: Node[] = []
  ): Node[] {
    const nodes = node?.children || this.nodes;

    for (let i: i32 = 0, l = nodes.length; i < l; i++) {
      const node = nodes[i];
      this.getAllNodesByType(type, node, toReturn);

      if (node instanceof type) {
        toReturn.push(node);
      }
    }

    return toReturn;
  }

  getAllAssets(node?: Node, toReturn: IAsset[] = []): IAsset[] {
    const nodes = node?.children || this.nodes;

    for (let i: i32 = 0, l = nodes.length; i < l; i++) {
      const node = nodes[i];
      this.getAllAssets(node, toReturn);

      if (node instanceof Container) {
        for (const asset of node.assets) {
          toReturn.push(asset);
        }
      }
    }

    return toReturn;
  }

  getNode(name: string): Node | null {
    const nodes = this.nodes;
    for (let i: i32 = 0, l = nodes.length; i < l; i++) {
      if (nodes[i].name == name) return nodes[i];
    }

    return null;
  }

  addNode(node: Node, activevate: boolean): void {
    node.stateMachine = this;
    this.nodes.push(node);

    if (activevate) {
      this.activeNodes.push(node);
    }
  }

  removeNode(node: Node): void {
    for (let i: i32 = 0, l: i32 = node.children.length; i < l; i++) {
      const child = node.children[i];
      this.removeNode(child);
    }

    this.takeOut(node);
    node.dispose();
    node.stateMachine = null;
  }

  /** Takes a top-level node out of the machine and unmounts it, without disposing it. */
  detachNode(node: Node): void {
    this.takeOut(node);
    node.stateMachine = null;
  }

  /**
   * Activates a node and mounts it at once, rather than on the next loop. Does
   * nothing to a node that is active and mounted.
   */
  mountNode(node: Node): void {
    if (this.inactiveNodes.indexOf(node) != -1) this.unmountNode(node);
    if (this.activeNodes.indexOf(node) == -1) this.activeNodes.push(node);
    this.ensureMounted(node);
  }

  /** Deactivates a node and unmounts it at once, rather than on the next loop. */
  unmountNode(node: Node): void {
    this.dropFromLoop(node);
    if (node.mounted) node.unMount();
  }

  private ensureMounted(node: Node): void {
    if (!node.initialized) node.init();
    if (node.mounted) return;
    if (node.isDisposed) throw new Error(`Node ${node.name} is disposed`);
    node.mount();
  }

  private takeOut(node: Node): void {
    const nodeIndex = this.nodes.indexOf(node);
    if (nodeIndex != -1) this.nodes.splice(nodeIndex, 1);
    this.unmountNode(node);
  }

  private dropFromLoop(node: Node): void {
    const activeNodeIndex = this.activeNodes.indexOf(node);
    const inactiveNodeIndex = this.inactiveNodes.indexOf(node);

    if (activeNodeIndex != -1) {
      this.activeNodes.splice(activeNodeIndex, 1);
    }

    if (inactiveNodeIndex != -1) {
      this.inactiveNodes.splice(inactiveNodeIndex, 1);
    }
  }

  OnLoop(delta: f32, total: u32): void {
    const activeNodes = this.activeNodes;
    const inactiveNodes = this.inactiveNodes;

    // Unmount inactive nodes

    while (inactiveNodes.length) {
      const node = inactiveNodes.pop();
      if (!node) break;

      node.unMount();
      if (node.autoDispose) this.removeNode(node);
    }

    // Initialize and mount nodes
    for (let i: i32 = 0, l: i32 = activeNodes.length; i < l; i++) {
      this.ensureMounted(activeNodes[i]);
    }

    // An update can take nodes out of the list, or add some that wait a loop.
    const count: i32 = activeNodes.length;
    for (let i: i32 = 0; i < count && i < activeNodes.length; i++) {
      if (activeNodes[i].mounted) activeNodes[i].onUpdate(delta, total);
    }
  }

  private deactivateNode(node: Node): void {
    const activeNodes = this.activeNodes;
    const inactiveNodes = this.inactiveNodes;

    for (let i: i32 = 0, l: i32 = node.children.length; i < l; i++) {
      const child = node.children[i];

      this.deactivateNode(child);
    }

    if (activeNodes.indexOf(node) != -1) {
      activeNodes.splice(activeNodes.indexOf(node), 1);
    }

    if (inactiveNodes.indexOf(node) == -1) {
      inactiveNodes.push(node);
    }
  }

  /** Triggers one pin of a node, and activates the node if it is not active. */
  triggerPin(pin: Pin): void {
    const node = pin.node!;
    if (this.activeNodes.indexOf(node) == -1) this.activeNodes.push(node);
    node.onPinTriggered(pin);
  }

  /**
   * Fires the signal from a source pin to a destination. Which in turn may start a new node
   * @param sourcePin
   * @param turnOff Will deactivate the node, which takes it off the update loops
   */
  sendSignal(sourcePin: Pin, turnOff: boolean): void {
    const links = sourcePin.links;

    // If the source is no longer active then remove it from the active nodes
    if (turnOff) this.deactivateNode(sourcePin.node!);

    // Enter each of the destination nodes
    // and add them to the active nodes
    for (let i: i32 = 0, l = links.length; i < l; i++) {
      const link = links[i];
      const destPin = link.destinationPin!;

      if (destPin !== sourcePin) {
        this.triggerPin(destPin);
      }
    }
  }

  dispose(): void {
    const nodes = this.nodes;
    while (nodes.length) {
      this.removeNode(nodes[0]);
    }

    this.nodes.length = 0;
    this.activeNodes.length = 0;
    this.inactiveNodes.length = 0;
  }
}
