import { Component, register, theme, glassSurface } from 'rewild-ui';
import type { Renderer } from 'rewild-renderer';
import { Vector3 } from 'rewild-common';
// Deep imports: the terrain tables only, not the renderer's root index (which
// drags in WGSL assets that plain ts tooling/jest cannot load).
import { BiomeProbe } from 'rewild-renderer/lib/renderers/terrain/BiomeProbe';
import {
  SeededPin,
  OCEAN_BODY_ID,
  findSeededPins,
  lakeSpaceToWorld,
  worldToLakeSpace,
} from 'rewild-renderer/lib/renderers/terrain/Lakes';
import { createWaterQuerySample } from 'rewild-renderer/lib/renderers/water/WaterQuery';
import { fromFloat16 } from 'rewild-renderer/lib/utils/float16';
import { formatFlow } from 'src/ui/utils/formatFlow';

interface Props {
  renderer: Renderer;
  /** Writes the point to report on into `out`. Left out, the camera. */
  position?: (out: Vector3) => void;
}

const REFRESH_MS = 200;
// Lakes are searched this far around the point, and searched again once the
// point has moved a share of it.
const LAKE_SEARCH_METRES = 4000;
const LAKE_REFRESH_METRES = 500;
/** Sea biome weights below this are left out. */
const SEA_SHOWN = 0.01;

