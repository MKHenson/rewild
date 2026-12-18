import { Ray, Sphere, Vector3 } from 'rewild-common';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import {
  BODY_HARVESTS,
  Harvest,
  SCATTER_HARVESTS,
  SCATTER_LAYERS,
} from '../../inventory/Harvest';
import { WorldItem, WorldItems } from '../../inventory/WorldItems';
import { Creature } from '../Creature';
import type { Player } from './Player';

// Metres from the eye that the player reaches to take something.
export const REACH: f32 = 2.5;
// Metres the view can pass a scatter instance's column by and still aim at it.
const SCATTER_AIM: f32 = 0.2;
// Metres past where the view meets the ground that an instance can stand, so
// one on a slope's far edge is not lost.
const SCATTER_PAST_HIT: f32 = 0.3;
// Seconds between scatter picks. Each re-derives the scatter around the view.
const SCATTER_EVERY: f32 = 0.12;
// Metres past a body's own size that it can be aimed at.
const BODY_MARGIN: f32 = 0.1;
// The radius of the smallest body to aim at, so a small fish is easy to hit.
const BODY_MIN_RADIUS: f32 = 0.15;

/** What the player aims at and can take with E, or lets go of. */
export type Target =
  | { kind: 'item'; item: WorldItem; distance: number }
  | { kind: 'body'; creature: Creature; harvest: Harvest; distance: number }
  | { kind: 'hold'; creature: Creature; distance: number }
  | { kind: 'release'; distance: number }
  | {
      kind: 'scatter';
      cx: number;
      cy: number;
      key: number;
      harvest: Harvest;
      distance: number;
    };

/**
 * Metres between a line of sight and an upright column at their closest, and
 * how far along the sight that is. The sight runs `far` metres from
 * (`ox`, `oy`, `oz`) along the unit (`dx`, `dy`, `dz`). The column runs
 * `height` metres up from (`px`, `py`, `pz`), as a plant's stem or a rock's
 * middle does.
 */
