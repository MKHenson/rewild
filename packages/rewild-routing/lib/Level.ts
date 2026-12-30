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

  /** The asset with this id in the level or any of its containers, active or not. */
  findAssetById(id: string): IAsset | null {
    const own = this.findObjectById(id);
    if (own) return own;
    const children = this.children;
    for (let i: i32 = 0, l = children.length; i < l; i++) {
      const child = children[i];
      if (!(child instanceof Container)) continue;
      const asset = child.findObjectById(id);
      if (asset) return asset;
    }
    return null;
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
