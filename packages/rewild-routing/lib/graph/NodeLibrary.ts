import {
  DataPinDefinition,
  NodeDefinition,
  NodeState,
  PinSignature,
  PinValue,
} from './types';
import { isPinType, isValidValue, listItemType } from './values';

/** Takes a saved node from one version of its definition to the next. */
export interface NodeMigration {
  /** Old pin names to new ones. Params, links and saved results follow. */
  rename?: Partial<Record<keyof PinSignature, Record<string, string>>>;
  /** Rewrites the param values, after any renames. */
  params?(params: Record<string, PinValue>): Record<string, PinValue>;
  /** Rewrites the state of a node saved while its graph ran. */
  state?(state: NodeState): NodeState;
}

interface LibraryEntry {
  definition: NodeDefinition;
  migrations: NodeMigration[];
}

/** The node types that graphs can use. */
export class NodeLibrary {
  private entries = new Map<string, LibraryEntry>();

  /**
   * Adds a node type. `migrations[0]` takes version 1 to version 2, and so on,
   * with one for every version before the current one. Throws when the
   * definition is not valid.
   */
  register(definition: NodeDefinition, migrations: NodeMigration[] = []): void {
    const { id, version } = definition;
    if (this.entries.has(id)) throw new Error(`Node ${id} already exists`);
    if (!Number.isInteger(version) || version < 1)
      throw new Error(`Node ${id} has an invalid version`);
    if (migrations.length !== version - 1)
      throw new Error(
        `Node ${id} needs ${version - 1} migrations, got ${migrations.length}`
      );

    checkNames(id, [...definition.inputs, ...Object.keys(definition.params)]);
    checkNames(id, [...definition.outputs, ...Object.keys(definition.results)]);
    checkDataPins(id, definition.params);
    checkDataPins(id, definition.results);

    this.entries.set(id, { definition, migrations });
  }

  get(id: string): NodeDefinition | null {
    return this.entries.get(id)?.definition ?? null;
  }

  getMigrations(id: string): readonly NodeMigration[] {
    return this.entries.get(id)?.migrations ?? [];
  }

  getAll(): NodeDefinition[] {
    return Array.from(this.entries.values(), (entry) => entry.definition);
  }
}

function checkNames(id: string, names: string[]): void {
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated !== undefined)
    throw new Error(`Node ${id} has more than one pin named ${repeated}`);
}

function checkDataPins(
  id: string,
  pins: Record<string, DataPinDefinition>
): void {
  for (const [name, pin] of Object.entries(pins)) {
    if (!isPinType(pin.type))
      throw new Error(`Pin ${name} of node ${id} has unknown type ${pin.type}`);
    if ((listItemType(pin.type) ?? pin.type) === 'enum' && !pin.values?.length)
      throw new Error(`Enum pin ${name} of node ${id} has no values`);
    if (pin.default !== undefined && !isValidValue(pin.default, pin))
      throw new Error(`Pin ${name} of node ${id} has an invalid default`);
  }
}
