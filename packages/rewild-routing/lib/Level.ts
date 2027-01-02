import { Pin } from './Pin';
import { Container } from './Container';
import { IAsset } from './IAsset';

export class Level extends Container {
  constructor(
    name: string,
    parentObject3D: IAsset,
    autoDispose: boolean = false
  ) {
    super(name, parentObject3D, autoDispose);
  }

  mount(): void {
    super.mount();

    const stateMachine = this.stateMachine;
    if (!stateMachine) return;

    // Activate the enter pin
    stateMachine.sendSignal(this.getPin('Enter')!, false);
  }

  unMount(): void {
    super.unMount();
    const stateMachine = this.stateMachine;

    if (!stateMachine) return;
  }

  /** When an exit pin is trigged for a level, it will signal to the runtime to exit */
  onPinTriggered(pinEntered: Pin): void {
    super.onPinTriggered(pinEntered);

    // Activate the exit pin
    if (pinEntered.name == 'Exit')
      this.stateMachine!.sendSignal(pinEntered, true);
  }

  dispose(): void {
    super.dispose();
  }
}
