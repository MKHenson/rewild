import { OrbitController, Renderer, resolveClimatePreset } from 'rewild-renderer';
import {
  LakeCellReport,
  SeededPin,
  inspectLakeCells,
  lakeSpaceToWorld,
  worldToLakeSpace,
} from 'rewild-renderer/lib/renderers/terrain/Lakes';
import { PouredLake } from 'rewild-renderer/lib/renderers/terrain/WaterPours';
import { WaterTexelView } from './WaterTexelView';

function pourSource(lake: PouredLake): string {
  const { origin } = lake;
  if (origin.kind === 'lake') return `lake ${origin.cellX},${origin.cellY}`;
  if (origin.kind === 'pin') return `pin ${origin.pin.id}`;
  return `sea ${origin.cx},${origin.cy}`;
}

// Seeded pin inspection. A pin cell can roll nothing, lose to a neighbour or
// fall in the sea, and all of those look the same from the camera: no water.
// These print which one it was, with each pin's flow, and fly to the pins. The
// pour decides what a pin becomes, and showPours prints what each pour found:
// seeded pins, placed pins and the sea's pours into sculpted chunks.

function activeOrbitController(): OrbitController | null {
  const detail: { renderer: Renderer | null; orbitController: OrbitController | null } = {
    renderer: null,
    orbitController: null,
  };
  document.dispatchEvent(new CustomEvent('request-renderer', { detail }));
  return detail.orbitController;
}

function reportsAround(renderer: Renderer, radiusMetres: number): LakeCellReport[] {
  const terrain = renderer.terrainRenderer;
  const camera = renderer.camera.camera.transform.position;
  const lo = new Float64Array(2);
  const hi = new Float64Array(2);
  worldToLakeSpace(camera.x - radiusMetres, camera.z + radiusMetres, lo);
  worldToLakeSpace(camera.x + radiusMetres, camera.z - radiusMetres, hi);
  return inspectLakeCells(
    terrain.seed,
    resolveClimatePreset(terrain.climatePreset),
    terrain.seaLevel,
    lo[0],
    lo[1],
    hi[0],
    hi[1]
  );
}

function pinsNearest(renderer: Renderer, radiusMetres: number): SeededPin[] {
  const camera = renderer.camera.camera.transform.position;
  const world = new Float64Array(2);
  const distance = (pin: SeededPin) => {
    lakeSpaceToWorld(pin.u, pin.v, world);
    return Math.hypot(world[0] - camera.x, world[1] - camera.z);
  };
  return reportsAround(renderer, radiusMetres)
    .map((report) => report.pin)
    .filter((pin): pin is SeededPin => pin !== null)
    .sort((a, b) => distance(a) - distance(b));
}

// World (x, z) of world sample (i, j).
function sampleToWorld(renderer: Renderer, i: number, j: number): [number, number] {
  const mps = renderer.terrainRenderer.metersPerSample;
  return [i * mps, -j * mps];
}

function pouredNearest(renderer: Renderer): PouredLake[] {
  const camera = renderer.camera.camera.transform.position;
  const distance = (lake: PouredLake) => {
    const [x, z] = sampleToWorld(renderer, lake.pinI, lake.pinJ);
    return Math.hypot(x - camera.x, z - camera.z);
  };
  return [...renderer.terrainRenderer.waterPours.lakes].sort(
    (a, b) => distance(a) - distance(b)
  );
}

function pourRow(renderer: Renderer, lake: PouredLake): Record<string, unknown> {
  const mps = renderer.terrainRenderer.metersPerSample;
  const camera = renderer.camera.camera.transform.position;
  const [x, z] = sampleToWorld(renderer, lake.pinI, lake.pinJ);
  const outlet = lake.outlet;
  const [ox, oz] = outlet ? sampleToWorld(renderer, outlet.i, outlet.j) : [NaN, NaN];
  return {
    from: pourSource(lake),
    x: Math.round(x),
    z: Math.round(z),
    distance: Math.round(Math.hypot(x - camera.x, z - camera.z)),
    level: lake.level.toFixed(2),
    limit: lake.limit,
    area: Math.round(lake.samples * mps * mps),
    outletX: outlet ? Math.round(ox) : '',
    outletZ: outlet ? Math.round(oz) : '',
    outletHeight: outlet ? outlet.height.toFixed(2) : '',
    into: outlet ? (outlet.sea ? 'sea' : outlet.water ? 'lake' : 'ground') : '',
    stream: streamSummary(lake),
  };
}

// The stream's width, length, ponds and what it ran into; empty with none.
function streamSummary(lake: PouredLake): string {
  const stream = lake.stream;
  if (!stream) return '';
  const { points, runs } = stream;
  let length = 0;
  for (let r = 0; r + 1 < runs.length; r++)
    for (let k = runs[r] + 1; k < runs[r + 1]; k++)
      length += Math.hypot(points[k * 3] - points[(k - 1) * 3], points[k * 3 + 1] - points[(k - 1) * 3 + 1]);
  const end = stream.end === 'held' ? 'held, no outlet' : `into ${stream.end}`;
  return `${stream.width.toFixed(1)} m wide, ${Math.round(length)} m, ${lake.ponds.length} ponds, ${end}`;
}

