/** Types that name something in the project by its id. */
export type ReferenceType = 'asset' | 'level' | 'container' | 'sound';

export type ScalarType =
  | 'bool'
  | 'number'
  | 'vec3'
  | 'quat'
  | 'string'
  | 'enum'
  | ReferenceType;

export type PinType = ScalarType | `list<${ScalarType}>`;

/** A pin's value as plain JSON. References are ids, vectors are arrays. */
export type PinValue = string | number | boolean | null | PinValue[];

export interface DataPinDefinition {
  type: PinType;
  /** Without one, the pin's default is the empty value of its type. */
  default?: PinValue;
  /** The choices of an `enum`. */
  values?: string[];
  description?: string;
}

export interface ParamDefinition extends DataPinDefinition {
  min?: number;
  max?: number;
  /** The type of asset an `asset` param is for. An editor offers only those. */
  assetType?: string;
  /** True for a `string` that may have several lines. */
  multiline?: boolean;
  /** True for a param that is only set by the author, never by a link. */
  unlinkable?: boolean;
}

/**
 * The pins a node shows. Names are unique across `inputs` and `params`, and
 * across `outputs` and `results`, so a link end needs only a pin name.
 */
export interface PinSignature {
  inputs: string[];
  outputs: string[];
  params: Record<string, ParamDefinition>;
  results: Record<string, DataPinDefinition>;
}

/** Describes a node type. Plain JSON, so any runtime can read it. */
export interface NodeDefinition extends PinSignature {
  id: string;
  /** Counts up from 1. Raise it when saved nodes need a migration. */
  version: number;
  category: string;
  description: string;
}

export interface GraphNode {
  /** Unique within the graph. */
  id: string;
  /** The `id` of the node's definition. */
  definitionId: string;
  /** The definition version the node was saved with. */
  version: number;
  /** Values set by the author. A param left out uses its default. */
  params: Record<string, PinValue>;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** What a node remembers while its graph runs. */
export type NodeState = { [key: string]: JsonValue };

/** A node of a running graph, as saved. */
export interface SavedNode {
  id: string;
  definitionId: string;
  /** The definition version the node ran with. */
  version: number;
  running: boolean;
  state: NodeState;
  results: Record<string, PinValue>;
}

/** A graph inside a running graph, as saved. */
export interface SavedSubgraph {
  id: string;
  running: boolean;
  /** The node that last triggered it, and the graph that node is in. */
  caller: { graph: string; node: string } | null;
  nodes: SavedNode[];
}

/** A running graph as plain JSON. Pure nodes are left out. */
export interface GraphState {
  stopped: boolean;
  nodes: SavedNode[];
  subgraphs?: SavedSubgraph[];
}

export interface PinRef {
  node: string;
  pin: string;
}

/** Joins an output to an input, or a result to a param. */
export interface GraphLink {
  from: PinRef;
  to: PinRef;
}

export interface Graph {
  nodes: GraphNode[];
  /** An output fires its links in the order they have here. */
  links: GraphLink[];
  /** The pins the graph shows when it is used as a node. */
  signature?: PinSignature;
}
