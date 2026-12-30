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
  source: { node: RunnerNode; result: RunnerResult } | null;
}

/** One node of a running graph. Used only by `GraphRunner`. */
export class RunnerNode implements NodeContext {
  readonly nodeId: string;
  readonly implementation: NodeImplementation;
  readonly definition: NodeDefinition;
  readonly isPure: boolean;
  state: any;
  readonly outputs = new Map<string, { node: RunnerNode; input: string }[]>();
  readonly params = new Map<string, RunnerParam>();
  readonly results = new Map<string, RunnerResult>();
  running = false;
  startFrame = 0;

  private runner: GraphRunner;

  constructor(
    runner: GraphRunner,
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
    if (!param.source) return param.value;

    const { node, result } = param.source;
    if (node.isPure) node.implementation.evaluate?.(node);
    return clampValue(
      convertValue(result.value, result.definition.type, param.definition.type),
      param.definition
    );
  }

  setResult(name: string, value: PinValue): void {
    const result = this.results.get(name);
    if (!result) throw this.unknownPin('result', name);
    result.value = value;
  }

  fire(output: string): void {
    const targets = this.outputs.get(output);
    if (!targets) throw this.unknownPin('output', output);
    for (let i = 0; i < targets.length; i++)
      this.runner.dispatch(targets[i].node, targets[i].input);
  }

  emit({ type, data }: EmittedCommand<GraphCommand>): void {
    this.runner.addCommand({ type, node: this.nodeId, data });
  }

  run(): void {
    if (this.runner.isStopped) return;
    this.running = true;
    this.startFrame = this.runner.currentFrame;
  }

  stop(): void {
    this.running = false;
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
