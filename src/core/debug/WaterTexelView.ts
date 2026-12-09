import { Color, Vector2, Vector3 } from 'rewild-common';
import {
  Geometry,
  Mesh,
  OrbitController,
  Renderer,
  RenderLayer,
} from 'rewild-renderer';
import { GizmoPass } from 'rewild-renderer/lib/materials/GizmoPass';
import { Raycaster } from 'rewild-renderer/lib/core/Raycaster';
import { WATER_MAP_STEP, WaterMap } from 'rewild-renderer/lib/renderers/terrain/WaterMap';
import {
  StreamSample,
  sampleStreamMap,
} from 'rewild-renderer/lib/renderers/terrain/StreamMap';
import { StreamEnd, pouredWaters } from 'rewild-renderer/lib/renderers/terrain/WaterPours';
import { fromFloat16 } from 'rewild-renderer/lib/utils/float16';
import { InteractionLayer } from 'src/core/InteractionLayer';

// Draws the water map's texels around the camera target as cubes on the
// ground, a plate at each covered texel's level, and a small cube at each
// stream point's surface. A click on any of them shows what it is.

const BODY_COLORS: [string, Color][] = [
  ['blue', new Color(0.2, 0.5, 1)],
  ['green', new Color(0.2, 0.85, 0.3)],
  ['cyan', new Color(0.1, 0.9, 0.9)],
  ['purple', new Color(0.6, 0.35, 1)],
  ['teal', new Color(0.1, 0.55, 0.5)],
  ['lime', new Color(0.7, 1, 0.2)],
];
const DRY_COVERED = new Color(1, 0.55, 0.1);
const STREAM = new Color(1, 0.2, 0.8);
const DRY = new Color(0.45, 0.45, 0.45);
const PICKED = new Color(1, 1, 1);
const STREAM_POINT = new Color(1, 0.4, 0.85);
const STREAM_BURIED = new Color(1, 1, 0.1);

const BUCKET_DRY_COVERED = BODY_COLORS.length;
const BUCKET_STREAM = BUCKET_DRY_COVERED + 1;
const BUCKET_DRY = BUCKET_STREAM + 1;
const BUCKET_PICKED = BUCKET_DRY + 1;
const BUCKET_STREAM_POINT = BUCKET_PICKED + 1;
const BUCKET_STREAM_BURIED = BUCKET_STREAM_POINT + 1;
const BUCKETS = BUCKET_STREAM_BURIED + 1;

const CUBE = 0.8;
const PLATE = 1.6;
const PLATE_THICK = 0.05;
const DOT = 0.25;
const REFRESH_MS = 1000;
// MIN_DRAWN_WIDTH in stream.rs.
const MIN_DRAWN_WIDTH = 2;

/** What one texel holds. */
interface TexelInfo {
  x: number;
  z: number;
  chunk: string;
  texel: string;
  ground: number;
  mapGround: number;
  level: number;
  coverage: number;
  wet: boolean;
  bodyId: number;
  shore: number;
  streamCoverage: number;
  streamSurface: number;
  bucket: number;
}

/** One point of a stream's ribbon. */
interface StreamDot {
  x: number;
  z: number;
  surface: number;
  ground: number;
  key: string;
  width: number;
  depth: number;
  flow: number;
  share: number;
  index: number;
  points: number;
  end: StreamEnd;
}

const STREAM_END_WORDS: Record<StreamEnd, string> = {
  sea: 'It runs into the sea.',
  lake: 'It runs into other water, or back into water it came from.',
  pond: 'It fills a pond its flow cannot fill to the brim, so nothing spills on.',
  steps: 'It stopped at the step limit.',
  ponds: 'It stopped at the pond limit.',
  held: 'Only the inflow: the lake has no way out.',
};

class MeshBuilder {
  vertices: number[] = [];
  normals: number[] = [];
  indices: number[] = [];

