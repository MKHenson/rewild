import { Link } from './Link';
import { Node } from './Node';

export class Pin {
  node: Node | null;
  name: string;
  links: Link[];
  disposed: boolean;

  constructor(name: string, node: Node | null = null) {
    this.name = name;
    this.node = node;
    this.links = [];
    this.disposed = false;
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    for (let i: i32 = 0, l: i32 = this.links.length; i < l; i++) {
      const link = this.links[i];
      const sourcePin = link.sourcePin;

      if (sourcePin && sourcePin != this) {
        sourcePin.links.splice(sourcePin.links.indexOf(link), 1);
      }

      const destinationPin = link.destinationPin;

      if (destinationPin && destinationPin != this) {
        destinationPin.links.splice(destinationPin.links.indexOf(link), 1);
      }
    }

    this.links.length = 0;
    this.node = null;
  }
}
