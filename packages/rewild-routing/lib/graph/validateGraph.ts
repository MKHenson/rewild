import { NodeLookup } from './NodeLibrary';
import {
  Graph,
  GraphLink,
  GraphNode,
  NodeDefinition,
  ParamDefinition,
  PinRef,
} from './types';
import { canLinkData, isValidValue } from './values';

export type GraphIssueReason =
  | 'duplicate-node'
  | 'unknown-definition'
  | 'wrong-version'
  | 'unknown-node'
  | 'unknown-pin'
  | 'invalid-value'
  | 'kind-mismatch'
  | 'type-mismatch'
  | 'duplicate-link'
  | 'param-already-linked'
  | 'unlinkable-param'
  | 'out-of-reach'
  | 'data-loop';

export interface GraphIssue {
  reason: GraphIssueReason;
  message: string;
  node: string;
  pin?: string;
  /** Index of the link in the graph, when the issue is with a link. */
  link?: number;
}

/** A pin found in a definition. `data` is null for a trigger. */
interface FoundPin {
  data: ParamDefinition | null;
}

/** True for a node without triggers, whose results are worked out when read. */
export function isPureNode(definition: NodeDefinition): boolean {
  return !definition.inputs.length && !definition.outputs.length;
}

/** Everything wrong with a graph, or an empty list. Migrate the graph first. */
export function validateGraph(graph: Graph, library: NodeLookup): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const definitions = new Map<string, NodeDefinition | null>();

  for (const node of graph.nodes) {
    if (definitions.has(node.id)) {
      issues.push({
        reason: 'duplicate-node',
        message: `More than one node has the id ${node.id}`,
        node: node.id,
      });
      continue;
    }

    const definition = library.definitionOf(node, graph);
    const usable = definition?.version === node.version ? definition : null;
    definitions.set(node.id, usable);

    if (!definition) {
      issues.push({
        reason: 'unknown-definition',
        message: `There is no node definition ${node.definitionId}`,
        node: node.id,
      });
    } else if (!usable) {
      issues.push({
        reason: 'wrong-version',
        message: `${node.definitionId} is version ${definition.version}, but the node is version ${node.version}`,
        node: node.id,
      });
    } else {
      for (const [name, value] of Object.entries(node.params)) {
        const param = own(usable.params, name);
        if (!param) {
          issues.push({
            reason: 'unknown-pin',
            message: `${node.definitionId} has no param ${name}`,
            node: node.id,
            pin: name,
          });
        } else if (!isValidValue(value, param)) {
          issues.push({
            reason: 'invalid-value',
            message: `${JSON.stringify(
              value
            )} is not valid for ${name}, of type ${param.type}`,
            node: node.id,
            pin: name,
          });
        }
      }
    }
  }

  const seenLinks = new Set<string>();
  const linkedParams = new Set<string>();
  const dataLinks: GraphLink[] = [];

  graph.links.forEach((link, index) => {
    const { from, to } = link;
    const source = findPin(from, 'from', index, definitions, issues);
    const target = findPin(to, 'to', index, definitions, issues);
    if (!source || !target) return;

    const report = (reason: GraphIssueReason, message: string) =>
      issues.push({ reason, message, node: to.node, pin: to.pin, link: index });

    if (!source.data !== !target.data) {
      report(
        'kind-mismatch',
        `${from.pin} and ${to.pin} must both be triggers or both be data`
      );
      return;
    }

    const targetKey = JSON.stringify([to.node, to.pin]);
    const linkKey = JSON.stringify([from.node, from.pin, to.node, to.pin]);

    if (seenLinks.has(linkKey)) {
      report('duplicate-link', `${from.pin} is already linked to ${to.pin}`);
      return;
    }
    seenLinks.add(linkKey);

    if (!source.data || !target.data) return;

    if (target.data.unlinkable) {
      report('unlinkable-param', `${to.pin} cannot be set by a link`);
      return;
    }
    if (linkedParams.has(targetKey)) {
      report('param-already-linked', `${to.pin} already has a link`);
      return;
    }
    linkedParams.add(targetKey);

    if (!canLinkData(source.data, target.data)) {
      report(
        'type-mismatch',
        `${from.pin} (${source.data.type}) cannot be read by ${to.pin} (${target.data.type})`
      );
      return;
    }
    dataLinks.push(link);
  });

  findDataLoops(dataLinks, definitions, issues);
  return issues;
}

/**
 * Splits off the nodes the library cannot run, because it has no definition for
 * them or another version of it. `graph` is the rest, without their links.
 */
export function splitUnusableNodes(
  graph: Graph,
  library: NodeLookup
): { graph: Graph; unusable: GraphNode[] } {
  const isUsable = ({ definitionId, version }: GraphNode) =>
    library.get(definitionId)?.version === version;
  const unusable = graph.nodes.filter((node) => !isUsable(node));
  if (!unusable.length) return { graph, unusable };

  const nodes = graph.nodes.filter(isUsable);
  const ids = new Set(unusable.map((node) => node.id));
  const links = graph.links.filter(
    ({ from, to }) => !ids.has(from.node) && !ids.has(to.node)
  );
  return { graph: { ...graph, nodes, links }, unusable };
}

function findPin(
  ref: PinRef,
  end: 'from' | 'to',
  link: number,
  definitions: Map<string, NodeDefinition | null>,
  issues: GraphIssue[]
): FoundPin | null {
  const definition = definitions.get(ref.node);
  if (definition === undefined) {
    issues.push({
      reason: 'unknown-node',
      message: `There is no node ${ref.node}`,
      node: ref.node,
      pin: ref.pin,
      link,
    });
    return null;
  }
  if (!definition) return null;

  const triggers = end === 'from' ? definition.outputs : definition.inputs;
  if (triggers.includes(ref.pin)) return { data: null };

  const data = own(
    end === 'from' ? definition.results : definition.params,
    ref.pin
  );
  if (data) return { data };

  issues.push({
    reason: 'unknown-pin',
    message: `${definition.id} has no ${
      end === 'from' ? 'output or result' : 'input or param'
    } ${ref.pin}`,
    node: ref.node,
    pin: ref.pin,
    link,
  });
  return null;
}

/**
 * Reports nodes without triggers that read their own results. They are worked
 * out when read, so such a loop would never end.
 */
function findDataLoops(
  links: GraphLink[],
  definitions: Map<string, NodeDefinition | null>,
  issues: GraphIssue[]
): void {
  const isPure = (id: string) => isPureNode(definitions.get(id)!);

  const sources = new Map<string, string[]>();
  for (const { from, to } of links) {
    if (!isPure(from.node) || !isPure(to.node)) continue;
    const list = sources.get(to.node);
    if (list) list.push(from.node);
    else sources.set(to.node, [from.node]);
  }

  const done = new Set<string>();
  const path = new Set<string>();

  const visit = (id: string) => {
    if (done.has(id)) return;
    if (path.has(id)) {
      issues.push({
        reason: 'data-loop',
        message: `${id} reads its own result`,
        node: id,
      });
      return;
    }
    path.add(id);
    for (const source of sources.get(id) ?? []) visit(source);
    path.delete(id);
    done.add(id);
  };

  for (const id of sources.keys()) visit(id);
}

function own<T>(record: Record<string, T>, key: string): T | null {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : null;
}
