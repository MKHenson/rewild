import { Component, register, theme, StyledIcon, Button, glassSurface } from 'rewild-ui';
import type { Renderer } from 'rewild-renderer';
import { LocationPanel } from 'src/ui/application/common/LocationPanel';

import { EditorSound } from 'src/core/audio/EditorSound';

interface Props {
  renderer: Renderer;
}

const STORAGE_KEY = 'rewild.editor.positionReadout';
const WEATHER_KEY = 'rewild.editor.lensEffects';
const SOUND_KEY = 'rewild.editor.sound';

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // Storage is a convenience; the toggle still works for this session.
  }
}

// A toggle in the viewport's top right for the camera's LocationPanel, which
// opens to the left of the toggles. Under it, a toggle for the lens effects
// (Renderer.lensEffects), the blur and drops: off gives a clear view to edit
// in. Under that, a toggle for the editor's sound (EditorSound), off by
// default.
@register('x-position-readout')
export class PositionReadout extends Component<Props> {
  init() {
    const [shown, setShown] = this.useState(readFlag(STORAGE_KEY, false));
    const [weather, setWeather] = this.useState(readFlag(WEATHER_KEY, true));
    const [sound, setSound] = this.useState(readFlag(SOUND_KEY, false));
    let editorSound: EditorSound | null = null;

    const toggle = (
      <Button
        variant="ghost"
        onClick={() => {
          const next = !shown();
          writeFlag(STORAGE_KEY, next);
          setShown(next);
        }}>
        <StyledIcon icon="map-pin" size="s" />
      </Button>
    ) as unknown as Button;

    const weatherToggle = (
      <Button
        variant="ghost"
        onClick={() => {
          const next = !weather();
          writeFlag(WEATHER_KEY, next);
          setWeather(next);
        }}>
        <StyledIcon icon="cloud-rain-wind" size="s" />
      </Button>
    ) as unknown as Button;
    (weatherToggle as unknown as HTMLElement).title =
      'Lens effects: blur and drops';

    const soundToggle = (
      <Button
        variant="ghost"
        onClick={() => {
          const next = !sound();
          writeFlag(SOUND_KEY, next);
          setSound(next);
        }}>
        <StyledIcon icon="volume-2" size="s" />
      </Button>
    ) as unknown as Button;
    (soundToggle as unknown as HTMLElement).title = 'Sound';

    const panel = (
      <LocationPanel renderer={this.props.renderer} />
    ) as LocationPanel;

    const toggles = (
      <div class="toggles">
        <div class="toggle">{toggle}</div>
        <div class="toggle">{weatherToggle}</div>
        <div class="toggle">{soundToggle}</div>
      </div>
    );
    const elm = (<div class="readout">{toggles}</div>) as HTMLDivElement;

    this.onMount = () => {
      this.props.renderer.lensEffects = weather();
      editorSound = new EditorSound(this.props.renderer, sound());
    };
    // The game shares the renderer, so leaving the editor gives the lens
    // effects back.
    this.onCleanup = () => {
      this.props.renderer.lensEffects = true;
      editorSound?.dispose();
      editorSound = null;
    };

    return () => {
      toggle.selected = shown();
      weatherToggle.selected = weather();
      soundToggle.selected = sound();
      if (editorSound) editorSound.enabled = sound();
      this.props.renderer.lensEffects = weather();
      if (shown() && !panel.parentElement) elm.insertBefore(panel, toggles);
      else if (!shown()) panel.remove();
      return elm;
    };
  }

  getStyle() {
    return StyledPositionReadout;
  }
}

const StyledPositionReadout = cssStylesheet(css`
  :host {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 5;
    display: block;
  }

  .readout {
    display: flex;
    align-items: flex-start;
    gap: 0.25rem;
  }

  .toggles {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .toggle {
    ${glassSurface()}
    border: 1px solid ${theme.colors.glassEdge};
    border-radius: 5px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    display: flex;
  }
`);
