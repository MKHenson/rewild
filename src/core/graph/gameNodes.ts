import {
  flowNodes,
  NodeDefinition,
  NodeImplementation,
  NodeLibrary,
} from 'rewild-routing';
import { assetActions } from '../routing/actions';

/** What a level's graph can ask the game to do. */
export type GameCommand =
  | { type: 'enter-container'; node: string; data: { container: string } }
  | { type: 'travel'; node: string; data: { level: string } }
  | {
      type: 'show-message';
      node: string;
      data: {
        title: string;
        message: string;
        image: string;
        /** Shows it in a dialog. The host sends `message-closed` once it closes. */
        openModal: boolean;
        /** Keeps it in the personal assistant. */
        addToAssistant: boolean;
      };
    }
  | {
      type: 'asset-action';
      node: string;
      data: { asset: string; action: string };
    };

/** What the game tells a level's graph. */
export type GameEvent =
  | { type: 'level-start' }
  | { type: 'container-exit'; data: { container: string } }
  | { type: 'message-closed'; node: string }
  | { type: 'volume-enter' | 'volume-exit'; data: { volume: string } };

export const LEVEL_START = 'rewild.level-start';
export const CONTAINER = 'rewild.container';
export const TRIGGER_VOLUME = 'rewild.trigger-volume';
export const TRAVEL = 'rewild.travel';
export const MESSAGE_USER = 'rewild.message-user';

/** The id of the node that tells assets of `type` to do `action`. */
export function assetActionId(type: string, action: string): string {
  return `rewild.${type}.${action}`;
}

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

for (const { definition, implementation } of flowNodes)
  register(definition, implementation);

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

register(
  {
    id: TRIGGER_VOLUME,
    version: 1,
    category: 'Events',
    description: 'Fires when the player enters or leaves a trigger volume.',
    inputs: [],
    outputs: ['entered', 'exited'],
    params: { volume: { type: 'asset', assetType: 'trigger-volume' } },
    results: {
      inside: { type: 'bool', description: 'True while the player is in it.' },
    },
  },
  {
    events: ['volume-enter', 'volume-exit'],
    onEvent(context, event) {
      if (event.data?.volume !== context.param('volume')) return;
      const inside = event.type === 'volume-enter';
      context.setResult('inside', inside);
      context.fire(inside ? 'entered' : 'exited');
    },
  }
);

register(
  {
    id: TRAVEL,
    version: 1,
    category: 'Actions',
    description: 'Leaves this level and takes the player to another.',
    inputs: ['start'],
    outputs: [],
    params: { level: { type: 'level' } },
    results: {},
  },
  {
    onEnter(context) {
      const level = context.param('level') as string | null;
      if (level) context.emit({ type: 'travel', data: { level } });
    },
  }
);

register(
  {
    id: MESSAGE_USER,
    version: 1,
    category: 'Actions',
    description:
      'Sends the player a message. Fires exit when its dialog closes, or at once without one.',
    inputs: ['start'],
    outputs: ['exit'],
    params: {
      title: { type: 'string' },
      message: {
        type: 'string',
        multiline: true,
        description: 'Each line is a paragraph.',
      },
      image: {
        type: 'string',
        description: 'The URL of a picture to show above the title.',
      },
      openModal: {
        type: 'bool',
        default: true,
        description: 'Shows the message in a dialog.',
      },
      addToAssistant: {
        type: 'bool',
        default: true,
        description: "Keeps the message in the personal assistant's Messages.",
      },
    },
    results: {},
  },
  {
    onEnter(context) {
      const openModal = context.param('openModal') as boolean;
      context.emit({
        type: 'show-message',
        data: {
          title: context.param('title') as string,
          message: context.param('message') as string,
          image: context.param('image') as string,
          openModal,
          addToAssistant: context.param('addToAssistant') as boolean,
        },
      });
      if (!openModal) context.fire('exit');
    },
    events: ['message-closed'],
    onEvent: (context) => context.fire('exit'),
  }
);

for (const [type, actions] of Object.entries(assetActions))
  for (const [action, label] of Object.entries(actions))
    register(
      {
        id: assetActionId(type, action),
        version: 1,
        category: 'Actions',
        description: `${label} a ${type}.`,
        inputs: ['start'],
        outputs: [],
        params: { [type]: { type: 'asset', assetType: type } },
        results: {},
      },
      {
        onEnter(context) {
          const asset = context.param(type) as string | null;
          if (asset)
            context.emit({ type: 'asset-action', data: { asset, action } });
        },
      }
    );