  box(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const faces: [number, number, number][] = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (const [nx, ny, nz] of faces) {
      const base = this.vertices.length / 3;
      // Two axes across the face, ordered so the winding faces outward.
      const [ax, ay, az] = nx ? [0, 1, 0] : ny ? [0, 0, 1] : [1, 0, 0];
      const [bx, by, bz] = [
        ny * az - nz * ay,
        nz * ax - nx * az,
        nx * ay - ny * ax,
      ];
      for (const [s, t] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        this.vertices.push(
          x + (nx + ax * s + bx * t) * hx,
          y + (ny + ay * s + by * t) * hy,
          z + (nz + az * s + bz * t) * hz
        );
        this.normals.push(nx, ny, nz);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  geometry(): Geometry {
    const geometry = new Geometry();
    geometry.vertices = new Float32Array(this.vertices);
    geometry.normals = new Float32Array(this.normals);
    geometry.uvs = new Float32Array((this.vertices.length / 3) * 2);
    geometry.indices = new Uint32Array(this.indices);
    return geometry;
  }
}

export class WaterTexelView {
  private meshes: (Mesh | null)[] = new Array(BUCKETS).fill(null);
  private texels: TexelInfo[] = [];
  private dots: StreamDot[] = [];
  private pickedDot: StreamDot | null = null;
  private frame = 0;
  private radius = 12;
  private onTop = true;
  private centreI = NaN;
  private centreJ = NaN;
  private version = -1;
  private builtAt = 0;
  private picked: TexelInfo | null = null;
  private orbit: OrbitController | null = null;
  private stream: StreamSample = { coverage: 0, surface: 0, flowX: 0, flowZ: 0 };
  private raycaster = new Raycaster();
  private pointer = new Vector2();
  private panel: HTMLDivElement | null = null;
  private bodyColors = new Map<number, number>();
  private tickDelegate = () => this.tick();
  private clickDelegate = (event: PointerEvent) => this.onPointerDown(event);
  private keyDelegate = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.closePanel();
  };

  constructor(private renderer: Renderer) {}

  get shown(): boolean {
    return this.frame !== 0;
  }

  show(radius: number, onTop: boolean) {
    this.radius = radius;
    this.onTop = onTop;
    this.centreI = NaN;
    const detail: { orbitController: OrbitController | null } = { orbitController: null };
    document.dispatchEvent(new CustomEvent('request-renderer', { detail }));
    this.orbit = detail.orbitController;
    if (!this.frame) {
      window.addEventListener('pointerdown', this.clickDelegate, true);
      window.addEventListener('keydown', this.keyDelegate);
      this.frame = requestAnimationFrame(this.tickDelegate);
    }
  }

  hide() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    window.removeEventListener('pointerdown', this.clickDelegate, true);
    window.removeEventListener('keydown', this.keyDelegate);
    this.closePanel();
    for (let b = 0; b < BUCKETS; b++) this.setMesh(b, null);
    this.texels = [];
    this.dots = [];
    this.picked = null;
    this.pickedDot = null;
  }

  private tick() {
    this.frame = requestAnimationFrame(this.tickDelegate);
    const terrain = this.renderer.terrainRenderer;
    const centre = this.orbit?.target ?? this.renderer.camera.camera.transform.position;
    const step = terrain.metersPerSample * WATER_MAP_STEP;
    const i = Math.round(centre.x / step);
    const j = Math.round(centre.z / step);
    const now = performance.now();
    if (
      i === this.centreI &&
      j === this.centreJ &&
      terrain.waterPours.version === this.version &&
      now - this.builtAt < REFRESH_MS
    )
      return;
    this.centreI = i;
    this.centreJ = j;
    this.version = terrain.waterPours.version;
    this.builtAt = now;
    this.rebuild(i, j, step);
  }

  private rebuild(ci: number, cj: number, step: number) {
    const builders: MeshBuilder[] = [];
    for (let b = 0; b < BUCKETS; b++) builders.push(new MeshBuilder());
    this.texels = [];
    this.bodyColors.clear();
    for (let dj = -this.radius; dj <= this.radius; dj++)
      for (let di = -this.radius; di <= this.radius; di++) {
        const texel = this.read((ci + di) * step, (cj + dj) * step);
        if (!texel) continue;
        this.texels.push(texel);
        const picked =
          this.picked && this.picked.x === texel.x && this.picked.z === texel.z;
        const bucket = picked ? BUCKET_PICKED : texel.bucket;
        builders[bucket].box(texel.x, texel.ground + CUBE, texel.z, CUBE, CUBE, CUBE);
        if (texel.coverage > 0)
          builders[bucket].box(texel.x, texel.level, texel.z, PLATE, PLATE_THICK, PLATE);
      }
    this.readDots(ci, cj, step);
    for (const dot of this.dots) {
      const picked = this.pickedDot && this.pickedDot.key === dot.key && this.pickedDot.index === dot.index;
      const bucket = picked ? BUCKET_PICKED : dot.surface > dot.ground ? BUCKET_STREAM_POINT : BUCKET_STREAM_BURIED;
      builders[bucket].box(dot.x, dot.surface, dot.z, DOT, DOT, DOT);
    }
    for (let b = 0; b < BUCKETS; b++)
      this.setMesh(b, builders[b].vertices.length ? builders[b].geometry() : null);
  }

  // The stream points within the view.
  private readDots(ci: number, cj: number, step: number) {
    const terrain = this.renderer.terrainRenderer;
    const reach = (this.radius + 0.5) * step;
    const cx = ci * step;
    const cz = cj * step;
    this.dots = [];
    for (const water of pouredWaters(terrain.waterPours.lakes)) {
      const stream = water.stream;
      if (!stream) continue;
      const points = stream.points;
      for (let k = 0; k * 3 < points.length; k++) {
        const x = points[k * 3];
        const z = points[k * 3 + 1];
        if (Math.abs(x - cx) > reach || Math.abs(z - cz) > reach) continue;
        const ground = terrain.sampleHeight(x, z);
        if (ground === null) continue;
        this.dots.push({
          x,
          z,
          surface: points[k * 3 + 2],
          ground,
          key: water.key,
          width: Math.max(stream.width, MIN_DRAWN_WIDTH) * Math.sqrt(stream.shares[k]),
          depth: stream.depth * Math.pow(stream.shares[k], 0.4),
          flow: stream.flow * stream.shares[k],
          share: stream.shares[k],
          index: k,
          points: points.length / 3,
          end: stream.end,
        });
      }
    }
  }

  // The texel at world (x, z), which sits on a water map texel.
  private read(x: number, z: number): TexelInfo | null {
    const terrain = this.renderer.terrainRenderer;
    const span = terrain.chunkSize;
    const ground = terrain.sampleHeight(x, z);
    if (!span || ground === null) return null;
    const cx = Math.round(x / span);
    const cy = Math.round(z / span);
    const u = (x - cx * span) / span + 0.5;
    const v = (cy * span - z) / span + 0.5;
    const map: WaterMap | null = terrain.waterMapAt(cx, cy);
    const streams = terrain.streamMapAt(cx, cy);
    let streamCoverage = 0;
    let streamSurface = NaN;
    if (streams && sampleStreamMap(streams, u * (streams.size - 1), v * (streams.size - 1), this.stream)) {
      streamCoverage = this.stream.coverage;
      streamSurface = this.stream.surface;
    }
    const info: TexelInfo = {
      x,
      z,
      chunk: `${cx},${cy}`,
      texel: '',
      ground,
      mapGround: NaN,
      level: NaN,
      coverage: 0,
      wet: false,
      bodyId: -1,
      shore: 0,
      streamCoverage,
      streamSurface,
      bucket: BUCKET_DRY,
    };
    if (map) {
      const last = map.size - 1;
      const mx = Math.min(last, Math.max(0, Math.round(u * last)));
      const my = Math.min(last, Math.max(0, Math.round(v * last)));
      const t = mx + my * map.size;
      info.texel = `${mx},${my}`;
      info.mapGround = map.baseLevel + fromFloat16(map.heights[t]);
      info.level = map.baseLevel + fromFloat16(map.level[t]);
      info.coverage = map.coverage[t] / 255;
      info.wet = map.wet[t] !== 0;
      info.bodyId = map.bodyIds[t];
      info.shore = map.shore[t];
    }
    const wet = info.coverage > 0 && info.level > ground;
    if (wet) info.bucket = this.bodyColor(info.bodyId);
    else if (info.coverage > 0) info.bucket = BUCKET_DRY_COVERED;
    else if (streamCoverage > 0 && streamSurface > ground) info.bucket = BUCKET_STREAM;
    return info;
  }

  private bodyColor(bodyId: number): number {
    let c = this.bodyColors.get(bodyId);
    if (c === undefined) {
      c = this.bodyColors.size % BODY_COLORS.length;
      this.bodyColors.set(bodyId, c);
    }
    return c;
  }

  private setMesh(bucket: number, geometry: Geometry | null) {
    const old = this.meshes[bucket];
    if (old) {
      old.transform.removeFromParent();
      old.geometry.dispose();
      old.material.dispose();
      this.meshes[bucket] = null;
    }
    if (!geometry) return;
    const material = new GizmoPass();
    material.gizmoUniforms.color = this.colorOf(bucket);
    material.gizmoUniforms.opacity = 0.85;
    material.alwaysOnTop = this.onTop;
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = false;
    mesh.transform.name = 'WaterTexels';
    mesh.transform.renderLayer = RenderLayer.Overlay;
    mesh.transform.layers.set(InteractionLayer.Helper);
    mesh.transform.userData.isHelper = true;
    this.renderer.scene.addChild(mesh.transform);
    this.meshes[bucket] = mesh;
  }

  private colorOf(bucket: number): Color {
    if (bucket < BODY_COLORS.length) return BODY_COLORS[bucket][1];
    if (bucket === BUCKET_DRY_COVERED) return DRY_COVERED;
    if (bucket === BUCKET_STREAM) return STREAM;
    if (bucket === BUCKET_PICKED) return PICKED;
    if (bucket === BUCKET_STREAM_POINT) return STREAM_POINT;
    if (bucket === BUCKET_STREAM_BURIED) return STREAM_BURIED;
    return DRY;
  }

  private onPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const canvas = this.renderer.canvas;
    if (this.panel?.contains(event.target as Node)) return;
    if (!event.composedPath().includes(canvas)) return;
    const rect = canvas.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      return;
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.pointer, this.renderer.camera);
    const { origin, direction } = this.raycaster.ray;
    let best: TexelInfo | null = null;
    let bestPlate = false;
    let bestT = Infinity;
    for (const texel of this.texels) {
      const cube = rayBox(origin, direction, texel.x, texel.ground + CUBE, texel.z, CUBE, CUBE, CUBE);
      if (cube < bestT) {
        best = texel;
        bestPlate = false;
        bestT = cube;
      }
      if (texel.coverage <= 0) continue;
      const plate = rayBox(origin, direction, texel.x, texel.level, texel.z, PLATE, PLATE_THICK * 4, PLATE);
      if (plate < bestT) {
        best = texel;
        bestPlate = true;
        bestT = plate;
      }
    }
    let bestDot: StreamDot | null = null;
    for (const dot of this.dots) {
      const t = rayBox(origin, direction, dot.x, dot.surface, dot.z, DOT * 2, DOT * 2, DOT * 2);
      if (t < bestT) {
        bestDot = dot;
        bestT = t;
      }
    }
    if (!best && !bestDot) {
      this.closePanel();
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    this.centreI = NaN;
    if (bestDot) {
      this.picked = null;
      this.pickedDot = bestDot;
      this.showDotPanel(bestDot, event.clientX, event.clientY);
    } else if (best) {
      this.pickedDot = null;
      this.picked = best;
      this.showPanel(best, bestPlate, event.clientX, event.clientY);
    }
  }

