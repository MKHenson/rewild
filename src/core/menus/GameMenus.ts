import { UIRenderer } from 'rewild-gpu-ui';
import { QualitySettings } from 'rewild-renderer/lib/utils/QualitySettings';
import { audio } from '../audio/audio';
import { GameMessage } from '../messages/GameMessage';
import { MessageDialog } from '../messages/MessageDialog';
import { GameOverScreen } from './GameOverScreen';
import { InGameMenu } from './InGameMenu';
import { LoadingScreen } from './LoadingScreen';
import { SettingsMenu, SettingsMenuOptions } from './SettingsMenu';

/** What shows over the game. */
export type GameMenuState =
  | 'playing'
  | 'menu'
  | 'settings'
  | 'message'
  | 'gameOver'
  | 'loading'
  | 'loadError';

/** The theme choice. The app stores it and applies it. */
export type GameMenusTheme = Pick<SettingsMenuOptions, 'getTheme' | 'setTheme'>;

export interface GameMenusOptions extends GameMenusTheme {
  quality: QualitySettings;
  /** Resume, or Continue on a message: give the pointer back to the game. */
  onResume: () => void;
  /** Restart from the menu or on game over. */
  onRestart: () => void;
  /** Quit from the menu, Main Menu on game over, or leave a level that could not load. */
  onQuit: () => void;
  /** Called with the new state each time it changes. */
  onStateChange?: (state: GameMenuState) => void;
}

/** The game leaves these states only through `showLoading`, `showLoadError` or `play`. */
const HELD: readonly GameMenuState[] = ['gameOver', 'loading', 'loadError'];

/**
 * The menus over the game: the in-game menu, settings, messages, game over and
 * the loading screen. It decides which one shows, and dims the world sound while
 * a menu is open. The game opens the menu with `openMenu`, shows a message with
 * `showMessage` or, after those before it, `queueMessage`, shows game over with `showGameOver`, covers a level load with
 * `showLoading` and returns to play with `play`.
 */
export class GameMenus {
  private _state: GameMenuState = 'playing';
  private readonly queue: { message: GameMessage; onClosed?: () => void }[] =
    [];
  private onMessageClosed?: () => void;
  private readonly menu: InGameMenu;
  private readonly settings: SettingsMenu;
  private readonly message: MessageDialog;
  private readonly gameOver: GameOverScreen;
  private readonly loading: LoadingScreen;
  private readonly onStateChange?: (state: GameMenuState) => void;

  constructor(ui: UIRenderer, options: GameMenusOptions) {
    this.onStateChange = options.onStateChange;
    this.menu = new InGameMenu(ui, {
      onResume: () => {
        this.setState('playing');
        options.onResume();
      },
      onRestart: options.onRestart,
      onSettings: () => this.setState('settings'),
      onQuit: options.onQuit,
      onClose: () => this.setState('playing'),
    });
    this.settings = new SettingsMenu(ui, {
      quality: options.quality,
      getTheme: options.getTheme,
      setTheme: options.setTheme,
      onClose: () => this.setState('menu'),
    });
    this.message = new MessageDialog(ui, {
      onContinue: () => {
        this.closeMessage();
        options.onResume();
      },
      onClose: () => this.closeMessage(),
    });
    this.gameOver = new GameOverScreen(ui, {
      onRestart: options.onRestart,
      onQuit: options.onQuit,
    });
    this.loading = new LoadingScreen(ui, { onQuit: options.onQuit });
  }

  get state(): GameMenuState {
    return this._state;
  }

  /** Opens the in-game menu over play. It does nothing over another menu, game over or a load. */
  openMenu(): void {
    if (this._state === 'playing') this.setState('menu');
  }

  /**
   * Shows the message over play. False when something else shows. `onClosed` is
   * called when the player closes it, but not when game over or a load does.
   */
  showMessage(message: GameMessage, onClosed?: () => void): boolean {
    if (this._state !== 'playing') return false;
    this.message.show(message);
    this.setState('message');
    this.onMessageClosed = onClosed;
    return true;
  }

  /** Keeps the message for `showNextMessage`, after those already waiting. */
  queueMessage(message: GameMessage, onClosed?: () => void): void {
    this.queue.push({ message, onClosed });
  }

  /** Shows the next waiting message. False when none waits, or something else shows. */
  showNextMessage(): boolean {
    if (!this.queue.length || this._state !== 'playing') return false;
    const { message, onClosed } = this.queue.shift()!;
    return this.showMessage(message, onClosed);
  }

  /** Forgets the messages that wait. */
  clearMessages(): void {
    this.queue.length = 0;
  }

  showGameOver(): void {
    this.setState('gameOver');
  }

  /** Covers the game while a level loads, over any menu or game over. */
  showLoading(): void {
    this.apply('loading');
  }

  /** Says why the level could not load, and offers the main menu. */
  showLoadError(message: string): void {
    this.loading.showError(message);
    this.apply('loadError');
  }

  /** Back to play from any state, such as once a level has loaded. */
  play(): void {
    this.apply('playing');
  }

  dispose(): void {
    if (this._state === 'menu' || this._state === 'settings')
      audio.duckWorld(false);
    this.menu.dispose();
    this.settings.dispose();
    this.message.dispose();
    this.gameOver.dispose();
    this.loading.dispose();
  }

  private closeMessage(): void {
    const onClosed = this.onMessageClosed;
    this.setState('playing');
    onClosed?.();
  }

  private setState(state: GameMenuState): void {
    if (HELD.includes(this._state)) return;
    this.apply(state);
  }

  private apply(state: GameMenuState): void {
    if (state === this._state) return;
    const wasOpen = this._state === 'menu' || this._state === 'settings';
    const open = state === 'menu' || state === 'settings';
    const from = this._state;
    this._state = state;
    if (open !== wasOpen) audio.duckWorld(open);
    this.menu.isOpen = state === 'menu';
    this.settings.isOpen = state === 'settings';
    if (from === 'message') {
      this.message.hide();
      this.onMessageClosed = undefined;
    }
    if (state === 'gameOver') this.gameOver.show();
    else if (from === 'gameOver') this.gameOver.hide();
    if (state === 'loading') this.loading.show();
    else if (state === 'playing') this.loading.hide();
    this.onStateChange?.(state);
  }
}
