import { Image, Label, Stack, UINode } from 'rewild-gpu-ui';
import { resolveAssetUrl } from 'rewild-renderer/lib/managers/AssetUrls';

const IMAGE_MAX_WIDTH = 552;
const IMAGE_HEIGHT = 200;

/** A message the game shows the player, and keeps in the assistant's Messages tab. */
export interface GameMessage {
  title: string;
  /** A picture shown above the title: a shared asset path or a full URL. */
  image?: string;
  paragraphs: readonly string[];
  /** Keys and what each does, listed in two columns under the text. */
  controls?: readonly (readonly [key: string, action: string])[];
}

/** Shown when the player enters the game. */
export const WELCOME_MESSAGE: GameMessage = {
  title: 'Welcome to RE-WILD',
  image: 'screenshots/shoal/leap.webp',
  paragraphs: [
    'This game is a work in progress, so expect rough edges and missing pieces.',
    'You are free to explore. A portal will take you to different areas, head towards the blue marker to find one.',
    'Keep an eye on the creatures in the water. Not all of them are friendly.',
  ],
  controls: [
    ['W A S D', 'Move'],
    ['Mouse', 'Look around'],
    ['Shift', 'Sprint'],
    ['Space', 'Jump, or swim up'],
    ['C', 'Crouch, or dive'],
    ['E', 'Pick up or interact'],
    ['Left click', 'Strike with held item'],
    ['Right click', 'Aim held item'],
    ['1, 2, 3…', 'Use a quick slot'],
    ['Q', 'Drop selected item'],
    ['I', 'Backpack'],
    ['F', 'Flashlight'],
    ['P', 'Assistant and messages'],
    ['Esc', 'Menu'],
  ],
};

function controlRow(key: string, action: string): UINode {
  const row = new UINode({
    name: 'control',
    style: { width: '50%', padding: [3, 8, 3, 0] },
  });
  row.append(
    new Label({
      text: key,
      name: 'key',
      style: { width: 90, flexShrink: 0, fontWeight: 'bold' },
    }),
    new Label({
      text: action,
      name: 'action',
      style: { flexGrow: 1, flexBasis: 0 },
    })
  );
  return row;
}

/** Draws the message's picture, title, text and controls. */
export function drawMessage(message: GameMessage): UINode {
  const node = new Stack({
    name: 'message',
    style: {
      color: 'onSurface',
      fontSize: 15,
      lineHeight: 1.35,
      flexShrink: 0,
    },
    children: [
      ...(message.image
        ? [
            new Image({
              src: resolveAssetUrl(message.image),
              fit: 'cover',
              style: {
                width: '100%',
                maxWidth: IMAGE_MAX_WIDTH,
                height: IMAGE_HEIGHT,
                borderRadius: 8,
              },
            }),
          ]
        : []),
      ...(message.title
        ? [
            new Label({
              text: message.title,
              name: 'title',
              style: { fontSize: 24, fontWeight: 'bold' },
            }),
          ]
        : []),
      ...message.paragraphs.map((text) => new Label({ text })),
    ],
  }).node;
  if (message.controls) {
    const controls = new UINode({
      name: 'controls',
      style: { flexWrap: 'wrap', fontSize: 14 },
    });
    controls.append(
      ...message.controls.map(([key, action]) => controlRow(key, action))
    );
    node.append(controls);
  }
  return node;
}
