import { GraphActivity, LinkActivity } from './GraphActivity';
import {
  GraphCommand,
  GraphEvent,
  NodeImplementation,
  SubgraphCommand,
} from './nodeImplementation';
import { migrateSavedNode } from './migrateGraph';
import { NodeLookup } from './NodeLibrary';
import { RunnerGraph, RunnerLink, RunnerNode } from './RunnerNode';
import { END, ENTER, EXIT, START } from './signature';
import { Graph, GraphState, SavedNode } from './types';
import { validateGraph } from './validateGraph';

/** The most triggers one node update or one event delivery can set off. */
export const MAX_TRIGGERS = 1000;

/** The id of the graph that holds the others, in commands and events. */
export const MAIN_GRAPH = '';

const NO_EVENTS: readonly GraphEvent[] = [];
const NO_SUBGRAPHS: ReadonlyMap<string, Graph> = new Map();

let runners = 0;

export interface GraphRunError {
  reason: 'trigger-limit';
  message: string;
  graph: string;
  node: string;
}

/**
 * Runs a graph and the subgraphs that its nodes stand for. The host calls
 * `update` once a frame and carries out the commands it returns, whose union is
 * `C`. The graphs must be valid and migrated.
 *
 * Each subgraph exists once, however many nodes stand for it. A trigger at the
 * `ENTER` input of one of them starts it, and it runs until a trigger reaches
 * its `EXIT` output or a graph holding it stops. Its other inputs do nothing
 * until it has started. Its other outputs, and `EXIT`, fire on all its nodes.
 */
export class GraphRunner<C extends GraphCommand = GraphCommand> {
  /** Why the graph stopped itself, or null. */
  error: GraphRunError | null = null;

  private readonly run = ++runners;
  private library: NodeLookup;
  private main: RunnerGraph;
  /** The main graph, then the subgraphs. */
  private graphs = new Map<string, RunnerGraph>();
  private allGraphs: RunnerGraph[];
  private listeners = new Map<string, RunnerNode[]>();
  private commands: (C | SubgraphCommand)[] = [];
  private frame = 0;
  private triggers = 0;
  private stopped = false;

  constructor(
    graph: Graph,
    library: NodeLookup,
    implementations: ReadonlyMap<string, NodeImplementation<any, C>>,
    subgraphs: ReadonlyMap<string, Graph> = NO_SUBGRAPHS
  ) {
    this.library = library;
    this.main = this.addGraph(MAIN_GRAPH, graph, implementations);
    this.main.active = true;
    for (const [id, subgraph] of subgraphs)
      this.addGraph(id, subgraph, implementations);
    this.allGraphs = Array.from(this.graphs.values());

    const nodesOf = (id: string, { nodes }: Graph) => {
      const { nodes: runnerNodes } = this.graphs.get(id)!;
      nodes.forEach((node, i) => {
        const target = library.subgraphOf(node);
        const child = target === null ? undefined : this.graphs.get(target);
        if (!child || child === this.main) return;
        runnerNodes[i].subgraph = child;
        child.users.push(runnerNodes[i]);
      });
    };
    nodesOf(MAIN_GRAPH, graph);
    for (const [id, subgraph] of subgraphs) nodesOf(id, subgraph);
  }

  private addGraph(
    graphId: string,
    graph: Graph,
    implementations: ReadonlyMap<string, NodeImplementation<any, C>>
  ): RunnerGraph {
    const { library } = this;
    const issues = validateGraph(graph, library);
    if (issues.length)
      throw new Error(
        `Invalid graph: ${issues.map((issue) => issue.message).join('; ')}`
      );

    const running = new RunnerGraph(graphId);
    this.graphs.set(graphId, running);
    const byId = new Map<string, RunnerNode>();
    for (const graphNode of graph.nodes) {
      const { id, definitionId } = graphNode;
      const implementation = implementations.get(definitionId);
      if (!implementation)
        throw new Error(`Node ${definitionId} has no implementation`);

      const node = new RunnerNode(
        this,
        running,
        graphNode,
        library.definitionOf(graphNode, graph)!,
        implementation
      );
      running.nodes.push(node);
      byId.set(id, node);
      if (definitionId === START) running.start = node;
      if (definitionId === END) running.end = node;

      for (const type of implementation.events ?? []) {
        const list = this.listeners.get(type);
        if (list) list.push(node);
        else this.listeners.set(type, [node]);
      }
    }

    for (const link of graph.links) {
      const { from, to } = link;
      const source = byId.get(from.node)!;
      const target = byId.get(to.node)!;
      const targets = source.outputs.get(from.pin);
      if (targets)
        targets.push({ node: target, input: to.pin, link, crossings: 0 });
      else
        target.params.get(to.pin)!.source = {
          node: source,
          name: from.pin,
        };
    }
    return running;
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
  ): readonly (C | SubgraphCommand)[] {
    this.commands.length = 0;
    if (this.stopped) return this.commands;
    this.frame++;

    for (let g = 0; g < this.allGraphs.length; g++) {
      const { nodes } = this.allGraphs[g];
      for (let i = 0; i < nodes.length && !this.error; i++) {
        const node = nodes[i];
        if (!node.running || node.startFrame === this.frame) continue;
        this.triggers = 0;
        node.implementation.onUpdate?.(node, delta, node.state);
      }
    }

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const listeners = this.listeners.get(event.type);
      if (!listeners) continue;
      for (let j = 0; j < listeners.length && !this.error; j++) {
        const node = listeners[j];
        if (!node.graph.active) continue;
        if (event.graph !== undefined && event.graph !== node.graph.id)
          continue;
        if (event.node !== undefined && event.node !== node.nodeId) continue;
        this.triggers = 0;
        node.implementation.onEvent?.(node, event, node.state);
      }
    }

