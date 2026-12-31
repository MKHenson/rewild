import {
  Container,
  Graph,
  GraphRunner,
  Level,
  Link,
  Pin,
  splitUnusableNodes,
} from 'rewild-routing';
import {
  GameCommand,
  GameEvent,
  nodeImplementations,
  nodeLibrary,
} from '../graph/gameNodes';
import { doAssetAction } from './actions';
import { Asset3D } from './Asset3D';
import { StateMachineData } from './Types';

/** A level that runs its graph, which decides when its containers are entered. */
export class InGameLevel extends Level {
  private readonly graph: Graph;
  private runner: GraphRunner<GameCommand>;
  private readonly events: GameEvent[] = [];
  private readonly containers = new Map<string, Container>();
  /** The pin each container's exit arrives at, to the container's id. */
  private readonly exits = new Map<Pin, string>();

  /**
   * Nodes the library cannot run are left out with a warning. Throws when the
   * rest of the graph is not valid.
   */
  constructor(
    name: string,
    parentObject3D: Asset3D,
    graph: Graph,
    autoDispose = false
  ) {
    super(name, parentObject3D, autoDispose);
    const { graph: usable, unusable } = splitUnusableNodes(graph, nodeLibrary);
    for (const { id, definitionId, version } of unusable)
      console.warn(
        `Level ${name} left out graph node ${id}: ${definitionId} version ${version} is not available`
      );
    this.graph = usable;
    this.runner = this.createRunner();
  }

  /** Adds a container that the graph refers to by `id`. */
  addContainer(id: string, container: Container): void {
    this.addChild(container);
    this.containers.set(id, container);

    const exit = this.addPin(new Pin(`Exit ${id}`));
    this.exits.set(exit, id);
    new Link().connect(container.getPin('Exit')!, exit);
  }

  /** Tells the graph of `event` on its next update. */
  queueEvent(event: GameEvent): void {
    this.events.push(event);
  }

  mount(): void {
    super.mount();
    if (this.runner.isStopped) this.runner = this.createRunner();
    this.queueEvent({ type: 'level-start' });
  }

  unMount(): void {
    this.events.length = 0;
    this.carryOut(this.runner.stop());
    super.unMount();
  }

  onUpdate(delta: f32, total: u32): void {
    super.onUpdate(delta, total);
    const runner = this.runner;
    if (runner.isStopped) return;

    const commands = runner.update(delta, this.events);
    this.events.length = 0;
    this.carryOut(commands);
    if (runner.error)
      console.error(
        `The graph of level ${this.name} stopped: ${runner.error.message}`
      );
  }

  onPinTriggered(pin: Pin): void {
    const container = this.exits.get(pin);
    if (container === undefined) super.onPinTriggered(pin);
    else this.queueEvent({ type: 'container-exit', data: { container } });
  }

  private get game(): StateMachineData | null {
    return this.stateMachine?.data ?? null;
  }

  private createRunner(): GraphRunner<GameCommand> {
    return new GraphRunner(this.graph, nodeLibrary, nodeImplementations);
  }

  private carryOut(commands: readonly GameCommand[]): void {
    for (let i = 0; i < commands.length; i++) {
      const { type, node, data } = commands[i];
      switch (type) {
        case 'enter-container':
          this.enterContainer(data.container);
          break;
        case 'travel':
          this.game?.gameManager.travelTo(data.level);
          break;
        case 'show-message':
          this.game?.gameManager.showMessage(
            {
              title: data.title,
              image: data.image || undefined,
              paragraphs: data.message
                .split('\n')
                .filter((line) => line.trim()),
            },
            {
              openModal: data.openModal,
              addToAssistant: data.addToAssistant,
              onClose: () => {
                if (this.mounted)
                  this.queueEvent({ type: 'message-closed', node });
              },
            }
          );
          break;
        case 'asset-action':
          if (!doAssetAction(this, data.asset, data.action))
            console.warn(
              `Level ${this.name} has no asset ${data.asset} that can ${data.action}`
            );
          break;
      }
    }
  }

  private enterContainer(id: string): void {
    const container = this.containers.get(id);
    if (container) this.stateMachine?.triggerPin(container.getPin('Enter')!);
    else console.warn(`Level ${this.name} has no container ${id}`);
  }
}
