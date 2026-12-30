import { NodeLibrary } from './NodeLibrary';
import { NodeDefinition } from './types';

function define(changes: Partial<NodeDefinition> = {}): NodeDefinition {
  return {
    id: 'test.node',
    version: 1,
    category: 'Test',
    description: '',
    inputs: ['start'],
    outputs: ['finished'],
    params: {},
    results: {},
    ...changes,
  };
}

describe('NodeLibrary', () => {
  it('returns registered definitions', () => {
    const library = new NodeLibrary();
    const definition = define();
    library.register(definition);

    expect(library.get('test.node')).toBe(definition);
    expect(library.get('missing')).toBeNull();
    expect(library.getAll()).toEqual([definition]);
  });

  it('refuses a second definition with the same id', () => {
    const library = new NodeLibrary();
    library.register(define());
    expect(() => library.register(define())).toThrow('already exists');
  });

  it('needs a migration for every earlier version', () => {
    const library = new NodeLibrary();
    const definition = define({ version: 3 });
    expect(() => library.register(definition, [{}])).toThrow('2 migrations');
    expect(() => library.register(definition, [{}, {}])).not.toThrow();
  });

  it.each<[string, Partial<NodeDefinition>, string]>([
    ['version', { version: 0 }, 'invalid version'],
    [
      'input and param with one name',
      { params: { start: { type: 'number' } } },
      'more than one pin',
    ],
    [
      'output and result with one name',
      { results: { finished: { type: 'bool' } } },
      'more than one pin',
    ],
    [
      'unknown type',
      { params: { a: { type: 'colour' as 'number' } } },
      'unknown type',
    ],
    ['enum without values', { params: { a: { type: 'enum' } } }, 'no values'],
    [
      'default outside its limits',
      { params: { a: { type: 'number', default: -1, min: 0 } } },
      'invalid default',
    ],
  ])('refuses a bad definition: %s', (_, changes, message) => {
    expect(() => new NodeLibrary().register(define(changes))).toThrow(message);
  });

  it('allows an input and an output with one name', () => {
    const definition = define({ inputs: ['go'], outputs: ['go'] });
    expect(() => new NodeLibrary().register(definition)).not.toThrow();
  });
});