  private showDotPanel(dot: StreamDot, x: number, y: number) {
    const m = (n: number) => `${n.toFixed(2)} m`;
    const above = dot.surface - dot.ground;
    const owner = this.ownerOfKey(dot.key);
    const state =
      above > 0
        ? `The ribbon's surface here is ${m(above)} above the ground under it.`
        : `The ribbon's surface here is ${m(-above)} under the ground under it, so the ground hides it.`;
    this.openPanel(
      `<b>Stream point ${dot.index}</b> of the stream from ${owner}.`,
      state,
      [
        ['World x, z', `${dot.x.toFixed(1)}, ${dot.z.toFixed(1)}`],
        ['Surface', m(dot.surface)],
        ['Ground', m(dot.ground)],
        ['Surface above ground', m(above)],
        ['Stream width', m(dot.width)],
        ['Stream depth', m(dot.depth)],
        ['Flow', `${(dot.flow * 1000).toPrecision(2)} L/s (${Math.round(dot.share * 100)}% of the outlet's)`],
        ['Points', `${dot.index + 1} of ${dot.points}`],
        ['Stream map here', this.streamTexelWords(dot.x, dot.z)],
        ...this.bankRows(dot),
        ['Ends', STREAM_END_WORDS[dot.end]],
        ['Pour', dot.key],
      ],
      x,
      y
    );
  }