    if (this.error) this.stopNodes();
    return this.commands;
  }

  /** Stops the graph for good. Returns the commands that clean up after it. */
  stop(): readonly (C | SubgraphCommand)[] {
    this.commands.length = 0;
    if (!this.stopped) this.stopNodes();
    return this.commands;
  }

  /**
   * What a graph has done so far, for an editor to show, or null when there is
   * no such graph. Call it between updates.
   */
  inspect(graph: string): GraphActivity | null {
    const found = this.graphs.get(graph);
    if (!found) return null;
    const links: LinkActivity[] = [];
    for (const { outputs } of found.nodes)
      for (const targets of outputs.values())
        for (const { link, crossings } of targets)
          if (crossings) links.push({ link, crossings });
    return {
      graph,
      run: this.run,
      links,
      nodes: found.nodes.map((node) => node.inspect()),
    };
  }

  /** The graph as it stands, as plain JSON. Call it between updates. */
  serialize(): GraphState {
    const nodesOf = ({ nodes }: RunnerGraph) =>
      nodes.filter((node) => !node.isPure).map((node) => node.serialize());
    const [main, ...subgraphs] = this.allGraphs;
    const state: GraphState = { stopped: this.stopped, nodes: nodesOf(main) };
    if (subgraphs.length)
      state.subgraphs = subgraphs.map((graph) => ({
        id: graph.id,
        running: graph.active,
        caller: graph.caller && {
          graph: graph.caller.graph.id,
          node: graph.caller.nodeId,
        },
        nodes: nodesOf(graph),
      }));
    return state;
  }

  /**
   * Carries on from a saved state. Call it before the first update. Nodes added
   * to the graph since the save start fresh. Returns the ids of saved subgraphs
   * and nodes that were skipped, because the graph or library no longer has a
   * match for them. No commands are sent for the subgraphs that run.
   */
  restore(saved: GraphState): string[] {
    if (this.frame > 0 || this.stopped)
      throw new Error('A graph can only be restored before it runs');

    const skipped = this.restoreNodes(this.main, saved.nodes);
    for (const { id, running, caller, nodes } of saved.subgraphs ?? []) {
      const graph = this.graphs.get(id);
      if (!graph || graph === this.main) {
        skipped.push(id);
        continue;
      }
      graph.active = running;
      graph.caller =
        graph.users.find(
          (user) =>
            user.graph.id === caller?.graph && user.nodeId === caller.node
        ) ?? null;
      skipped.push(...this.restoreNodes(graph, nodes));
    }
    this.stopped = saved.stopped;
    return skipped;
  }

  private restoreNodes(graph: RunnerGraph, saved: SavedNode[]): string[] {
    const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    const skipped: string[] = [];
    for (const savedNode of saved) {
      const node = byId.get(savedNode.id);
      const migrated =
        node?.definition.id === savedNode.definitionId
          ? migrateSavedNode(savedNode, this.library)
          : null;
      if (node && migrated) node.restore(migrated);
      else skipped.push(savedNode.id);
    }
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

  /** @internal Every trigger in every graph passes through here. */
  dispatch(link: RunnerLink): void {
    const { node: target, input } = link;
    const { graph, subgraph } = target;
    if (this.stopped || this.error || !graph.active) return;
    if (++this.triggers > MAX_TRIGGERS) {
      this.error = {
        reason: 'trigger-limit',
        message: `More than ${MAX_TRIGGERS} triggers in one step, stopped at ${target.nodeId}`,
        graph: graph.id,
        node: target.nodeId,
      };
      return;
    }
    link.crossings++;
    if (subgraph) this.enterSubgraph(subgraph, target, input);
    else if (target === graph.end) this.leaveSubgraph(graph, input);
    else target.implementation.onEnter?.(target, input, target.state);
  }

  private enterSubgraph(
    graph: RunnerGraph,
    caller: RunnerNode,
    input: string
  ): void {
    if (!graph.active) {
      if (input !== ENTER) return;
      for (const node of graph.nodes) node.reset();
      graph.active = true;
      graph.runs++;
      this.commands.push({
        type: 'enter-subgraph',
        graph: caller.graph.id,
        node: caller.nodeId,
        data: { subgraph: graph.id },
      });
    }
    graph.caller = caller;
    graph.start?.fire(input);
  }

  private leaveSubgraph(graph: RunnerGraph, output: string): void {
    if (graph === this.main) return;
    if (output === EXIT) this.stopSubgraph(graph);
    for (let i = 0; i < graph.users.length; i++) {
      const user = graph.users[i];
      if (user.graph.active) user.fire(output);
    }
  }

  /** Stops a subgraph and those inside it, innermost first. */
  private stopSubgraph(graph: RunnerGraph): void {
    if (!graph.active) return;
    graph.active = false;
    graph.runs++;
    for (const { subgraph } of graph.nodes)
      if (subgraph) this.stopSubgraph(subgraph);
    this.stopRunning(graph);
    graph.caller = null;
    this.commands.push({
      type: 'exit-subgraph',
      graph: graph.id,
      node: graph.end?.nodeId ?? '',
      data: { subgraph: graph.id },
    });
  }

  private stopNodes(): void {
    this.stopped = true;
    for (const graph of this.allGraphs) this.stopRunning(graph);
  }

  private stopRunning(graph: RunnerGraph): void {
    for (const node of graph.nodes) {
      if (!node.running) continue;
      node.implementation.onGraphStop?.(node, node.state);
      node.stop();
    }
  }
}
