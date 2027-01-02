import { NodeImplementation } from './nodeImplementation';
import { endNode, startNode } from './signature';
import { NodeDefinition } from './types';

/** A node's definition with its code, ready to register. */
export interface NodeType<S = any> {
  definition: NodeDefinition;
  implementation: NodeImplementation<S>;
}

export const branchNode: NodeType = {
  definition: {
    id: 'rewild.branch',
    version: 1,
    category: 'Flow',
    description: 'Fires one of two outputs, by whether a condition holds.',
    inputs: ['start'],
    outputs: ['true', 'false'],
    params: { condition: { type: 'bool' } },
    results: {},
  },
  implementation: {
    onEnter: (context) =>
      context.fire(context.param('condition') ? 'true' : 'false'),
  },
};

const SEQUENCE_OUTPUTS = ['first', 'second', 'third', 'fourth'];

export const sequenceNode: NodeType = {
  definition: {
    id: 'rewild.sequence',
    version: 1,
    category: 'Flow',
    description:
      'Fires its outputs in order. Everything one sets off finishes before the next fires, except nodes that wait.',
    inputs: ['start'],
    outputs: SEQUENCE_OUTPUTS,
    params: {},
    results: {},
  },
  implementation: {
    onEnter(context) {
      for (let i = 0; i < SEQUENCE_OUTPUTS.length; i++)
        context.fire(SEQUENCE_OUTPUTS[i]);
    },
  },
};

export const delayNode: NodeType<{ remaining: number; total: number }> = {
  definition: {
    id: 'rewild.delay',
    version: 1,
    category: 'Flow',
    description:
      'Waits a number of seconds. While it waits, start does nothing, restart waits the full time again and cancel ends the wait.',
    inputs: ['start', 'restart', 'cancel'],
    outputs: ['finished', 'cancelled'],
    params: { seconds: { type: 'number', default: 1, min: 0 } },
    results: {
      remaining: { type: 'number', description: 'Seconds left to wait.' },
    },
  },
  implementation: {
    createState: () => ({ remaining: 0, total: 0 }),
    onEnter(context, input, state) {
      if (input === 'cancel') {
        if (!context.running) return;
        context.stop();
        context.setResult('remaining', 0);
        context.fire('cancelled');
        return;
      }
      if (input === 'start' && context.running) return;
      state.total = state.remaining = context.param('seconds') as number;
      context.setResult('remaining', state.remaining);
      context.run();
    },
    onUpdate(context, delta, state) {
      state.remaining = Math.max(0, state.remaining - delta);
      context.setResult('remaining', state.remaining);
      if (state.remaining > 0) return;
      context.stop();
      context.fire('finished');
    },
    progress: ({ remaining, total }) => ({
      elapsed: Math.max(0, total - remaining),
      total,
    }),
  },
};

export const nextFrameNode: NodeType = {
  definition: {
    id: 'rewild.next-frame',
    version: 1,
    category: 'Flow',
    description:
      'Fires on the frame after it is started. Starting it again while it waits does nothing.',
    inputs: ['start'],
    outputs: ['next'],
    params: {},
    results: {},
  },
  implementation: {
    onEnter(context) {
      if (!context.running) context.run();
    },
    onUpdate(context) {
      context.stop();
      context.fire('next');
    },
  },
};

/** Nodes that direct a graph and need nothing from its host. */
export const flowNodes: readonly NodeType[] = [
  { definition: startNode, implementation: {} },
  { definition: endNode, implementation: {} },
  branchNode,
  sequenceNode,
  delayNode,
  nextFrameNode,
];
