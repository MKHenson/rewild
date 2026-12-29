import { Label, Stack, UIComponent, UINode } from 'rewild-gpu-ui';
import { drawMessage, GameMessage } from '../messages/GameMessage';

/** The assistant's Messages tab: every message the player was sent, newest first. */
export class MessagesTab implements UIComponent {
  readonly node: UINode;

  constructor(private readonly messages: readonly GameMessage[]) {
    this.node = new Stack({
      name: 'messages',
      gap: 'xxl',
      // Keeps its full height, so the tab's panel scrolls.
      style: { padding: [32, 32, 32, 32], flexShrink: 0 },
    }).node;
    this.refresh();
  }

  /** Lists the messages again. The assistant calls it each time it opens. */
  refresh(): void {
    if (this.messages.length === 0) {
      this.node.replaceChildren(
        new Label({
          text: 'You have no messages.',
          name: 'empty',
          style: { color: 'onSurface', fontSize: 28 },
        })
      );
      return;
    }
    this.node.replaceChildren(...this.messages.map(drawMessage).reverse());
  }
}
