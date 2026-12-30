import { PinValue } from './types';

/** Something that happened in the game, told to the graph by its host. */
export interface GraphEvent {
  type: string;
  /** Delivers the event to this node only. Without one, all listeners get it. */
  node?: string;
  data?: Record<string, PinValue>;
}

/** Something a node asks the host to do. */
export interface GraphCommand {
  type: string;
  /** The node that asked. The host can address events back to it. */
  node: string;
  data: Record<string, PinValue>;
}

/**
 * What a node can do while its code runs. Treat values that are read as
 * read-only, since they may be shared.
 */
export interface NodeContext {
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
  emit(type: string, data?: Record<string, PinValue>): void;
  /** Starts `onUpdate` calls, from the next frame. */
  run(): void;
  /** Ends `onUpdate` calls. */
  stop(): void;
}

/**
 * The code behind a node definition. One is shared by every node of its type,
 * so anything a node remembers goes in its state.
 */
export interface NodeImplementation<S = any> {
  /** Makes the state of one node: an object of plain JSON, so it can be saved. */
  createState?(): S;
  /** Called when a trigger arrives at one of the node's inputs. */
  onEnter?(context: NodeContext, input: string, state: S): void;
  /** Called every frame while the node runs. `delta` is in seconds. */
  onUpdate?(context: NodeContext, delta: number, state: S): void;
  /** The event types `onEvent` receives, whether or not the node runs. */
  events?: readonly string[];
  onEvent?(context: NodeContext, event: GraphEvent, state: S): void;
  /** Called on a running node when its graph stops. Outputs no longer fire. */
  onGraphStop?(context: NodeContext, state: S): void;
  /** Sets the results of a pure node. Called each time one is read. */
  evaluate?(context: NodeContext): void;
}
