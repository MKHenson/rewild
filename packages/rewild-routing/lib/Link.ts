import { Pin } from "./Pin";

export class Link {
  sourcePin: Pin | null;
  destinationPin: Pin | null;

  constructor() {
    this.sourcePin = null;
    this.destinationPin = null;
  }

  connect(source: Pin, destination: Pin): void {
    this.sourcePin = source;
    this.destinationPin = destination;
    source.links.push(this);
    destination.links.push(this);
  }
}
