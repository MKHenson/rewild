import { UINode, UIRenderer, UISurface, UISurfaceOptions } from 'rewild-gpu-ui';
import { WELCOME_MESSAGE } from './GameMessage';
import { MessageDialog } from './MessageDialog';

function find(node: UINode, name: string): UINode | null {
  if (node.name === name) return node;
  for (const child of node.children) {
    const found = find(child, name);
    if (found) return found;
  }
  return null;
}

function setup() {
  let surface!: UISurface;
  const ui = {
    createSurface: (options: UISurfaceOptions) =>
      (surface = new UISurface(options)),
  } as unknown as UIRenderer;
  const dialog = new MessageDialog(ui, {
    onContinue: () => {},
    onClose: () => {},
  });
  return { dialog, root: surface.root, surface };
}

describe('MessageDialog', () => {
  it("shows the message's picture across the dialog", () => {
    const { dialog, root, surface } = setup();
    dialog.show(WELCOME_MESSAGE);
    surface.update(1280, 720);
    const image = find(root, 'image')!;
    expect(image.src).toContain(WELCOME_MESSAGE.image);
    expect(image.rect.width).toBe(find(root, 'content')!.rect.width);
    expect(image.rect.height).toBe(200);
  });

  it('has no picture for a message without one', () => {
    const { dialog, root } = setup();
    dialog.show(WELCOME_MESSAGE);
    dialog.show({ title: 'Hello', paragraphs: ['World'] });
    expect(find(root, 'image')).toBeNull();
  });

  it('keeps Continue inside a short window', () => {
    const { dialog, root, surface } = setup();
    dialog.show(WELCOME_MESSAGE);
    surface.update(1280, 260);
    const { y, height } = find(root, 'button')!.rect;
    expect(height).toBe(32);
    expect(y + height).toBeLessThan(260);
    expect(find(root, 'image')!.rect.height).toBe(200);
  });
});
