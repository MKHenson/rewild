import {
  glassSurface,
  Component,
  register,
  theme,
  Typography,
  StyledIcon,
  Slider,
  Button,
} from 'rewild-ui';
// Deep import: the pin constants only, not the renderer's root index (which
// drags in WGSL assets that plain ts tooling/jest cannot load).
import {
  PIN_FLOW_MAX,
  PIN_FLOW_MIN,
  pinLargestArea,
} from 'rewild-renderer/lib/renderers/terrain/WaterPins';
import { waterPinStore } from 'src/ui/stores/WaterPinStore';

interface Props {}

// The flow slider runs over the log of the flow, so small springs and large
// rivers both get room.
const FLOW_SPAN = Math.log(PIN_FLOW_MAX / PIN_FLOW_MIN);
const toSlider = (flow: number) => Math.log(flow / PIN_FLOW_MIN) / FLOW_SPAN;
const fromSlider = (t: number) => PIN_FLOW_MIN * Math.exp(t * FLOW_SPAN);

function formatFlow(flow: number): string {
  if (flow >= 1) return `${flow.toFixed(1)} m³/s`;
  if (flow >= 0.01) return `${(flow * 1000).toFixed(0)} L/s`;
  return `${(flow * 1000).toFixed(1)} L/s`;
}

function formatArea(squareMetres: number): string {
  if (squareMetres >= 1e6) return `${(squareMetres / 1e6).toFixed(1)} km²`;
  if (squareMetres >= 1e4) return `${(squareMetres / 1e4).toFixed(1)} ha`;
  return `${Math.round(squareMetres)} m²`;
}

const FLOW_HELP =
  'Flow is the water feeding the pin. A lake fills until it spills, or until evaporation from its surface takes all the flow, so the flow only limits a lake in a basin with no low way out.';

const HINT =
  'Add pin, then click the ground to place it · Click a pin or its water to select it, drag a pin to move it · The water pours in from the pin until it finds a way out';

// Floating pin controls shown over the viewport while the pin tool is active:
// adding a pin, the selected pin's flow, delete, and what its pour found.
@register('x-water-pin-toolbar')
export class WaterPinToolbar extends Component<Props> {
  init() {
    this.on(waterPinStore.dispatcher, (event) => {
      if (event.kind === 'changed') this.render();
    });

    // The DOM is built once and mutated below. Returning a fresh tree would
    // replace the slider on every store change, which cancels an in-progress
    // drag along with its pointer capture.
    const flowSlider = (
      <Slider
        min={0}
        max={1}
        step={0.001}
        value={toSlider(waterPinStore.flow)}
        onChange={(value: number) => waterPinStore.setFlow(fromSlider(value))}
      />
    ) as unknown as Slider;
    const flowValue = (<span class="value" />) as HTMLSpanElement;
    const addLabel = (<span />) as HTMLSpanElement;
    const addButton = (
      <Button
        variant="ghost"
        onClick={() => waterPinStore.setPlacing(!waterPinStore.placing)}
      >
        <StyledIcon icon="circle-plus" size="s" />
        {addLabel}
      </Button>
    ) as unknown as Button & HTMLElement;
    const deleteButton = (
      <Button variant="ghost" onClick={() => waterPinStore.deleteSelected()}>
        <StyledIcon icon="trash-2" size="s" />
        <span>Delete pin</span>
      </Button>
    ) as unknown as Button & HTMLElement;

    // The classes go on the hosts: Typography puts its own on an element
    // inside its shadow root, where the panel cannot reach it.
    const title = (<Typography variant="label" />) as unknown as HTMLElement;
    title.classList.add('title');
    const info = (<Typography variant="label" />) as unknown as HTMLElement;
    info.classList.add('info');
    const largest = (<Typography variant="light" />) as unknown as HTMLElement;
    largest.classList.add('largest');
    const help = (<Typography variant="light" />) as unknown as HTMLElement;
    help.classList.add('help');
    help.textContent = FLOW_HELP;
    const hint = (<Typography variant="light" />) as unknown as HTMLElement;
    hint.classList.add('hint');

    const elm = (
      <div class="panel">
        {title}
        {addButton}
        <div class="slider-row">
          <Typography variant="label">Flow</Typography>
          {flowSlider}
          {flowValue}
        </div>
        {largest}
        {help}
        {info}
        {deleteButton}
        {hint}
      </div>
    );

    return () => {
      const selected = waterPinStore.selected;
      title.textContent = waterPinStore.placing
        ? 'New pin: click the ground to place it'
        : selected === null
        ? 'No pin selected'
        : `Water pin ${selected}`;
      addLabel.textContent = waterPinStore.placing ? 'Cancel' : 'Add pin';
      flowSlider.value = toSlider(waterPinStore.flow);
      flowValue.textContent = formatFlow(waterPinStore.flow);
      largest.textContent = `Largest lake this flow keeps filled: ${formatArea(
        pinLargestArea(waterPinStore.flow, waterPinStore.evaporation)
      )}`;
      deleteButton.classList.toggle('hidden', selected === null);
      info.textContent = waterPinStore.info;
      info.classList.toggle('empty', !waterPinStore.info);
      hint.textContent = `${HINT} · Alt-drag or right-drag moves the camera · Esc cancels placing, then exits`;
      return elm;
    };
  }

  getStyle() {
    return StyledWaterPinToolbar;
  }
}

const StyledWaterPinToolbar = cssStylesheet(css`
  :host {
    position: absolute;
    top: 10px;
    left: 10px;
    z-index: 5;
    display: block;
  }

  .panel {
    ${glassSurface()}
    color: ${theme.colors.onSurface};
    border: 1px solid ${theme.colors.glassEdge};
    border-radius: 5px;
    padding: 0.6rem;
    width: 320px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }

  .title {
    display: block;
    margin-bottom: 0.5rem;
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.35rem;
  }

  .slider-row x-typography {
    width: 62px;
    flex-shrink: 0;
  }

  .slider-row x-slider {
    flex: 1;
  }

  .slider-row .value {
    width: 62px;
    text-align: right;
    font-size: 0.75rem;
    color: ${theme.colors.onSubtle};
  }

  .info,
  .largest,
  .help {
    display: block;
    margin: 0.35rem 0;
  }

  .info.empty,
  x-button.hidden {
    display: none;
  }

  x-button {
    margin-bottom: 0.35rem;
    text-transform: none;
  }
`);
