import { Color, Vector3 } from 'rewild-common';
import { Renderer, Transform, resolveClimatePreset } from 'rewild-renderer';
import {
  WaterPin,
  nextPinId,
} from 'rewild-renderer/lib/renderers/terrain/WaterPins';
import {
  PouredLake,
  pourCovers,
  pouredWaters,
} from 'rewild-renderer/lib/renderers/terrain/WaterPours';
import { Raycaster, Intersection } from 'rewild-renderer/lib/core/Raycaster';
import { writeWaterPins } from 'src/database/water-pins';
import { projectStore } from 'src/ui/stores/ProjectStore';
import { waterPinStore } from 'src/ui/stores/WaterPinStore';
import { BrushCursor, pickTerrain } from './BrushCursor';

// A pin's marker and pick radius as a share of its distance from the camera,
// so it stays a similar size on screen, with a floor in metres.
const MARKER_SCALE = 0.025;
const MARKER_MIN = 3;
// Pick radius as a multiple of the marker radius.
const PICK_REACH = 2;
// Metres past a stream's bank a click still picks it.
const STREAM_PICK_MARGIN = 2;
// Milliseconds a flow change waits for the next before it is saved.
const FLOW_SAVE_DELAY = 400;

const PIN_COLOR = new Color(0.1, 0.55, 1);
const SELECTED_COLOR = new Color(1, 0.85, 0.2);
const OUTLET_COLOR = new Color(1, 0.35, 0.25);
// Thick and drawn over the water, which would hide a pin in its own lake.
const MARKER_STYLE = { inner: 0.6, opacity: 1, onTop: true };

const metres = (value: number) => `${value.toFixed(2)} m`;

function area(squareMetres: number): string {
  return squareMetres >= 10000
    ? `${(squareMetres / 10000).toFixed(1)} ha`
    : `${Math.round(squareMetres)} m²`;
}

const pinOfKey = (key: string): number | null => {
  const match = /^pin:(\d+)/.exec(key);
  return match ? Number(match[1]) : null;
};

/**
 * Editor water pin tool. With placing armed, a click on the ground places a
 * pin; a click on a pin selects it and a drag moves it; a click on a pin's
 * lake, ponds or stream selects it. The pin pours again as it moves, latest
 * position first, and its level, outlet and what stopped the water show in
 * the panel. Pins are saved when a drag ends, the flow settles or a pin is
 * deleted.
 */
export class WaterPinController {
  private scratchIntersections: Intersection[] = [];
  private scratchTransforms: Transform[] = [];
  private markers: BrushCursor[] = [];
  private selectedMarker: BrushCursor;
  private outletMarker: BrushCursor;
  private dragging: WaterPin | null = null;
  private target: WaterPin | null = null;
  private applying: Promise<void> | null = null;
  private flowSave: number | null = null;
  private scratchPoint = new Vector3();

  constructor(private renderer: Renderer) {
    this.selectedMarker = new BrushCursor(
      renderer,
      SELECTED_COLOR,
      'WaterPinSelected',
      MARKER_STYLE
    );
    this.outletMarker = new BrushCursor(
      renderer,
      OUTLET_COLOR,
      'WaterOutlet',
      MARKER_STYLE
    );
  }

  get isDragging() {
    return this.dragging !== null;
  }

  pickTerrain(raycaster: Raycaster): Intersection | null {
    return pickTerrain(
      this.renderer,
      raycaster,
      this.scratchTransforms,
      this.scratchIntersections
    );
  }

  /** Selects the pin whose marker the ray passes over, or with placing armed
   *  places a new one where it meets the ground, and starts dragging it.
   *  Markers draw over the ground, so a pin behind it is still picked, but
   *  only selected: the drag follows the ground in front. Otherwise selects
   *  the pin whose water the ray meets. Returns whether the pointer is held
   *  by the tool, which only a marker or a new pin does. */
  beginDrag(raycaster: Raycaster): boolean {
    const terrain = this.renderer.terrainRenderer;
    const hit = this.pickTerrain(raycaster);
    let pin = this.pinOnRay(raycaster);
    let drag = true;
    if (pin) {
      const at = this.surfaceAt(pin, this.scratchPoint);
      const reach = this.markerRadius(at) * PICK_REACH;
      drag =
        !hit || hit.distance >= raycaster.ray.origin.distanceTo(at) - reach;
    } else if (waterPinStore.placing) {
      if (!hit) return false;
      pin = {
        id: nextPinId(terrain.waterPins),
        x: hit.point.x,
        z: hit.point.z,
        flow: waterPinStore.flow,
      };
      waterPinStore.setPlacing(false);
      this.pour(pin);
    } else {
      const id = this.pinOfWater(raycaster, hit);
      const owner = terrain.waterPins.find((p) => p.id === id);
      if (owner) {
        waterPinStore.select(owner.id, owner.flow);
        this.report(terrain.pinPour(owner.id));
        this.updateMarkers();
      }
      return false;
    }
    waterPinStore.select(pin.id, pin.flow);
    this.report(terrain.pinPour(pin.id));
    this.dragging = drag ? pin : null;
    this.updateMarkers();
    return true;
  }

