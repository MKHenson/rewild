import { Graph, MAIN_GRAPH } from 'rewild-routing';
import { containerOf } from './LevelLibrary';

/**
 * The graphs of a level by id: the level's own is `MAIN_GRAPH`, and each
 * container's has the container's id.
 */
export type GraphMap = ReadonlyMap<string, Graph>;

/** True when container `inner` is `outer`, or is inside it at any depth. */
export function isInside(
  graphs: GraphMap,
  inner: string,
  outer: string
): boolean {
  const seen = new Set([outer]);
  for (const id of seen)
    for (const node of graphs.get(id)?.nodes ?? []) {
      const child = containerOf(node);
      if (child !== null) seen.add(child);
    }
  return seen.has(inner);
}

/**
 * The containers whose assets each graph can use: its own, and those that are
 * sure to be running while it is. A container that several graphs hold is only
 * sure of the containers that all of them are sure of.
 */
export function findReach(graphs: GraphMap): Map<string, Set<string>> {
  const parents = new Map<string, Set<string>>();
  for (const [id, { nodes }] of graphs)
    for (const node of nodes) {
      const child = containerOf(node);
      if (child === null) continue;
      if (!parents.has(child)) parents.set(child, new Set());
      parents.get(child)!.add(id);
    }

  const reach = new Map([[MAIN_GRAPH, new Set<string>()]]);
  const visit = (id: string): Set<string> => {
    const known = reach.get(id);
    if (known) return known;
    // Stands in for a container inside itself, which the editor refuses.
    reach.set(id, new Set([id]));
    const [first, ...others] = Array.from(parents.get(id) ?? [], visit);
    const shared = Array.from(first ?? []).filter((container) =>
      others.every((other) => other.has(container))
    );
    const found = new Set([id, ...shared]);
    reach.set(id, found);
    return found;
  };
  for (const id of graphs.keys()) visit(id);
  return reach;
}
