import { LinkActivity, NodeActivity } from './GraphActivity';
import { GraphRunner } from './GraphRunner';
import {
  EmittedCommand,
  GraphCommand,
  NodeContext,
  NodeImplementation,
} from './nodeImplementation';
import {
  DataPinDefinition,
  GraphNode,
  NodeDefinition,
  ParamDefinition,
  PinValue,
  SavedNode,
} from './types';
import { isPureNode } from './validateGraph';
import { clampValue, convertValue, defaultValue, isValidValue } from './values';

interface RunnerResult {
  definition: DataPinDefinition;
  value: PinValue;
}

interface RunnerParam {
  definition: ParamDefinition;
  value: PinValue;
  /** The value last read, or undefined when none has been. */
  lastRead?: PinValue;
  source: { node: RunnerNode; name: string } | null;
}

/** A link from an output, with where it leads. */
export interface RunnerLink extends LinkActivity {
  node: RunnerNode;
  input: string;
}

/** One graph of a `GraphRunner`: its main graph or a subgraph. */
export class RunnerGraph {
  readonly nodes: RunnerNode[] = [];
  active = false;
  /** Counts up each time the graph starts. */
  runs = 0;
  /** The boundary nodes, which show the graph's signature inside it. */
  start: RunnerNode | null = null;
  end: RunnerNode | null = null;
  /** The nodes of other graphs that stand for this one. */
  readonly users: RunnerNode[] = [];
  /** The user that last triggered it. The graph reads its params there. */
  caller: RunnerNode | null = null;

  constructor(readonly id: string) {}
}

/** One node of a running graph. Used only by `GraphRunner`. */
export class RunnerNode implements NodeContext {
  readonly nodeId: string;
  readonly implementation: NodeImplementation;
  readonly definition: NodeDefinition;
  readonly isPure: boolean;
  state: any;
  readonly outputs = new Map<string, RunnerLink[]>();
  readonly params = new Map<string, RunnerParam>();
  readonly results = new Map<string, RunnerResult>();
  /** The graph this node stands for. */
  subgraph: RunnerGraph | null = null;
  running = false;
  startFrame = 0;

  private runner: GraphRunner;
  private reading = false;

  constructor(
    runner: GraphRunner,
    readonly graph: RunnerGraph,
    node: GraphNode,
    definition: NodeDefinition,
    implementation: NodeImplementation
  ) {
    this.runner = runner;
    this.nodeId = node.id;
    this.definition = definition;
    this.implementation = implementation;
    this.isPure = isPureNode(definition);
    this.state = implementation.createState?.() ?? {};

    const values = new Map(Object.entries(node.params));
    for (const output of definition.outputs) this.outputs.set(output, []);
    for (const [name, pin] of Object.entries(definition.params))
      this.params.set(name, {
        definition: pin,
        value: values.has(name) ? values.get(name)! : defaultValue(pin),
        source: null,
      });
    for (const [name, pin] of Object.entries(definition.results))
      this.results.set(name, { definition: pin, value: defaultValue(pin) });
  }

  param(name: string): PinValue {
    const param = this.params.get(name);
    if (!param) throw this.unknownPin('param', name);
    return (param.lastRead = this.readParam(param));
  }

  private readParam({ definition, value, source }: RunnerParam): PinValue {
    if (!source) return value;
    const { node, name } = source;
    const { type } = node.results.get(name)!.definition;
    return clampValue(
      convertValue(node.readResult(name), type, definition.type),
      definition
    );
  }

  /** A result as it stands now. Results that pass between graphs are not stored. */
  readResult(name: string): PinValue {
    const { definition, value } = this.results.get(name)!;
    if (this.isPure) {
      this.implementation.evaluate?.(this);
      return this.results.get(name)!.value;
    }
    const { subgraph, graph } = this;
    if (!subgraph && this !== graph.start) return value;
    const source = !subgraph
      ? graph.caller
      : subgraph.active
      ? subgraph.end
      : null;
    // A result that leads back to itself has no value of its own.
    if (!source || this.reading) return defaultValue(definition);
    this.reading = true;
    try {
      return source.param(name);
    } finally {
      this.reading = false;
    }
  }

  setResult(name: string, value: PinValue): void {
    const result = this.results.get(name);
    if (!result) throw this.unknownPin('result', name);
    result.value = value;
  }

  fire(output: string): void {
    const targets = this.outputs.get(output);
    if (!targets) throw this.unknownPin('output', output);
    const { graph } = this;
    const run = graph.runs;
    // A trigger can stop this graph, and even start it again.
    for (let i = 0; i < targets.length && graph.runs === run; i++)
      this.runner.dispatch(targets[i]);
  }

  emit({ type, data }: EmittedCommand<GraphCommand>): void {
    this.runner.addCommand({
      type,
      graph: this.graph.id,
      node: this.nodeId,
      data,
    });
  }

  run(): void {
    if (this.runner.isStopped || !this.graph.active) return;
    this.running = true;
    this.startFrame = this.runner.currentFrame;
  }

  stop(): void {
    this.running = false;
  }

  /** Puts the node back to how it was before its graph first ran. */
  reset(): void {
    this.running = false;
    this.state = this.implementation.createState?.() ?? {};
    for (const result of this.results.values())
      result.value = defaultValue(result.definition);
  }

  inspect(): NodeActivity {
    const { subgraph, implementation, state } = this;
    const running =
      !this.runner.isStopped && (subgraph ? subgraph.active : this.running);
    const params: Record<string, PinValue> = {};
    for (const [name, { lastRead }] of this.params)
      if (lastRead !== undefined) params[name] = lastRead;
    return {
      id: this.nodeId,
      running,
      progress: (running && implementation.progress?.(state)) || null,
      params,
    };
  }

  serialize(): SavedNode {
    const results: Record<string, PinValue> = {};
    for (const [name, result] of this.results) results[name] = result.value;
    return copyJson({
      id: this.nodeId,
      definitionId: this.definition.id,
      version: this.definition.version,
      running: this.running,
      state: this.state,
      results,
    });
  }

  /** Missing state fields and unusable results keep the values they have. */
  restore(saved: SavedNode): void {
    const { state, results } = copyJson(saved);
    this.running = saved.running;
    this.state = { ...this.state, ...state };
    for (const [name, value] of Object.entries(results)) {
      const result = this.results.get(name);
      if (result && isValidValue(value, result.definition))
        result.value = value;
    }
  }

  private unknownPin(kind: string, name: string): Error {
    return new Error(`${this.definition.id} has no ${kind} ${name}`);
  }
}

function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