  // The stream map's wet 1 m past each bank, along world x and z.
  private bankRows(dot: StreamDot): [string, string][] {
    const reach = dot.width / 2 + 1;
    return [
      [`Wet ${reach.toFixed(1)} m +x / −x`, `${this.streamWet(dot.x + reach, dot.z)} / ${this.streamWet(dot.x - reach, dot.z)}`],
      [`Wet ${reach.toFixed(1)} m +z / −z`, `${this.streamWet(dot.x, dot.z + reach)} / ${this.streamWet(dot.x, dot.z - reach)}`],
    ];
  }

  private streamTexelWords(x: number, z: number): string {
    const texel = this.streamTexel(x, z);
    if (!texel) return 'no stream map in this chunk';
    return `coverage ${texel.map.coverage[texel.t]}/255, wet ${texel.map.wet[texel.t]}/255`;
  }

  private streamWet(x: number, z: number): string {
    const texel = this.streamTexel(x, z);
    return texel ? `${texel.map.wet[texel.t]}` : '—';
  }

  // The stream map texel nearest world (x, z).
  private streamTexel(x: number, z: number) {
    const terrain = this.renderer.terrainRenderer;
    const span = terrain.chunkSize;
    if (!span) return null;
    const cx = Math.round(x / span);
    const cy = Math.round(z / span);
    const map = terrain.streamMapAt(cx, cy);
    if (!map) return null;
    const last = map.size - 1;
    const u = (x - cx * span) / span + 0.5;
    const v = (cy * span - z) / span + 0.5;
    const tx = Math.min(last, Math.max(0, Math.round(u * last)));
    const ty = Math.min(last, Math.max(0, Math.round(v * last)));
    return { map, t: tx + ty * map.size };
  }