export function sightToColumn(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  far: number,
  px: number,
  py: number,
  pz: number,
  height: number
): { miss: number; along: number } {
  // The closest points of two segments: the sight, o + s·d·far for s in
  // [0, 1], and the column, p + t·(0, height, 0) for t in [0, 1].
  const ux = dx * far;
  const uy = dy * far;
  const uz = dz * far;
  const rx = ox - px;
  const ry = oy - py;
  const rz = oz - pz;
  const a = ux * ux + uy * uy + uz * uz;
  const e = height * height;
  const b = uy * height;
  const c = ux * rx + uy * ry + uz * rz;
  const f = height * ry;
  const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const denom = a * e - b * b;
  let s = denom > 1e-9 ? clamp((b * f - c * e) / denom) : 0;
  let t = e > 0 ? (b * s + f) / e : 0;
  if (t < 0) {
    t = 0;
    s = clamp(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp((b - c) / a);
  }
  const mx = ox + ux * s - px;
  const my = oy + uy * s - (py + height * t);
  const mz = oz + uz * s - pz;
  return { miss: Math.hypot(mx, my, mz), along: s * far };
}

const _ray = new Ray();
const _hit = new Vector3();
const _dir = new Vector3();
const _body = new Sphere(new Vector3(), 0);

/**
 * Finds what the player aims at, within reach: a dropped item, a dead body
 * to take, or a scatter instance to take, such as a flower. The nearest
 * along the view wins.
 */
export class PlayerTargets {
  private scatter: Target | null = null;
  private sinceScatter = SCATTER_EVERY;

  constructor(private readonly player: Player) {}

  /** Forgets the scatter instance last found, so the next aim picks again. */
  forget(): void {
    this.scatter = null;
    this.sinceScatter = SCATTER_EVERY;
  }

  /** The target at the centre of the view, or null. */
  aim(
    world: WorldItems | null,
    terrain: TerrainRenderer | null,
    seconds: number
  ): Target | null {
    const transform = this.player.cameraController.camera.transform;
    const eye = transform.position;
    const m = transform.matrixWorld.elements;
    _dir.set(-m[8], -m[9], -m[10]).normalize();

    let best: Target | null = null;
    const item = world?.aimed(eye, _dir, REACH);
    if (item)
      best = {
        kind: 'item',
        item,
        distance: item.bounds.center.distanceTo(eye),
      };

    const body = this.aimBody(eye);
    if (body && (!best || body.distance < best.distance)) best = body;

    const hold = this.aimHold(eye);
    if (hold && (!best || hold.distance < best.distance)) best = hold;

    this.sinceScatter += seconds;
    if (this.sinceScatter >= SCATTER_EVERY) {
      this.sinceScatter = 0;
      this.scatter = terrain ? this.aimScatter(terrain, eye) : null;
    }
    const scatter = this.scatter;
    if (scatter && (!best || scatter.distance < best.distance)) best = scatter;
    return best;
  }

  // The dead body to take that the view meets first.
  private aimBody(eye: Vector3): Target | null {
    let best: Target | null = null;
    _ray.set(eye, _dir);
    for (const creature of Creature.live) {
      if (!creature.bodyLies) continue;
      const harvest = BODY_HARVESTS.get(creature.kind);
      if (!harvest) continue;
      const length = creature.movement?.length ?? 0;
      _body.center.copy(creature.transform.position);
      _body.radius = Math.max(BODY_MIN_RADIUS, length / 2) + BODY_MARGIN;
      if (!_ray.intersectSphere(_body, _hit)) continue;
      const distance = _hit.distanceTo(eye);
      if (distance > REACH || (best && distance >= best.distance)) continue;
      best = { kind: 'body', creature, harvest, distance };
    }
    return best;
  }

  // The live creature's hold, such as a whale shark's fin, that the view
  // meets first, of those that would let the player hold on now.
  private aimHold(eye: Vector3): Target | null {
    let best: Target | null = null;
    _ray.set(eye, _dir);
    for (const creature of Creature.live) {
      const tow = creature.tow;
      const movement = creature.movement;
      if (!tow || !movement || !tow.canTake(movement)) continue;
      tow.holdAt(movement, _body.center);
      _body.radius = tow.settings.grip * movement.scale;
      if (!_ray.intersectSphere(_body, _hit)) continue;
      const distance = _hit.distanceTo(eye);
      if (distance > REACH || (best && distance >= best.distance)) continue;
      best = { kind: 'hold', creature, distance };
    }
    return best;
  }

  // The scatter instance whose column the view passes closest, within reach
  // and before the ground it meets. Scatter has no collider for the view to
  // hit, so the view goes through it. The column rises from the instance's
  // base to its model's top, at its scale.
  private aimScatter(terrain: TerrainRenderer, eye: Vector3): Target | null {
    const far = Math.min(
      REACH,
      this.player.input.sceneDistance + SCATTER_PAST_HIT
    );
    // The view's path across the ground, as a disc for the pick to search.
    const ex = eye.x + _dir.x * far;
    const ez = eye.z + _dir.z * far;
    const radius = Math.hypot(ex - eye.x, ez - eye.z) / 2 + SCATTER_AIM;
    const sight = (
      px: number,
      py: number,
      pz: number,
      layer: string,
      scale: number
    ) =>
      sightToColumn(
        eye.x,
        eye.y,
        eye.z,
        _dir.x,
        _dir.y,
        _dir.z,
        far,
        px,
        py,
        pz,
        terrain.scatterTop(layer) * scale
      );
    const found = terrain.pickScatter(
      (eye.x + ex) / 2,
      (eye.z + ez) / 2,
      radius,
      false,
      {
        layers: SCATTER_LAYERS,
        score: (px, py, pz, layer, scale) => {
          const { miss, along } = sight(px, py, pz, layer, scale);
          return miss > SCATTER_AIM || along <= 0 ? Infinity : miss;
        },
      }
    );
    if (!found) return null;
    const { cx, cy, pick } = found;
    const harvest = SCATTER_HARVESTS.get(pick.layer);
    if (!harvest) return null;
    const span = terrain.chunkSize;
    const { along } = sight(
      pick.x + cx * span,
      pick.y,
      pick.z + cy * span,
      pick.layer,
      pick.scale
    );
    return { kind: 'scatter', cx, cy, key: pick.key, harvest, distance: along };
  }
}