  /** Moves the dragged pin to `point`. */
  moveDrag(point: Vector3 | null) {
    const pin = this.dragging;
    if (!pin || !point) return;
    this.dragging = { ...pin, x: point.x, z: point.z };
    this.pour(this.dragging);
    this.updateMarkers();
  }

  /** Ends the drag once its last pour lands, and saves the pins. */
  async endDrag(): Promise<void> {
    const pin = this.dragging;
    this.dragging = null;
    if (!pin) return;
    await this.settle();
    await this.save();
  }

  /** Gives the selected pin the store's flow. */
  applyFlow() {
    const pin = this.selectedPin();
    if (!pin || pin.flow === waterPinStore.flow) return;
    this.pour({ ...pin, flow: waterPinStore.flow });
    if (this.flowSave !== null) window.clearTimeout(this.flowSave);
    this.flowSave = window.setTimeout(() => {
      this.flowSave = null;
      this.settle()
        .then(() => this.save())
        .catch((err) => console.error('Failed to save water pins:', err));
    }, FLOW_SAVE_DELAY);
  }

  /** Deletes the selected pin and the water it poured. */
  async deleteSelected(): Promise<void> {
    const id = waterPinStore.selected;
    if (id === null) return;
    await this.settle();
    this.renderer.terrainRenderer.removeWaterPin(id);
    waterPinStore.select(null);
    this.updateMarkers();
    await this.save();
  }

  /** Draws every pin, the selected one and its outlet. */
  updateMarkers() {
    const terrain = this.renderer.terrainRenderer;
    waterPinStore.setEvaporation(
      resolveClimatePreset(terrain.climatePreset).evaporation
    );
    const pins = terrain.waterPins;
    while (this.markers.length < pins.length)
      this.markers.push(
        new BrushCursor(this.renderer, PIN_COLOR, 'WaterPinMarker', MARKER_STYLE)
      );
    const point = this.scratchPoint;
    let shown = 0;
    let selected: WaterPin | null = null;
    for (const placed of pins) {
      const pin = this.dragging?.id === placed.id ? this.dragging : placed;
      if (pin.id === waterPinStore.selected) {
        selected = pin;
        continue;
      }
      this.markers[shown++].update(
        this.surfaceAt(pin, point),
        this.markerRadius(point)
      );
    }
    for (let m = shown; m < this.markers.length; m++) this.markers[m].hide();

    if (selected) {
      this.selectedMarker.update(
        this.surfaceAt(selected, point),
        this.markerRadius(point)
      );
      const outlet = terrain.pinPour(selected.id)?.outlet;
      if (outlet) {
        const mps = terrain.metersPerSample;
        const x = outlet.i * mps;
        const z = -outlet.j * mps;
        point.set(x, terrain.sampleHeight(x, z) ?? outlet.height, z);
        this.outletMarker.update(point, this.markerRadius(point));
      } else this.outletMarker.hide();
    } else {
      this.selectedMarker.hide();
      this.outletMarker.hide();
    }
  }

  hideMarkers() {
    for (const marker of this.markers) marker.hide();
    this.selectedMarker.hide();
    this.outletMarker.hide();
  }

  dispose() {
    if (this.flowSave !== null) window.clearTimeout(this.flowSave);
    for (const marker of this.markers) marker.dispose();
    this.markers = [];
    this.selectedMarker.dispose();
    this.outletMarker.dispose();
  }

  private selectedPin(): WaterPin | null {
    const id = waterPinStore.selected;
    if (id === null) return null;
    return (
      this.renderer.terrainRenderer.waterPins.find((p) => p.id === id) ?? null
    );
  }

  // The pin whose marker the ray passes closest to, as a share of its pick
  // reach, or null where it passes none.
  private pinOnRay(raycaster: Raycaster): WaterPin | null {
    const at = this.scratchPoint;
    let best: WaterPin | null = null;
    let bestShare = 1;
    for (const pin of this.renderer.terrainRenderer.waterPins) {
      this.surfaceAt(pin, at);
      const share =
        raycaster.ray.distanceToPoint(at) /
        (this.markerRadius(at) * PICK_REACH);
      if (share <= bestShare) {
        best = pin;
        bestShare = share;
      }
    }
    return best;
  }