  private ownerOfKey(key: string): string {
    const name = describePour(key);
    return name[0].toLowerCase() + name.slice(1);
  }

  private openPanel(what: string, state: string, rows: [string, string][], x: number, y: number) {
    if (!this.panel) {
      const panel = document.createElement('div');
      panel.style.cssText =
        'position:fixed;z-index:100000;max-width:380px;padding:10px 12px;border-radius:6px;' +
        'background:rgba(20,24,30,0.92);color:#eee;font:12px/1.45 sans-serif;pointer-events:auto;' +
        'box-shadow:0 2px 10px rgba(0,0,0,0.5);';
      document.body.appendChild(panel);
      this.panel = panel;
    }
    const panel = this.panel;
    panel.innerHTML =
      `<div style="margin-bottom:6px">${what}</div><div style="margin-bottom:8px">${state}</div>` +
      '<table style="border-collapse:collapse">' +
      rows
        .map(([k, v]) => `<tr><td style="padding:1px 10px 1px 0;color:#9ab">${k}</td><td>${v}</td></tr>`)
        .join('') +
      '</table><div style="margin-top:6px;color:#789">Esc or a click elsewhere closes this.</div>';
    panel.style.left = `${Math.min(x + 16, window.innerWidth - 400)}px`;
    panel.style.top = `${Math.min(y + 16, window.innerHeight - 320)}px`;
  }

