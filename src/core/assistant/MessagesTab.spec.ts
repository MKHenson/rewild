import { UINode } from 'rewild-gpu-ui';
import { GameMessage, WELCOME_MESSAGE } from '../messages/GameMessage';
import { MessagesTab } from './MessagesTab';

const texts = (node: UINode): string[] => [
  ...(node.text ? [node.text] : []),
  ...node.children.flatMap(texts),
];

describe('MessagesTab', () => {
  it('says when there are no messages', () => {
    expect(texts(new MessagesTab([]).node)).toEqual(['You have no messages.']);
  });

  it('lists the messages newest first on refresh', () => {
    const messages: GameMessage[] = [];
    const tab = new MessagesTab(messages);
    messages.push(
      { title: 'First', paragraphs: ['One'] },
      { title: 'Second', paragraphs: ['Two'] }
    );
    tab.refresh();
    expect(texts(tab.node)).toEqual(['Second', 'Two', 'First', 'One']);
  });

  it("shows a message's picture above its title", () => {
    const [message] = new MessagesTab([WELCOME_MESSAGE]).node.children;
    expect(message.children[0].src).toContain(WELCOME_MESSAGE.image);
    expect(message.children[1].text).toBe(WELCOME_MESSAGE.title);
  });

  it('shows each control with its key', () => {
    const shown = texts(new MessagesTab([WELCOME_MESSAGE]).node);
    for (const [key, action] of WELCOME_MESSAGE.controls!)
      expect(shown[shown.indexOf(key) + 1]).toBe(action);
  });
});
