import {
  Container,
  Graph,
  GraphActivity,
  GraphRunner,
  IAsset,
  Level,
  MAIN_GRAPH,
  splitUnusableNodes,
  SubgraphCommand,
} from 'rewild-routing';
import { findReach, GraphMap } from '../graph/containerTree';
import {
  GameCommand,
  GameEvent,
  nodeImplementations,
} from '../graph/gameNodes';
import { containerOf, LevelLibrary } from '../graph/LevelLibrary';
import { doAssetAction } from './actions';
import { Asset3D } from './Asset3D';
import { StateMachineData } from './Types';

const NO_GRAPHS: GraphMap = new Map();

/**
 * A level that runs its graph and those of its containers, which decide when
 * each container is entered.
 */
export class InGameLevel extends Level {
  private readonly graph: Graph;
  private runner: GraphRunner<GameCommand>;
  private readonly events: GameEvent[] = [];
  /** True once the player has ground to stand on and the graphs were told. */
  private ready = false;
  private readonly containerGraphs: GraphMap;
  private readonly library: LevelLibrary;
  /** The containers whose assets each graph can use. */
  private readonly reach: Map<string, Set<string>>;
  private readonly containers = new Map<string, Container>();

  /**
   * Nodes the library cannot run are left out with a warning. Throws when the
   * rest of a graph is not valid. `containerGraphs` has one for each container.
   */
  constructor(
    name: string,
    parentObject3D: Asset3D,
    graph: Graph,
    containerGraphs: GraphMap = NO_GRAPHS,
    autoDispose = false
  ) {
    super(name, parentObject3D, autoDispose);
    const library = new LevelLibrary((id) => containerGraphs.get(id) ?? null);
    const usableOf = (saved: Graph) => {
      const { graph: usable, unusable } = splitUnusableNodes(saved, library);
      for (const { id, definitionId, version } of unusable)
        console.warn(
          `Level ${name} left out graph node ${id}: ${definitionId} version ${version} is not available`
        );
      for (const node of usable.nodes) {
        const container = containerOf(node);
        if (container !== null && !containerGraphs.has(container))
          console.warn(`Level ${name} has no container ${container}`);
      }
      return usable;
    };
    this.library = library;
    this.graph = usableOf(graph);
    this.containerGraphs = new Map(
      Array.from(containerGraphs, ([id, saved]) => [id, usableOf(saved)])
    );
    this.reach = findReach(
      new Map([[MAIN_GRAPH, this.graph], ...this.containerGraphs])
    );
    this.runner = this.createRunner();
  }

  /** Adds a container that graphs refer to by `id`. */
  addContainer(id: string, container: Container): void {
    this.addChild(container);
    this.containers.set(id, container);
  }

  /**
   * Tells the graphs of `event` on their next update. One about a volume goes to
   * the graphs that can use the volume.
   */
  queueEvent(event: GameEvent): void {
    if (event.type !== 'volume-enter' && event.type !== 'volume-exit') {
      this.events.push(event);
      return;
    }
    for (const graph of this.reach.keys())
      if (this.findReachable(graph, event.data.volume))
        this.events.push({ ...event, graph });
  }

  /** What a graph has done so far, or null when the level has no such graph. */
  inspectGraph(graph: string): GraphActivity | null {
    return this.runner.inspect(graph);
  }

  mount(): void {
    super.mount();
    if (this.runner.isStopped) this.runner = this.createRunner();
    this.ready = false;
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
        `The graphs of level ${this.name} stopped: ${runner.error.message}`
      );
    if (!this.ready && this.game?.player?.movement.ground.terrainLoaded)
      this.becomeReady();
  }

  /** Tells the running graphs. A container entered later is told as it enters. */
  private becomeReady(): void {
    this.ready = true;
    this.queueEvent({ type: 'level-ready', graph: MAIN_GRAPH });
    for (const [graph, container] of this.containers)
      if (container.mounted) this.queueEvent({ type: 'level-ready', graph });
  }

  private get game(): StateMachineData | null {
    return this.stateMachine?.data ?? null;
  }

  private createRunner(): GraphRunner<GameCommand> {
    return new GraphRunner(
      this.graph,
      this.library,
      nodeImplementations,
      this.containerGraphs
    );
  }

  /** The asset with this id, if the graph can use it. */
  private findReachable(graph: string, id: string): IAsset | null {
    const own = this.findObjectById(id);
    if (own) return own;
    for (const container of this.reach.get(graph) ?? []) {
      const asset = this.containers.get(container)?.findObjectById(id);
      if (asset) return asset;
    }
    return null;
  }

  private carryOut(commands: readonly (GameCommand | SubgraphCommand)[]): void {
    for (let i = 0; i < commands.length; i++) {
      const { type, graph, node, data } = commands[i];
      switch (type) {
        case 'enter-subgraph': {
          const container = this.containers.get(data.subgraph);
          if (container) this.stateMachine?.mountNode(container);
          if (this.ready)
            this.queueEvent({ type: 'level-ready', graph: data.subgraph });
          break;
        }
        case 'exit-subgraph': {
          const container = this.containers.get(data.subgraph);
          if (container) this.stateMachine?.unmountNode(container);
          break;
        }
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
                  this.queueEvent({ type: 'message-closed', graph, node });
              },
            }
          );
          break;
        case 'asset-action': {
          const asset = this.findReachable(graph, data.asset);
          if (!asset || !doAssetAction(asset, data.action))
            console.warn(
              `${
                this.containers.get(graph)?.name ?? `Level ${this.name}`
              } cannot reach an asset ${data.asset} that can ${data.action}`
            );
          break;
        }
      }
    }
  }
}