// Metres up and back from a pin goToLake puts the camera.
const GO_TO_HEIGHT = 120;
const GO_TO_BACK = 160;

let texelView: WaterTexelView | null = null;

export function registerLakeDebugCommands(renderer: Renderer) {
  texelView?.hide();
  texelView = new WaterTexelView(renderer);

  (window as any).showWaterTexels = (radius = 12, onTop = true) => {
    texelView!.show(radius, onTop);
    console.log(
      `showWaterTexels(${radius}, ${onTop}) — the water map's texels within ${radius} of the camera target: ` +
        `a cube on the ground at each, a plate at the level of each covered one. Wet texels take their ` +
        `body's colour; orange is covered with the level under the ground; pink is stream only; grey dry. ` +
        `Small cubes are the stream's points at its surface: pink above the ground, yellow buried under it. ` +
        `Click a cube or a plate to see what it is and which pour owns it; hideWaterTexels() stops. ` +
        `onTop false lets the ground hide them.`
    );
  };

  (window as any).hideWaterTexels = () => texelView!.hide();

  (window as any).showPours = () => {
    const lakes = pouredNearest(renderer);
    console.log(
      `showPours() — ${lakes.length} pours, nearest first. ` +
        `'limit' is what stopped the water: an outlet, the lake's flow or the sample cap. ` +
        `'into' is where the outlet leads; 'stream' is the water that runs on from it. ` +
        `repour(i) pours the i-th again.`
    );
    console.table(lakes.map((lake) => pourRow(renderer, lake)));
  };

  (window as any).repour = async (index = 0) => {
    const lake = pouredNearest(renderer)[index];
    if (!lake) {
      console.warn(`repour(${index}) — nothing poured at that index; see showPours().`);
      return;
    }
    const started = performance.now();
    const poured = await renderer.terrainRenderer.repour(lake.origin);
    const ms = performance.now() - started;
    if (!poured) {
      console.log(`repour(${index}) — ${pourSource(lake)} holds no water now.`);
      return;
    }
    console.log(`repour(${index}) — poured in ${ms.toFixed(0)} ms.`);
    console.table([pourRow(renderer, poured)]);
  };


  (window as any).showLakes = (radiusKm = 5) => {
    const terrain = renderer.terrainRenderer;
    const climate = resolveClimatePreset(terrain.climatePreset);
    if (!climate.lakes) {
      console.log(`showLakes() — climate '${terrain.climatePreset}' has no seeded pins.`);
      return;
    }

    const camera = renderer.camera.camera.transform.position;
    const reports = reportsAround(renderer, radiusKm * 1000);
    const world = new Float64Array(2);
    const counts = new Map<string, number>();
    const rows: Record<string, unknown>[] = [];
    for (const report of reports) {
      counts.set(report.outcome, (counts.get(report.outcome) ?? 0) + 1);
      if (report.outcome === 'no roll') continue;
      lakeSpaceToWorld(report.u, report.v, world);
      const pin = report.pin;
      rows.push({
        cell: `${report.cellX},${report.cellY}`,
        outcome: report.outcome,
        x: Math.round(world[0]),
        z: Math.round(world[1]),
        distance: Math.round(Math.hypot(world[0] - camera.x, world[1] - camera.z)),
        flow: pin ? pin.flow.toPrecision(2) : '',
      });
    }

    const lakes = climate.lakes;
    console.log(
      `showLakes(${radiusKm}) — ${reports.length} pin cells within ${radiusKm} km ` +
        `of (${Math.round(camera.x)}, ${Math.round(camera.z)}), ` +
        `${lakes.cellSize * terrain.metersPerSample} m each. ` +
        Array.from(counts, ([outcome, n]) => `${outcome}: ${n}`).join(', ') +
        `.\n'crowded' lost to a neighbour's roll; 'ocean' fell in the sea. 'flow' is in ` +
        `cubic metres a second. goToLake(i) flies to the i-th nearest pin.`
    );
    console.table(rows.sort((a, b) => (a.distance as number) - (b.distance as number)));
  };

  (window as any).goToLake = (index = 0, radiusKm = 10) => {
    const pins = pinsNearest(renderer, radiusKm * 1000);
    const pin = pins[index];
    if (!pin) {
      console.warn(`goToLake(${index}) — only ${pins.length} pins within ${radiusKm} km.`);
      return;
    }
    const orbit = activeOrbitController();
    if (!orbit) {
      console.warn('goToLake() — no editor camera to move.');
      return;
    }

    const world = new Float64Array(2);
    lakeSpaceToWorld(pin.u, pin.v, world);
    const ground = renderer.terrainRenderer.sampleHeight(world[0], world[1]) ?? 0;
    orbit.target.set(world[0], ground, world[1]);
    renderer.camera.camera.transform.position.set(
      world[0],
      ground + GO_TO_HEIGHT,
      world[1] + GO_TO_BACK
    );
    orbit.update();
    console.log(
      `goToLake(${index}) — seeded pin at (${Math.round(world[0])}, ${Math.round(world[1])}), ` +
        `${pin.flow.toPrecision(2)} m³/s.`
    );
  };
}
