import { PinValue } from './types';

/** Something that happened in the game, told to the graph by its host. */
export interface GraphEvent {
  type: string;
  /** Delivers the event to this graph only. */
  graph?: string;
  /** Delivers the event to nodes with this id only. */
  node?: string;
  data?: Record<string, PinValue>;
}

/** Something a node asks the host to do. */
export interface GraphCommand {
  type: string;
  /** The graph of the node that asked: `MAIN_GRAPH` or a subgraph's id. */
  graph: string;
  /** The node that asked. The host can address events back to it. */
  node: string;
  data: Record<string, PinValue>;
}

/**
 * Tells the host that a subgraph starts or has stopped. What the subgraph asks
 * for comes between the two. Neither is sent when the whole graph stops.
 */
export interface SubgraphCommand extends GraphCommand {
  type: 'enter-subgraph' | 'exit-subgraph';
  data: GraphCommand['data'] & { subgraph: string };
}

/** A command as a node emits it. The runner adds the node. */
export type EmittedCommand<C extends GraphCommand> = C extends unknown
  ? { type: C['type']; data: C['data'] }
  : never;

/** How far a running node has got, in seconds. */
export interface NodeProgress {
  elapsed: number;
  total: number;
}

/**
 * What a node can do while its code runs. Treat values that are read as
 * read-only, since they may be shared.
 */
export interface NodeContext<C extends GraphCommand = GraphCommand> {
  readonly nodeId: string;
  /** True between `run` and `stop`. */
  readonly running: boolean;
  /** Reads a param as it stands now: its link, its set value or its default. */
  param(name: string): PinValue;
  setResult(name: string, value: PinValue): void;
  /**
   * Fires an output. Everything it reaches runs before this returns, which may
   * include this node, so call `run` or `stop` first.
   */
  fire(output: string): void;
  emit(command: EmittedCommand<C>): void;
  /** Starts `onUpdate` calls, from the next frame. */
  run(): void;
  /** Ends `onUpdate` calls. */
  stop(): void;
}

/**
 * The code behind a node definition. One is shared by every node of its type,
 * so anything a node remembers goes in its state. `C` is the union of commands
 * the host can carry out.
 */
export interface NodeImplementation<
  S = any,
  C extends GraphCommand = GraphCommand
> {
  /** Makes the state of one node: an object of plain JSON, so it can be saved. */
  createState?(): S;
  /** Called when a trigger arrives at one of the node's inputs. */
  onEnter?(context: NodeContext<C>, input: string, state: S): void;
  /** Called every frame while the node runs. `delta` is in seconds. */
  onUpdate?(context: NodeContext<C>, delta: number, state: S): void;
  /** The event types `onEvent` receives, whether or not the node runs. */
  events?: readonly string[];
  onEvent?(context: NodeContext<C>, event: GraphEvent, state: S): void;
  /** How far a running node has got, to show in an editor. */
  progress?(state: S): NodeProgress;
  /** Called on a running node when its graph stops. Outputs no longer fire. */
  onGraphStop?(context: NodeContext<C>, state: S): void;
  /** Sets the results of a pure node. Called each time one is read. */
  evaluate?(context: NodeContext<C>): void;
}