  // The pin whose water the ray meets first: a lake or pond surface in front
  // of the ground, else a stream beside the ground it meets.
  private pinOfWater(
    raycaster: Raycaster,
    hit: Intersection | null
  ): number | null {
    const terrain = this.renderer.terrainRenderer;
    const { origin, direction } = raycaster.ray;
    const mps = terrain.metersPerSample;
    let nearest = hit ? hit.distance : Infinity;
    let owner: number | null = null;
    for (const water of pouredWaters(terrain.waterPours.lakes)) {
      const id = pinOfKey(water.key);
      if (id === null || water.samples === 0 || direction.y === 0) continue;
      const t = (water.level - origin.y) / direction.y;
      if (!(t > 0) || t >= nearest) continue;
      const x = origin.x + direction.x * t;
      const z = origin.z + direction.z * t;
      if (!pourCovers(water, x / mps, -z / mps)) continue;
      nearest = t;
      owner = id;
    }
    if (owner !== null || !hit) return owner;

    const { x, z } = hit.point;
    let best = Infinity;
    for (const water of pouredWaters(terrain.waterPours.lakes)) {
      const stream = water.stream;
      const id = pinOfKey(water.key);
      if (!stream || id === null) continue;
      const reach = Math.max(stream.width, 2) / 2 + STREAM_PICK_MARGIN;
      const { points } = stream;
      for (let p = 0; p < points.length; p += 3) {
        const dx = points[p] - x;
        const dz = points[p + 1] - z;
        const d = dx * dx + dz * dz;
        if (d < best && d <= reach * reach) {
          best = d;
          owner = id;
        }
      }
    }
    return owner;
  }

  // The pin on the ground, or on its water where the water stands above it.
  private surfaceAt(pin: WaterPin, out: Vector3): Vector3 {
    const terrain = this.renderer.terrainRenderer;
    const ground = terrain.sampleHeight(pin.x, pin.z) ?? 0;
    const lake = terrain.pinPour(pin.id);
    const y = lake && lake.samples > 0 ? Math.max(ground, lake.level) : ground;
    return out.set(pin.x, y, pin.z);
  }

  private markerRadius(at: Vector3): number {
    const camera = this.renderer.camera.camera.transform.position;
    return Math.max(MARKER_MIN, camera.distanceTo(at) * MARKER_SCALE);
  }

  // Pours `pin`, latest first: a drag outruns the pours, so each pass takes
  // the pin as the drag has left it by then.
  private pour(pin: WaterPin) {
    this.target = pin;
    if (this.applying) return;
    const terrain = this.renderer.terrainRenderer;
    this.applying = (async () => {
      while (this.target) {
        const next = this.target;
        this.target = null;
        const lake = await terrain.setWaterPin(next);
        if (waterPinStore.selected === next.id) this.report(lake);
        this.updateMarkers();
      }
    })()
      .catch((err) => console.error('Failed to pour the water pin:', err))
      .finally(() => {
        this.applying = null;
        if (this.target) this.pour(this.target);
      });
  }

  private async settle(): Promise<void> {
    while (this.applying) await this.applying;
  }

  private report(lake: PouredLake | null) {
    if (!lake) {
      waterPinStore.setInfo('Pouring…');
      return;
    }
    const terrain = this.renderer.terrainRenderer;
    const mps = terrain.metersPerSample;
    if (lake.samples === 0) {
      waterPinStore.setInfo(
        'No lake: the water runs downhill from the pin and finds no hollow to fill.'
      );
      return;
    }
    const size = area(lake.samples * mps * mps);
    const outlet = lake.outlet;
    let found: string;
    if (lake.limit === 'cap')
      found = 'It hit the sample cap before finding a way out.';
    else if (lake.limit === 'flow')
      found = 'Limited by its flow: it grew as large as the flow keeps filled, with no outlet.'; else if (outlet) {
      const into = outlet.sea
        ? 'the sea'
        : outlet.water
        ? 'other water'
        : 'the ground below';
      found = `Spills at (${Math.round(outlet.i * mps)}, ${Math.round(
        -outlet.j * mps
      )}) into ${into}.`;
    } else found = '';
    waterPinStore.setInfo(`Level ${metres(lake.level)} · ${size}. ${found}`);
  }

  private async save(): Promise<void> {
    const level = projectStore.levelRef;
    if (!level) {
      console.warn('No levelId on the current project — water pins not saved.');
      return;
    }
    await writeWaterPins(level, this.renderer.terrainRenderer.waterPins);
    projectStore.dirty = true;
    projectStore.dispatcher.dispatch({ kind: 'changed' });
  }
}
