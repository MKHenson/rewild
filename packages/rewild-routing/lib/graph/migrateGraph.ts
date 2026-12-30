import { NodeLibrary, NodeMigration } from './NodeLibrary';
import { Graph, GraphNode, PinRef, SavedNode } from './types';

/**
 * Brings a saved graph's nodes up to the library's versions. The given graph
 * is not changed. Nodes with an unknown definition or a newer version are left
 * as they are, for `validateGraph` to report.
 */
export function migrateGraph(graph: Graph, library: NodeLibrary): Graph {
  const pending = new Map<string, readonly NodeMigration[]>();

  const nodes = graph.nodes.map((node) => {
    const migrations = library
      .getMigrations(node.definitionId)
      .slice(node.version - 1);
    if (!migrations.length) return node;
    pending.set(node.id, migrations);
    return migrateNode(node, migrations);
  });

  if (!pending.size) return graph;

  const links = graph.links.map(({ from, to }) => ({
    from: migrateRef(from, pending.get(from.node), 'outputs', 'results'),
    to: migrateRef(to, pending.get(to.node), 'inputs', 'params'),
  }));

  return { ...graph, nodes, links };
}

/**
 * Brings a saved node's state and results up to the library's version. The
 * given node is not changed. Returns null when its definition is unknown or
 * older than the save.
 */
export function migrateSavedNode(
  saved: SavedNode,
  library: NodeLibrary
): SavedNode | null {
  const definition = library.get(saved.definitionId);
  if (!definition || definition.version < saved.version) return null;

  let { state, results } = saved;
  const migrations = library
    .getMigrations(saved.definitionId)
    .slice(saved.version - 1);
  for (const migration of migrations) {
    results = renameKeys(results, migration.rename?.results);
    if (migration.state) state = migration.state(state);
  }
  return { ...saved, version: definition.version, state, results };
}

function migrateNode(
  node: GraphNode,
  migrations: readonly NodeMigration[]
): GraphNode {
  let params = node.params;
  for (const migration of migrations) {
    params = renameKeys(params, migration.rename?.params);
    if (migration.params) params = migration.params(params);
  }
  return { ...node, version: node.version + migrations.length, params };
}

function migrateRef(
  ref: PinRef,
  migrations: readonly NodeMigration[] | undefined,
  triggers: 'inputs' | 'outputs',
  data: 'params' | 'results'
): PinRef {
  if (!migrations) return ref;
  let pin = ref.pin;
  for (const { rename } of migrations)
    pin = renamed(pin, { ...rename?.[triggers], ...rename?.[data] });
  return { node: ref.node, pin };
}

function renameKeys<T>(
  record: Record<string, T>,
  names?: Record<string, string>
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).map(([name, value]) => [renamed(name, names), value])
  );
}

function renamed(name: string, names?: Record<string, string>): string {
  return names && Object.prototype.hasOwnProperty.call(names, name)
    ? names[name]
    : name;
}
