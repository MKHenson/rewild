import type { Ray, World } from '@dimforge/rapier3d-compat';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import { Asset3D } from '../Asset3D';
import { RigidBodyBehaviour } from '../behaviours/RigidBodyBehaviour';
import { StateMachineData } from '../Types';
import { CAPSULE_HALF_EXTENT } from './PlayerBody';
import type { Player } from './Player';

type Rapier = StateMachineData['gameManager']['RAPIER'];

// Where the capsule centre goes when spawning onto a known ground height: just
// clear of the surface, so the character controller settles the last fraction
// instead of starting interpenetrated.
const SPAWN_GROUND_CLEARANCE: f32 = CAPSULE_HALF_EXTENT + 0.6;
// Metres the ground ray reaches below the player before they first land.
const GROUND_RAY_REACH: f32 = 2000;
// Collision groups of terrain colliders.
const TERRAIN_GROUPS = (1 << 16) | 1;
// Metres above the generated ground a falling player holds while no ground
// collider is built beneath them yet.
const GROUND_HOLD_ABOVE: f32 = 20;

// Reused so the per-frame update allocates nothing.
const _translation = { x: 0, y: 0, z: 0 };

/**
 * What the player knows of the ground under them: whether the level is ready
 * to stand on, where to spawn, whether gravity may pull, and how high the
 * ground is at a point.
 */
export class PlayerGround {
  // Set once the level's rigid bodies have been released — the world is as
  // ready as it is going to get.
  terrainLoaded = false;
  // Set once there is collidable ground beneath the player. Gravity stays off
  // until then so nobody falls through terrain whose collider hasn't been built.
  hasGround = false;
  // Set once the player has been placed somewhere valid — by a PlayerStart, or
  // by the terrain-surface fallback for levels that have no PlayerStart.
  spawnResolved = false;
  private _downRay: Ray | null = null;
  private _dropRay: Ray | null = null;

  constructor(private readonly player: Player) {}

  private get data(): StateMachineData | undefined {
    return this.player.stateMachine?.data as StateMachineData | undefined;
  }

  private get world(): World | undefined {
    return this.player.movement.rapierWorld;
  }

  private get body() {
    return this.player.movement.capsuleBody;
  }

  /** Starts a new game: spawn placement runs again, and gravity waits for ground. */
  reset(): void {
    this.terrainLoaded = false;
    this.hasGround = false;
    this.spawnResolved = false;
  }

  /**
   * Puts the capsule on `terrain` when it needs placing. Gives true when it
   * moved it.
   *
   * A level with no PlayerStart (or no level at all) leaves the player at the
   * origin, which is buried anywhere the terrain rises above y=0. The height
   * comes straight from the heightfield rather than the ground ray, so it
   * resolves at any altitude — the ray finds nothing when spawning
   * underground. Chunks stream in asynchronously, so this retries until one
   * has heights. A body under the heightfield spawned inside the ground or
   * fell through a collider that wasn't built yet, so it goes back on the
   * surface too.
   */
  settle(terrain: TerrainRenderer): boolean {
    const body = this.body;
    if (!body) return false;
    const p = body.translation();
    const groundY = terrain.sampleHeight(p.x, p.z);
    if (groundY === null) return false;
    if (this.spawnResolved && p.y >= groundY) return false;
    _translation.x = p.x;
    _translation.y = groundY + SPAWN_GROUND_CLEARANCE;
    _translation.z = p.z;
    body.setTranslation(_translation, true);
    this.spawnResolved = true;
    return true;
  }

  /**
   * Whether gravity may pull the player this frame. Gravity is held off until
   * there is ground to land on, so an early frame (or a terrain-less level)
   * can't drop the player out of the world.
   */
  gravity(terrain: TerrainRenderer | null, swimming: boolean): boolean {
    const R = this.data?.gameManager?.RAPIER;
    const world = this.world;
    if (!this.terrainLoaded && !terrain) {
      // No terrain means nothing to stand on and nothing to wait for. Release
      // the level's rigid bodies so its props behave, and leave the player
      // hovering where they are instead of falling forever.
      this.terrainLoaded = true;
      this.spawnResolved = true;
      this.enableAssetBodies();
      return this.hasGround;
    }
    if (!this.terrainLoaded && R && world) {
      const hit = this.groundBelow(R, world);
      if (hit) {
        this.terrainLoaded = true;
        this.hasGround = true;
        this.enableAssetBodies();
      }
      return hit || this.farAboveGround(terrain!);
    }
    if (this.hasGround && terrain && R && world && !swimming)
      return this.groundBelow(R, world) || this.farAboveGround(terrain);
    return this.hasGround;
  }

  /**
   * The height of the first fixed surface below (`x`, `fromY`, `z`), or the
   * terrain's height there, or null when neither is known.
   */
  heightUnder(x: number, z: number, fromY: number): number | null {
    const data = this.data;
    const R = data?.gameManager?.RAPIER;
    const world = this.world;
    if (R && world) {
      const ray = (this._dropRay ??= new R.Ray(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: -1, z: 0 }
      ));
      ray.origin.x = x;
      ray.origin.y = fromY;
      ray.origin.z = z;
      const hit = world.castRay(
        ray,
        GROUND_RAY_REACH,
        true,
        R.QueryFilterFlags.EXCLUDE_DYNAMIC | R.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        this.body
      );
      // A ray that starts inside a collider, such as a trunk, hits at 0.
      if (hit && hit.timeOfImpact > 0) return fromY - hit.timeOfImpact;
    }
    const terrain = data?.renderer?.terrainRenderer;
    return terrain?.enabled ? terrain.sampleHeight(x, z) : null;
  }

  /** Whether a terrain collider lies anywhere below the capsule. */
  private groundBelow(R: Rapier, world: World): boolean {
    const body = this.body;
    if (!body) return false;
    const pos = body.translation();
    const ray = (this._downRay ??= new R.Ray(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: -1, z: 0 }
    ));
    ray.origin.x = pos.x;
    ray.origin.y = pos.y + 2;
    ray.origin.z = pos.z;
    return (
      world.castRay(
        ray,
        GROUND_RAY_REACH,
        true,
        R.QueryFilterFlags.EXCLUDE_DYNAMIC | R.QueryFilterFlags.EXCLUDE_SENSORS,
        TERRAIN_GROUPS,
        undefined,
        body
      ) !== null
    );
  }

  /**
   * Whether the player is high enough to fall before the ground's collider is
   * needed. High up no chunk streams in beneath until the player has fallen to
   * it; near the generated ground the player holds until its collider is
   * built. The generated ground ignores edits and reads the sea's surface.
   */
  private farAboveGround(terrain: TerrainRenderer): boolean {
    const body = this.body;
    if (!body) return false;
    const pos = body.translation();
    return (
      pos.y - terrain.generatedGroundHeight(pos.x, pos.z) > GROUND_HOLD_ABOVE
    );
  }

  // The level's rigid bodies start disabled so props don't sink through
  // terrain whose colliders haven't been built yet; this releases them once the
  // world is settled (or once we know no terrain is coming).
  private enableAssetBodies(): void {
    this.player.stateMachine?.getAllAssets().forEach((asset) => {
      const asset3D = asset as Asset3D;
      asset3D.behaviours.forEach((behaviour) => {
        if (behaviour.name !== 'rigid-body') return;
        const rbBehaviour = behaviour as RigidBodyBehaviour;
        rbBehaviour.rb.setEnabled(true);
      });
    });
  }
}
