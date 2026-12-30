import {
  GraphCommand,
  GraphEvent,
  NodeImplementation,
} from './nodeImplementation';
import { migrateSavedNode } from './migrateGraph';
import { NodeLibrary } from './NodeLibrary';
import { RunnerNode } from './RunnerNode';
import { Graph, GraphState } from './types';
import { validateGraph } from './validateGraph';

/** The most triggers one node update or one event delivery can set off. */
export const MAX_TRIGGERS = 1000;

const NO_EVENTS: readonly GraphEvent[] = [];

export interface GraphRunError {
  reason: 'trigger-limit';
  message: string;
  node: string;
}

/**
 * Runs one graph. The host calls `update` once a frame and carries out the
 * commands it returns, whose union is `C`. The graph must be valid and migrated.
 */
export class GraphRunner<C extends GraphCommand = GraphCommand> {
  /** Why the graph stopped itself, or null. */
  error: GraphRunError | null = null;

  private library: NodeLibrary;
  private nodes: RunnerNode[] = [];
  private listeners = new Map<string, RunnerNode[]>();
  private commands: C[] = [];
  private frame = 0;
  private triggers = 0;
  private stopped = false;

  constructor(
    graph: Graph,
    library: NodeLibrary,
    implementations: ReadonlyMap<string, NodeImplementation<any, C>>
  ) {
    const issues = validateGraph(graph, library);
    if (issues.length)
      throw new Error(
        `Invalid graph: ${issues.map((issue) => issue.message).join('; ')}`
      );

    this.library = library;
    const byId = new Map<string, RunnerNode>();
    for (const graphNode of graph.nodes) {
      const { id, definitionId } = graphNode;
      const implementation = implementations.get(definitionId);
      if (!implementation)
        throw new Error(`Node ${definitionId} has no implementation`);

      const node = new RunnerNode(
        this,
        graphNode,
        library.get(definitionId)!,
        implementation
      );
      this.nodes.push(node);
      byId.set(id, node);

      for (const type of implementation.events ?? []) {
        const list = this.listeners.get(type);
        if (list) list.push(node);
        else this.listeners.set(type, [node]);
      }
    }

    for (const { from, to } of graph.links) {
      const source = byId.get(from.node)!;
      const target = byId.get(to.node)!;
      const targets = source.outputs.get(from.pin);
      if (targets) targets.push({ node: target, input: to.pin });
      else
        target.params.get(to.pin)!.source = {
          node: source,
          result: source.results.get(from.pin)!,
        };
    }
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /**
   * Advances running nodes by `delta` seconds, then delivers the events. The
   * returned list is reused by the next call.
   */
  update(
    delta: number,
    events: readonly GraphEvent[] = NO_EVENTS
  ): readonly C[] {
    this.commands.length = 0;
    if (this.stopped) return this.commands;
    this.frame++;

    const nodes = this.nodes;
    for (let i = 0; i < nodes.length && !this.error; i++) {
      const node = nodes[i];
      if (!node.running || node.startFrame === this.frame) continue;
      this.triggers = 0;
      node.implementation.onUpdate?.(node, delta, node.state);
    }

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const listeners = this.listeners.get(event.type);
      if (!listeners) continue;
      for (let j = 0; j < listeners.length && !this.error; j++) {
        const node = listeners[j];
        if (event.node !== undefined && event.node !== node.nodeId) continue;
        this.triggers = 0;
        node.implementation.onEvent?.(node, event, node.state);
      }
    }

    if (this.error) this.stopNodes();
    return this.commands;
  }

  /** Stops the graph for good. Returns the commands that clean up after it. */
  stop(): readonly C[] {
    this.commands.length = 0;
    if (!this.stopped) this.stopNodes();
    return this.commands;
  }

  /** The graph as it stands, as plain JSON. Call it between updates. */
  serialize(): GraphState {
    return {
      stopped: this.stopped,
      nodes: this.nodes
        .filter((node) => !node.isPure)
        .map((node) => node.serialize()),
    };
  }

  /**
   * Carries on from a saved state. Call it before the first update. Nodes added
   * to the graph since the save start fresh. Returns the ids of saved nodes that
   * were skipped, because the graph or library no longer has a match for them.
   */
  restore(saved: GraphState): string[] {
    if (this.frame > 0 || this.stopped)
      throw new Error('A graph can only be restored before it runs');

    const byId = new Map(this.nodes.map((node) => [node.nodeId, node]));
    const skipped: string[] = [];
    for (const savedNode of saved.nodes) {
      const node = byId.get(savedNode.id);
      const migrated =
        node?.definition.id === savedNode.definitionId
          ? migrateSavedNode(savedNode, this.library)
          : null;
      if (node && migrated) node.restore(migrated);
      else skipped.push(savedNode.id);
    }
    this.stopped = saved.stopped;
    return skipped;
  }

  /** @internal */
  get currentFrame(): number {
    return this.frame;
  }

  /** @internal */
  addCommand(command: GraphCommand): void {
    this.commands.push(command as C);
  }

  /** @internal Every trigger in the graph passes through here. */
  dispatch(target: RunnerNode, input: string): void {
    if (this.stopped || this.error) return;
    if (++this.triggers > MAX_TRIGGERS) {
      this.error = {
        reason: 'trigger-limit',
        message: `More than ${MAX_TRIGGERS} triggers in one step, stopped at ${target.nodeId}`,
        node: target.nodeId,
      };
      return;
    }
    target.implementation.onEnter?.(target, input, target.state);
  }

  private stopNodes(): void {
    this.stopped = true;
    for (const node of this.nodes) {
      if (!node.running) continue;
      node.implementation.onGraphStop?.(node, node.state);
      node.stop();
    }
  }
}
