import { createWaterQuerySample, WaterQuery } from 'rewild-renderer';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import type { WaterLens } from 'rewild-renderer/lib/renderers/water/WaterLens';
import { EYE_ABOVE_FEET, SWIM_EYE_ABOVE_FEET } from './PlayerBody';
import {
  BED_CLEARANCE,
  SWIM_EYE_ABOVE,
  deadFloatStep,
  holdHeight,
  isSwimming,
  keepsSwimming,
  swimStep,
} from './Swimming';

/**
 * The water around the player: how deep it is over the feet, whether they
 * swim, the height a swimmer holds, and whether the eye is under. It also
 * holds the lens that blurs as the player falls.
 */
export class PlayerWater {
  /** Whether the player is swimming rather than standing. */
  swimming = false;
  /** Whether water covers the ground under the player. */
  inWater = false;
  /** Metres of water over the player's feet, waves included. */
  immersion: f32 = 0;
  /** Whether the camera's eye is below the water's surface. */
  cameraUnderWater = false;
  /** The water the probe last reported under the player. */
  readonly sample = createWaterQuerySample();
  // World height a submerged swimmer holds their eye at; NaN while floating.
  private _hold: f32 = NaN;
  private _probe = -1;
  private _query: WaterQuery | null = null;
  private _lens: WaterLens | null = null;

  /** Metres from the water's surface down to its bed, or 0 out of water. */
  get depth(): f32 {
    return this.inWater ? this.sample.surface - this.sample.ground : 0;
  }

  /** Starts a new game out of the water, and takes a probe of `terrain`'s water. */
  mount(terrain: TerrainRenderer): void {
    this.swimming = false;
    this.inWater = false;
    this.immersion = 0;
    this.cameraUnderWater = false;
    this._hold = NaN;
    this._query = terrain.waterQuery;
    this._lens = terrain.waterLens;
    if (this._probe < 0) this._probe = this._query.acquireProbe();
  }

  unMount(): void {
    this._query?.releaseProbe(this._probe);
    this._probe = -1;
    this._query = null;
    this.calmFall();
    this._lens = null;
  }

  /** Blurs the lens by `share` of a full fall. */
  set freefall(share: f32) {
    if (this._lens) this._lens.freefall = share;
  }

  /** Clears the falling blur from the lens. */
  calmFall(): void {
    this.freefall = 0;
  }

  /** Reads the water at (`x`, `z`), and how deep it is over `feet`. */
  sense(terrain: TerrainRenderer | null, x: f32, z: f32, feet: f32): void {
    const water = this.sample;
    this.inWater =
      !!terrain &&
      terrain.waterQuery.sample(x, z, water, this._probe) &&
      water.coverage > 0;
    this.immersion = this.inWater ? Math.max(0, water.surface - feet) : 0;
  }

  /** The highest of the bed and `support`, what a swimmer would stand on. */
  bed(support: f32): f32 {
    return Math.max(this.sample.ground, support);
  }

  /**
   * Decides whether the player swims, from the water last sensed. `support`
   * is the height of anything under them that is not the bed, such as a rock,
   * or -Infinity. A player with no gravity never swims. Gives true when it
   * changed.
   */
  decide(gravityEnabled: boolean, support: f32 = -Infinity): boolean {
    const water = this.sample;
    const was = this.swimming;
    this.swimming =
      gravityEnabled &&
      this.inWater &&
      (was
        ? keepsSwimming(water.surface - this.bed(support), EYE_ABOVE_FEET)
        : isSwimming(false, this.immersion, EYE_ABOVE_FEET));
    return this.swimming !== was;
  }

  /** Holds a swimmer's eye at `eyeY`, as if they had dived there. */
  holdAt(eyeY: f32): void {
    if (this.swimming) this._hold = eyeY;
  }

  /** Stops swimming at once, as god mode does. */
  leave(): void {
    this.swimming = false;
    this._hold = NaN;
  }

  /**
   * Metres a swimmer's eye at `eyeY` moves up this frame: to the surface, or
   * to the height they dive to. A dead swimmer floats up. Out of water, 0.
   */
  rise(
    eyeY: f32,
    alive: boolean,
    diving: boolean,
    rising: boolean,
    delta: f32
  ) {
    const water = this.sample;
    if (!this.swimming) {
      this._hold = NaN;
      return 0;
    }
    if (!alive) {
      this._hold = NaN;
      return deadFloatStep(eyeY, water.surface, delta);
    }
    this._hold = holdHeight(
      this._hold,
      eyeY,
      diving,
      rising,
      delta,
      water.level,
      water.ground + SWIM_EYE_ABOVE_FEET + BED_CLEARANCE
    );
    const target = Number.isNaN(this._hold)
      ? water.surface + SWIM_EYE_ABOVE
      : this._hold;
    return swimStep(eyeY, target, delta);
  }

  /** Notes whether an eye at `eyeY` is under the water last sensed. */
  see(eyeY: f32): void {
    this.cameraUnderWater = this.inWater && eyeY < this.sample.surface;
  }
}