  private showPanel(texel: TexelInfo, plate: boolean, x: number, y: number) {
    const m = (n: number) => (Number.isNaN(n) ? '—' : `${n.toFixed(2)} m`);
    const owner = this.ownerOf(texel.bodyId);
    const what = plate
      ? `<b>Water surface</b> of texel ${texel.texel} in chunk ${texel.chunk}: the level this texel holds.`
      : `<b>Ground</b> at texel ${texel.texel} in chunk ${texel.chunk}.`;
    const above = texel.level - texel.ground;
    let state: string;
    if (texel.coverage > 0 && above > 0)
      state = `Water stands here. ${owner.name} owns it; its level ${m(texel.level)} is ${m(above)} above the ground.`;
    else if (texel.coverage > 0)
      state = `${owner.name} covers it, but its level ${m(texel.level)} is ${m(-above)} under the ground, so no water shows.`;
    else if (texel.streamCoverage > 0 && texel.streamSurface > texel.ground)
      state = `No water on the water map. A stream runs here, its surface at ${m(texel.streamSurface)}.`;
    else state = 'No water.';
    if (owner.level !== null && texel.coverage > 0 && owner.level - texel.level > 0.1)
      state += ` The pour's own level is ${m(owner.level)}: this texel's is pulled ${m(owner.level - texel.level)} below it.`;
    const rows: [string, string][] = [
      ['World x, z', `${Math.round(texel.x)}, ${Math.round(texel.z)}`],
      ['Ground', m(texel.ground)],
      ['Ground in the water map', m(texel.mapGround)],
      ['Level', m(texel.level)],
      ['Coverage', texel.coverage.toFixed(2)],
      ['Wet flag', texel.wet ? 'yes' : 'no'],
      ['Body', texel.bodyId < 0 ? '—' : `${texel.bodyId}`],
      ['Owner', owner.key],
      ['Shore distance', `${texel.shore} m`],
      ['Stream coverage', texel.streamCoverage.toFixed(2)],
      ['Stream surface', m(texel.streamSurface)],
    ];
    this.openPanel(what, state, rows, x, y);
  }

  private closePanel() {
    this.panel?.remove();
    this.panel = null;
  }

  // The pour owning body `bodyId`, in words, its key and level.
  private ownerOf(bodyId: number): { name: string; key: string; level: number | null } {
    if (bodyId < 0) return { name: 'Nothing', key: '—', level: null };
    for (const water of pouredWaters(this.renderer.terrainRenderer.waterPours.lakes))
      if (water.bodyId === bodyId) return { name: describePour(water.key), key: water.key, level: water.level };
    if (bodyId === 0) return { name: 'The ocean', key: 'ocean', level: null };
    return { name: `Body ${bodyId}`, key: '—', level: null };
  }

}

// Distance along the ray to the box centred on (x, y, z) with half sizes
// (hx, hy, hz); Infinity where it misses.
function rayBox(
  o: Vector3,
  d: Vector3,
  x: number,
  y: number,
  z: number,
  hx: number,
  hy: number,
  hz: number
): number {
  let near = 0;
  let far = Infinity;
  const axes: [number, number, number, number][] = [
    [o.x, d.x, x, hx],
    [o.y, d.y, y, hy],
    [o.z, d.z, z, hz],
  ];
  for (const [oa, da, c, h] of axes) {
    if (Math.abs(da) < 1e-9) {
      if (Math.abs(oa - c) > h) return Infinity;
      continue;
    }
    let t0 = (c - h - oa) / da;
    let t1 = (c + h - oa) / da;
    if (t0 > t1) [t0, t1] = [t1, t0];
    near = Math.max(near, t0);
    far = Math.min(far, t1);
    if (near > far) return Infinity;
  }
  return near;
}

// A pour's key in words: pin:2, pin:2/pond:0, lake:x,y or sea:cx,cy.
function describePour(key: string): string {
  const [head, pond] = key.split('/');
  const [kind, id] = head.split(':');
  const source =
    kind === 'pin' ? `pin ${id}` : kind === 'lake' ? `generated lake ${id}` : `the sea poured into chunk ${id}`;
  if (pond) return `Pond ${Number(pond.split(':')[1]) + 1} on the stream from ${source}`;
  return kind === 'sea' ? source[0].toUpperCase() + source.slice(1) : `The lake of ${source}`;
}
