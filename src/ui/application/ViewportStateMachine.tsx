import { Component, Loading, Pane3D, register } from 'rewild-ui';
import { Renderer, loadActivity } from 'rewild-renderer';
import { Player } from 'src/core/routing/player/Player';
import { GameManager } from 'src/core/GameManager';
import { GameLoadError } from './GameLoadError';
import { LocationPanel } from './common/LocationPanel';
import { loadingLabel } from '../utils/loadingLabel';
import { getUiTheme, setUiTheme } from '../utils/uiTheme';

interface Props {
  projectId: string;
  /** The level to start in; the project's start level when unset. */
  levelId?: string;
  onQuit: () => void;
}

@register('x-viewport-statemachine')
export class ViewportStateMachine extends Component<Props> {
  gameManager: GameManager;
  player: Player;
  private starting: Promise<unknown> | null = null;
  private disposed = false;

  init() {
    this.player = new Player('Player');
    this.gameManager = new GameManager(this.player, {
      getTheme: getUiTheme,
      setTheme: setUiTheme,
    });
    this.gameManager.onQuit = () => this.props.onQuit();

    // Covers physics init, renderer setup and the initial level load.
    const [loading, setLoading] = this.useState(true);

    let location: LocationPanel | null = null;
    // Where the player is, shown while god mode is on and not following.
    const syncLocation = () => {
      const on = this.player.godMode && !this.player.following;
      if (on === !!location?.parentElement) return;
      if (!on) {
        location!.remove();
        return;
      }
      location ??= (
        <LocationPanel
          renderer={this.gameManager.renderer}
          position={(out) => {
            const asset = this.player.asset;
            if (asset) out.copy(asset.transform.position);
            else
              this.gameManager.renderer.camera.camera.transform.getWorldPosition(
                out
              );
          }}
        />
      ) as LocationPanel;
      location.classList.add('location');
      toReturn.appendChild(location);
    };

    const onFrame = () => {
      this.gameManager.onUpdate();
      syncLocation();

      if (!this.gameManager.renderer.disposed)
        window.requestAnimationFrame(onFrame);
    };

    const onLoadActivity = (url: string) => {
      loadingOverlay.props = { overlay: true, label: loadingLabel(url) };
    };

    const onCanvasReady = async (pane3D: Pane3D) => {
      loadActivity.add(onLoadActivity);
      const starting = this.gameManager.init(
        pane3D,
        this.props.projectId,
        this.props.levelId
      );
      this.starting = starting;
      const initialized = await starting;
      this.starting = null;
      loadActivity.remove(onLoadActivity);
      if (this.disposed) return;
      // init() swallows its own errors, so drop the overlay either way rather
      // than leaving the player staring at a shell that will never clear.
      setLoading(false);
      if (initialized) window.requestAnimationFrame(onFrame);
      else if (this.gameManager.loadError)
        toReturn.appendChild(
          <GameLoadError
            error={this.gameManager.loadError}
            onQuit={this.props.onQuit}
          />
        );
    };

    // Answers getActiveRenderer() the same way the editor viewport does, so UI
    // that touches the renderer — the settings panel — works in a game session
    // as well as in the editor.
    const onRequestRendererEvent = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        renderer: Renderer | null;
      };
      detail.renderer = this.gameManager.renderer;
    };

    this.onMount = () => {
      document.addEventListener('request-renderer', onRequestRendererEvent);
    };

    this.onCleanup = () => {
      document.removeEventListener('request-renderer', onRequestRendererEvent);
      loadActivity.remove(onLoadActivity);
    };

    const canvas = (<Pane3D onCanvasReady={onCanvasReady} />) as Pane3D;
    const loadingOverlay = (<Loading overlay label="Loading" />) as Loading;
    const toReturn = (<div class="container">{canvas}</div>) as HTMLDivElement;

    return () => {
      if (loading()) {
        if (!loadingOverlay.parentElement) toReturn.appendChild(loadingOverlay);
      } else {
        loadingOverlay.remove();
      }
      return toReturn;
    };
  }

  getStyle() {
    return StyledInGame;
  }

  /** Ends the game. One that is still starting ends once it has started. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.starting) this.starting.then(() => this.gameManager.dispose());
    else this.gameManager.dispose();
  }
}

const StyledInGame = cssStylesheet(css`
  :host {
    width: 100vw;
    height: 100vh;
    display: block;
  }

  .container {
    width: 100%;
    height: 100%;
    position: relative;
  }

  .location {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 5;
  }
`);
