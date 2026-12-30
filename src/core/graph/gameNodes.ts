import {
  NodeDefinition,
  NodeImplementation,
  NodeLibrary,
} from 'rewild-routing';

/** What a level's graph can ask the game to do. */
export type GameCommand = {
  type: 'enter-container';
  node: string;
  data: { container: string };
};

/** What the game tells a level's graph. */
export type GameEvent =
  | { type: 'level-start' }
  | { type: 'container-exit'; data: { container: string } };

export const LEVEL_START = 'rewild.level-start';
export const CONTAINER = 'rewild.container';

/** The nodes a level's graph can use. */
export const nodeLibrary = new NodeLibrary();

/** The code of each node in `nodeLibrary`, by definition id. */
export const nodeImplementations = new Map<
  string,
  NodeImplementation<any, GameCommand>
>();

function register<S>(
  definition: NodeDefinition,
  implementation: NodeImplementation<S, GameCommand>
): void {
  nodeLibrary.register(definition);
  nodeImplementations.set(definition.id, implementation);
}

register(
  {
    id: LEVEL_START,
    version: 1,
    category: 'Events',
    description: 'Fires once, when the level starts.',
    inputs: [],
    outputs: ['start'],
    params: {},
    results: {},
  },
  {
    events: ['level-start'],
    onEvent: (context) => context.fire('start'),
  }
);

register(
  {
    id: CONTAINER,
    version: 1,
    category: 'Containers',
    description: 'Enters a container of the level, and fires when it exits.',
    inputs: ['Enter'],
    outputs: ['Exit'],
    params: { container: { type: 'container' } },
    results: {},
  },
  {
    onEnter(context) {
      const container = context.param('container') as string | null;
      if (container !== null)
        context.emit({ type: 'enter-container', data: { container } });
    },
    events: ['container-exit'],
    onEvent(context, event) {
      if (event.data?.container === context.param('container'))
        context.fire('Exit');
    },
  }
);