function labelForBiome(name: string): string {
  return name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// "FrontApproaching" → "Front approaching".
function labelForState(state: string): string {
  const words = state.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
}

const FORECAST_SHOWN = 3;

// The weather state and the ones coming, while the atmosphere runs.
function describeWeather(renderer: Renderer): { now: string; next: string } {
  const atmosphere = renderer.sky.atmosphere;
  if (!atmosphere.running)
    return { now: 'Static (Dynamic Day & Weather off)', next: '—' };
  const sample = atmosphere.sample;
  const left = atmosphere.stateDuration - atmosphere.stateElapsed;
  const now = `${labelForState(sample.state)} · ${Math.round(
    sample.stateProgress * 100
  )}% · ${formatDuration(left)} left${
    atmosphere.isEnabled ? '' : ' · scripted'
  } · seed ${atmosphere.seed}`;
  const next = atmosphere
    .forecast(FORECAST_SHOWN)
    .map(
      (entry) =>
        `${labelForState(entry.state)} in ${formatDuration(entry.startsIn)}`
    )
    .join(' · ');
  return { now, next };
}

function formatDistance(metres: number): string {
  return metres < 1000
    ? `${Math.round(metres)} m`
    : `${(metres / 1000).toFixed(1)} km`;
}

// Generated lakes set the top bit of their body ID, placed pins the next.
// Mirrors lake_body_id in lakes.rs and pin_body_id in pour.rs.
const GENERATED_LAKE_BIT = 0x80000000;
const PIN_LAKE_BIT = 0x40000000;
const PIN_ID_MASK = 0x3fffffff;

// The water body showing under world (x, z) in its loaded chunk, or null.
function waterUnder(
  renderer: Renderer,
  x: number,
  z: number,
  ground: number | null
): string | null {
  const terrain = renderer.terrainRenderer;
  const span = terrain.chunkSize;
  const cx = Math.round(x / span);
  const cy = Math.round(z / span);
  const water = terrain.terrainChunks.get(`${cx},${cy}`)?.water;
  if (!water) return null;
  const unit = terrain.metersPerSample * water.step;
  const last = water.size - 1;
  const mx = Math.min(
    last,
    Math.max(0, Math.round((x - cx * span + span / 2) / unit))
  );
  const my = Math.min(
    last,
    Math.max(0, Math.round((cy * span + span / 2 - z) / unit))
  );
  const t = my * water.size + mx;
  if (water.coverage[t] === 0) return null;
  const id = water.bodyIds[t];
  const body = water.bodies.find((b) => b.id === id);
  if (!body || (ground !== null && ground >= body.level)) return null;
  const kind =
    id === OCEAN_BODY_ID
      ? 'Sea'
      : (id & GENERATED_LAKE_BIT) !== 0
      ? 'Generated lake'
      : (id & PIN_LAKE_BIT) !== 0
      ? `Pin lake ${id & PIN_ID_MASK}`
      : `Lake ${id}`;
  const depth =
    ground === null ? '' : ` · ${(body.level - ground).toFixed(1)} m deep`;
  return `${kind} under you · level ${body.level.toFixed(1)} m${depth}`;
}

const PIN_LAKE_SEARCH_METRES = 1000;

interface PinLake {
  id: number;
  level: number;
  distance: number;
}

// The nearest texel of a pin's lake within PIN_LAKE_SEARCH_METRES of world
// (x, z), over the loaded chunks' water maps, where its water shows.
function nearestPinLake(
  renderer: Renderer,
  x: number,
  z: number
): PinLake | null {
  const terrain = renderer.terrainRenderer;
  const span = terrain.chunkSize;
  const reach = PIN_LAKE_SEARCH_METRES;
  let best: PinLake | null = null;
  for (
    let cy = Math.round((z - reach) / span);
    cy <= Math.round((z + reach) / span);
    cy++
  )
    for (
      let cx = Math.round((x - reach) / span);
      cx <= Math.round((x + reach) / span);
      cx++
    ) {
      const water = terrain.terrainChunks.get(`${cx},${cy}`)?.water;
      if (!water?.shows) continue;
      const unit = terrain.metersPerSample * water.step;
      for (let my = 0; my < water.size; my++)
        for (let mx = 0; mx < water.size; mx++) {
          const t = my * water.size + mx;
          const id = water.bodyIds[t];
          if (
            water.coverage[t] === 0 ||
            (id & PIN_LAKE_BIT) === 0 ||
            fromFloat16(water.heights[t]) >= fromFloat16(water.level[t])
          )
            continue;
          const d = Math.hypot(
            cx * span - span / 2 + mx * unit - x,
            cy * span + span / 2 - my * unit - z
          );
          if (d > reach || (best && d >= best.distance)) continue;
          best = {
            id: id & PIN_ID_MASK,
            level: water.baseLevel + fromFloat16(water.level[t]),
            distance: d,
          };
        }
    }
  return best;
}

function describePinLake(lake: PinLake): string {
  return `Pin lake ${lake.id} ${formatDistance(
    lake.distance
  )} away · level ${lake.level.toFixed(1)} m`;
}

/**
 * Where a point is: its world position, the climate biomes and the sea biomes
 * under it, the ground height, the water under it or else the nearest lake,
 * a pin's or generated, and the weather state and the ones coming. Refreshes
 * while mounted.
 */
@register('x-location-panel')
export class LocationPanel extends Component<Props> {
  init() {
    const position = new Vector3();
    const lakeWorld = new Float64Array(2);
    const probe = new BiomeProbe();
    const water = createWaterQuerySample();

    let lakeKey = '';
    let lakes: SeededPin[] = [];
    let lakeQueryX = NaN;
    let lakeQueryZ = NaN;
    let timer: number | null = null;

    const xValue = (<span class="value" />) as HTMLSpanElement;
    const yValue = (<span class="value" />) as HTMLSpanElement;
    const zValue = (<span class="value" />) as HTMLSpanElement;
    const groundValue = (<span class="value" />) as HTMLSpanElement;
    const biomeValue = (<span class="value" />) as HTMLSpanElement;
    const seaValue = (<span class="value" />) as HTMLSpanElement;
    const lakeValue = (<span class="value" />) as HTMLSpanElement;
    const weatherValue = (<span class="value" />) as HTMLSpanElement;
    const nextValue = (<span class="value" />) as HTMLSpanElement;

    const describeSea = (x: number, z: number): string => {
      const terrain = this.props.renderer.terrainRenderer;
      if (!terrain.waterQuery.sample(x, z, water) || !water.wet) return 'Dry';
      probe.probeSea(terrain, x, z, water);
      const sea = probe.climate!.sea;
      const weights = probe.seaWeights!;
      const depth = `${water.depth.toFixed(1)} m deep`;
      if (!sea) return `None in this climate · ${depth}`;
      const parts: { name: string; weight: number }[] = [];
      for (let i = 0; i < sea.biomes.length; i++)
        if (weights[i] > SEA_SHOWN)
          parts.push({ name: sea.biomes[i].name, weight: weights[i] });
      if (!parts.length) return `None · ${depth}`;
      parts.sort((a, b) => b.weight - a.weight);
      const names = parts.map((p) =>
        parts.length === 1
          ? labelForBiome(p.name)
          : `${labelForBiome(p.name)} ${Math.round(p.weight * 100)}%`
      );
      return `${names.join(' · ')} · ${depth}`;
    };

    const refresh = () => {
      const renderer = this.props.renderer;
      if (!renderer.isInitialized) return;
      const terrain = renderer.terrainRenderer;
      if (this.props.position) this.props.position(position);
      else renderer.camera.camera.transform.getWorldPosition(position);
      xValue.textContent = position.x.toFixed(1);
      yValue.textContent = position.y.toFixed(1);
      zValue.textContent = position.z.toFixed(1);

      const forecast = describeWeather(renderer);
      weatherValue.textContent = forecast.now;
      nextValue.textContent = forecast.next;

      const ground = terrain.sampleHeight(position.x, position.z);
      groundValue.textContent =
        ground === null ? '—' : `${ground.toFixed(1)} m`;

      const count = probe.probe(terrain, position.x, position.z);
      const climate = probe.climate!;
      const biomes = probe.biomes!;
      const weights = probe.weights!;
      const parts: string[] = [];
      for (let i = 0; i < count; i++)
        parts.push(
          count === 1
            ? labelForBiome(climate.biomes[biomes[i]].name)
            : `${labelForBiome(climate.biomes[biomes[i]].name)} ${Math.round(
                weights[i] * 100
              )}%`
        );
      biomeValue.textContent = parts.join(' · ');
      seaValue.textContent = describeSea(position.x, position.z);

      const key = `${terrain.seed}|${terrain.climatePreset}|${terrain.seaLevel}`;
      if (key !== lakeKey) {
        lakeKey = key;
        lakeQueryX = NaN;
      }

      const under = waterUnder(renderer, position.x, position.z, ground);
      if (under) {
        lakeValue.textContent = under;
        return;
      }
      const pinLake = nearestPinLake(renderer, position.x, position.z);
      if (!climate.lakes) {
        lakeValue.textContent = pinLake
          ? describePinLake(pinLake)
          : 'None in this climate';
        return;
      }
      if (
        Number.isNaN(lakeQueryX) ||
        Math.hypot(position.x - lakeQueryX, position.z - lakeQueryZ) >
          LAKE_REFRESH_METRES
      ) {
        lakeQueryX = position.x;
        lakeQueryZ = position.z;
        const lo = new Float64Array(2);
        const hi = new Float64Array(2);
        worldToLakeSpace(
          position.x - LAKE_SEARCH_METRES,
          position.z + LAKE_SEARCH_METRES,
          lo
        );
        worldToLakeSpace(
          position.x + LAKE_SEARCH_METRES,
          position.z - LAKE_SEARCH_METRES,
          hi
        );
        lakes = findSeededPins(
          terrain.seed,
          climate,
          terrain.seaLevel,
          lo[0],
          lo[1],
          hi[0],
          hi[1]
        );
      }

      let nearest: SeededPin | null = null;
      let nearestDistance = Infinity;
      for (const lake of lakes) {
        lakeSpaceToWorld(lake.u, lake.v, lakeWorld);
        const d = Math.hypot(
          lakeWorld[0] - position.x,
          lakeWorld[1] - position.z
        );
        if (d < nearestDistance) {
          nearestDistance = d;
          nearest = lake;
        }
      }
      if (pinLake && pinLake.distance < nearestDistance) {
        lakeValue.textContent = describePinLake(pinLake);
        return;
      }
      if (!nearest) {
        lakeValue.textContent = `None within ${formatDistance(
          LAKE_SEARCH_METRES
        )}`;
        return;
      }
      lakeSpaceToWorld(nearest.u, nearest.v, lakeWorld);
      lakeValue.textContent =
        `Seeded pin ${formatDistance(nearestDistance)} away · ` +
        `(${Math.round(lakeWorld[0])}, ${Math.round(
          lakeWorld[1]
        )}) · ${formatFlow(nearest.flow)}`;
    };

    this.onMount = () => {
      if (timer !== null) return;
      refresh();
      timer = window.setInterval(refresh, REFRESH_MS);
    };

    this.onCleanup = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };

    const panel = (
      <div class="panel">
        <div class="row">
          <span class="label">X</span>
          {xValue}
        </div>
        <div class="row">
          <span class="label">Y</span>
          {yValue}
        </div>
        <div class="row">
          <span class="label">Z</span>
          {zValue}
        </div>
        <div class="row">
          <span class="label">Ground</span>
          {groundValue}
        </div>
        <div class="row">
          <span class="label">Biome</span>
          {biomeValue}
        </div>
        <div class="row">
          <span class="label">Sea</span>
          {seaValue}
        </div>
        <div class="row">
          <span class="label">Lake</span>
          {lakeValue}
        </div>
        <div class="row">
          <span class="label">Weather</span>
          {weatherValue}
        </div>
        <div class="row">
          <span class="label">Next</span>
          {nextValue}
        </div>
      </div>
    ) as HTMLDivElement;

    return () => panel;
  }

  getStyle() {
    return StyledLocationPanel;
  }
}

const StyledLocationPanel = cssStylesheet(css`
  :host {
    display: block;
  }

  .panel {
    ${glassSurface()}
    border: 1px solid ${theme.colors.glassEdge};
    border-radius: 5px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    color: ${theme.colors.onSurface};
    padding: 0.5rem 0.6rem;
    min-width: 200px;
    max-width: 360px;
    font-size: 0.8rem;
  }

  .row {
    display: flex;
    gap: 0.5rem;
    line-height: 1.5;
  }

  .label {
    flex: 0 0 4rem;
    opacity: 0.7;
  }

  .value {
    font-variant-numeric: tabular-nums;
  }
`);
