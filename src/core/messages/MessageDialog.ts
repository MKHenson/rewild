import { Button, Modal, UINode, UIRenderer } from 'rewild-gpu-ui';
import { drawMessage, GameMessage } from './GameMessage';

export interface MessageDialogActions {
  /** The Continue button closed the dialog. */
  onContinue: () => void;
  /** Escape or the gamepad's B closed the dialog. */
  onClose: () => void;
}

/**
 * One message on a glass modal over the game, with a Continue button. The
 * message scrolls when the window is too short for it.
 */
export class MessageDialog {
  private readonly modal: Modal;
  private readonly content: UINode;
  private readonly button: Button;

  constructor(private readonly ui: UIRenderer, actions: MessageDialogActions) {
    this.modal = new Modal(ui, {
      name: 'message',
      closeOnBackdrop: false,
      onClose: actions.onClose,
      style: {
        width: 600,
        maxWidth: '95%',
        maxHeight: '95%',
        padding: 24,
        gap: 20,
      },
    });
    this.content = new UINode({
      name: 'content',
      style: { flexDirection: 'column', overflow: 'scroll' },
    });
    this.button = new Button({
      label: 'Continue',
      onClick: actions.onContinue,
      style: { alignSelf: 'flex-end', minWidth: 120, flexShrink: 0 },
    });
    this.modal.append(this.content, this.button);
  }

  show(message: GameMessage): void {
    this.content.replaceChildren(drawMessage(message));
    this.content.scrollTo(0, 0);
    this.modal.open();
    this.button.node.focus();
  }

  hide(): void {
    this.modal.close();
  }

  dispose(): void {
    this.ui.removeSurface(this.modal.surface);
  }
}
