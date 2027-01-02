import {
  Graph,
  GraphNode,
  NodeDefinition,
  PinSignature,
  PinType,
} from './types';

/** The node inside a graph that shows its signature's inputs and params. */
export const START = 'rewild.start';
/** The node inside a graph that shows its signature's outputs and results. */
export const END = 'rewild.end';

/** The input that starts a graph used as a node. Every signature has it. */
export const ENTER = 'Enter';
/** The output that stops a graph used as a node. Every signature has it. */
export const EXIT = 'Exit';

export type PinKind = keyof PinSignature;

export const EMPTY_SIGNATURE: PinSignature = {
  inputs: [ENTER],
  outputs: [EXIT],
  params: {},
  results: {},
};

/** The pins a graph shows when it is used as a node. */
export function signatureOf(graph: Graph): PinSignature {
  return graph.signature ?? EMPTY_SIGNATURE;
}

export const startNode: NodeDefinition = {
  id: START,
  version: 1,
  category: 'Events',
  description:
    'What comes into this graph. Its pins show on the left of the node that stands for the graph.',
  inputs: [],
  outputs: EMPTY_SIGNATURE.inputs,
  params: {},
  results: {},
};

export const endNode: NodeDefinition = {
  id: END,
  version: 1,
  category: 'Flow',
  description:
    'What goes out of this graph. Its pins show on the right of the node that stands for the graph.',
  inputs: EMPTY_SIGNATURE.outputs,
  outputs: [],
  params: {},
  results: {},
};

/** True for the start and end of a graph, which it always has one of each of. */
export function isBoundaryNode({ definitionId }: GraphNode): boolean {
  return definitionId === START || definitionId === END;
}

/** An empty graph that can be used as a node. */
export function createSubgraph(): Graph {
  return {
    nodes: [
      { id: 'start', definitionId: START, version: 1, params: {} },
      { id: 'end', definitionId: END, version: 1, params: {} },
    ],
    links: [],
    signature: EMPTY_SIGNATURE,
  };
}

/** True for the pins that every signature has. */
export function isFixedPin(kind: PinKind, name: string): boolean {
  return (
    (kind === 'inputs' && name === ENTER) ||
    (kind === 'outputs' && name === EXIT)
  );
}

export function pinNames(signature: PinSignature, kind: PinKind): string[] {
  const pins = signature[kind];
  return Array.isArray(pins) ? pins : Object.keys(pins);
}

/** True when a new pin of this kind can have this name. */
export function isFreeName(
  signature: PinSignature,
  kind: PinKind,
  name: string
): boolean {
  const kinds: PinKind[] =
    kind === 'inputs' || kind === 'params'
      ? ['inputs', 'params']
      : ['outputs', 'results'];
  return (
    !!name && !kinds.some((other) => pinNames(signature, other).includes(name))
  );
}

/** Adds a pin, or sets the type of a data pin that is there. */
export function setSignaturePin(
  signature: PinSignature,
  kind: PinKind,
  name: string,
  type: PinType
): PinSignature {
  if (kind === 'params' || kind === 'results')
    return { ...signature, [kind]: { ...signature[kind], [name]: { type } } };
  return signature[kind].includes(name)
    ? signature
    : { ...signature, [kind]: [...signature[kind], name] };
}

/** Gives a pin another name, or removes it when `to` is null. */
export function renameSignaturePin(
  signature: PinSignature,
  kind: PinKind,
  from: string,
  to: string | null
): PinSignature {
  const renamed = (name: string) =>
    name !== from ? [name] : to === null ? [] : [to];
  if (kind === 'params' || kind === 'results')
    return {
      ...signature,
      [kind]: Object.fromEntries(
        Object.entries(signature[kind]).flatMap(([name, pin]) =>
          renamed(name).map((key) => [key, pin])
        )
      ),
    };
  return { ...signature, [kind]: signature[kind].flatMap(renamed) };
}
