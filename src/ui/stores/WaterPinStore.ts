import { Dispatcher } from 'rewild-common';
// Deep import: the pin constants only, not the renderer's root index (which
// drags in WGSL assets that plain ts tooling/jest cannot load).
import {
  DEFAULT_PIN_FLOW,
  PIN_FLOW_MAX,
  PIN_FLOW_MIN,
} from 'rewild-renderer/lib/renderers/terrain/WaterPins';

// 'changed' redraws the panel; 'flow' and 'delete' ask the pin controller to
// act on the selected pin.
export type WaterPinStoreEvents =
  | { kind: 'changed' }
  | { kind: 'flow' }
  | { kind: 'delete' };

// Editor water pin tool: whether it is on, whether a click places a pin, the selected pin, its flow, and
// what its pour found. Shared between the ribbon toggle, the pin panel and
// the pin controller.
export class WaterPinStore {
  enabled = false;
  /** The next click on the ground places a pin. */
  placing = false;
  /** The selected pin's id, or null. */
  selected: number | null = null;
  /** Cubic metres a second: the selected pin's, or the next placed pin's. */
  flow = DEFAULT_PIN_FLOW;
  /** What the selected pin's pour found. */
  info = '';
  /** Metres a year a lake's surface loses in the level's climate. */
  evaporation = 1;

  readonly dispatcher = new Dispatcher<WaterPinStoreEvents>();

  setEnabled(value: boolean) {
    if (this.enabled === value) return;
    this.enabled = value;
    if (!value) {
      this.placing = false;
      this.select(null);
    }
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Selects pin `id` with its flow, or nothing. */
  select(id: number | null, flow = this.flow) {
    if (this.selected === id && this.flow === flow) return;
    this.selected = id;
    this.flow = flow;
    if (id === null) this.info = '';
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Arms or disarms placing a pin. Arming clears the selection, so the flow
   *  is the new pin's. */
  setPlacing(value: boolean) {
    if (this.placing === value) return;
    this.placing = value;
    if (value) this.select(null);
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Sets the flow, which the controller gives the selected pin. */
  setFlow(value: number) {
    const clamped = Math.min(PIN_FLOW_MAX, Math.max(PIN_FLOW_MIN, value));
    if (this.flow === clamped) return;
    this.flow = clamped;
    this.dispatcher.dispatch({ kind: 'flow' });
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  /** Asks the controller to delete the selected pin. */
  deleteSelected() {
    if (this.selected !== null) this.dispatcher.dispatch({ kind: 'delete' });
  }

  setEvaporation(value: number) {
    if (this.evaporation === value) return;
    this.evaporation = value;
    this.dispatcher.dispatch({ kind: 'changed' });
  }

  setInfo(value: string) {
    if (this.info === value) return;
    this.info = value;
    this.dispatcher.dispatch({ kind: 'changed' });
  }
}

export const waterPinStore = new WaterPinStore();
