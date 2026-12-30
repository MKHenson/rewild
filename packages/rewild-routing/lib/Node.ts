import { StateMachine } from './StateMachine';
import { Pin } from './Pin';

export class Node {
  pins: Pin[];
  parent: Node | null;
  children: Node[];
  stateMachine: StateMachine | null;
  initialized: boolean;
  mounted: boolean;
  autoDispose: boolean;
  isDisposed: boolean;
  name: string;

  constructor(name: string, autoDispose: boolean = true) {
    this.name = name;
    this.children = [];
    this.pins = [];
    this.initialized = false;
    this.isDisposed = false;
    this.parent = null;
    this.mounted = false;
    this.autoDispose = autoDispose;
  }

  dispose(): void {
    this.isDisposed = true;

    for (let p: i32 = 0, pl: i32 = this.pins.length; p < pl; p++) {
      const pin = this.pins[p];
      pin.dispose();
    }

    for (let i: i32 = 0, l: i32 = this.children.length; i < l; i++) {
      const child = this.children[i];
      child.dispose();
    }

    this.parent = null;
    this.stateMachine = null;
    this.children.length = 0;
    this.pins.length = 0;
  }

  addChild(node: Node): Node {
    if (node.parent) {
      node.parent!.removeChild(node);
    }

    if (this.children.indexOf(node) == -1) {
      this.children.push(node);
      node.stateMachine = this.stateMachine;
    }

    node.parent = this;
    return this;
  }

  removeChild(node: Node): Node {
    const i = this.children.indexOf(node);
    if (i != -1) {
      this.children.splice(i, 1);
      node.parent = null;
    }
    return this;
  }

  addPin(pin: Pin): Pin {
    if (this.pins.indexOf(pin) == -1) {
      this.pins.push(pin);
      pin.node = this;
    }
    return pin;
  }

  removePin(pin: Pin): Pin {
    const i = this.pins.indexOf(pin);
    if (i != -1) {
      this.pins.splice(i, 1);
      pin.node = null;
    }
    return pin;
  }

  init(): void {
    this.initialized = true;
  }

  getPin(name: string): Pin | null {
    const pins = this.pins;
    for (let i: i32 = 0, l = pins.length; i < l; i++)
      if (pins[i].name == name) return pins[i];

    return null;
  }

  mount(): void {
    this.mounted = true;
  }

  unMount(): void {
    this.mounted = false;
  }

  onUpdate(delta: f32, total: u32): void {}
  onPinTriggered(pinEntered: Pin): void {}
}
