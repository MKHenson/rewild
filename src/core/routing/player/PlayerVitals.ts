import { clamp } from 'rewild-common';
import type { SkyRenderer } from 'rewild-renderer/lib/renderers/sky/SkyRenderer';
import { rainShare } from 'rewild-renderer/lib/renderers/sky/RainWetness';
import { DamageSource, Health, WORLD_DAMAGE } from '../../creatures/Health';
import { ItemUser } from '../../inventory/Items';
import { BodyTemperature } from './BodyTemperature';
import { Hud } from './Hud';
import { OXYGEN_FULL, Oxygen } from './Oxygen';
import { STAMINA_FULL, Stamina } from './Stamina';

// Hunger empties over ten minutes; once it has, starvation drains health over one.
const HUNGER_DRAIN_PER_SEC: f32 = 100 / 600;
const STARVATION_DAMAGE_PER_SEC: f32 = 100 / 60;
// Health refills over three and a half minutes, from twenty seconds after the last hurt.
const HEALTH_REGEN_PER_SEC: f32 = 50 / 210;
const HEALTH_REGEN_AFTER: f32 = 20;

/**
 * The player's stats: hunger, health, stamina, oxygen and body temperature.
 * It shows each on the HUD as it changes.
 */
export class PlayerVitals implements ItemUser {
  readonly stamina = new Stamina();
  readonly oxygen = new Oxygen();
  readonly body = new BodyTemperature();
  private readonly _health = new Health(100);
  private _hunger: f32 = 100;
  private _hud: Hud | null = null;

  /** Shows the stats on `hud` from now on. */
  attach(hud: Hud): void {
    this._hud = hud;
    this.hunger = this._hunger;
    this._showHealth();
    this.showBars();
  }

  /** Fills every stat, as at the start of a game. */
  reset(): void {
    this.hunger = 100;
    this._health.reset();
    this._health.sinceHurt = 0;
    this._showHealth();
    this.stamina.reset();
    this.oxygen.reset();
    this.body.reset();
  }

  get hunger(): f32 {
    return this._hunger;
  }

  set hunger(value: f32) {
    this._hunger = clamp(value, 0.0, 100.0);
    if (this._hud) this._hud.hungerValue = this._hunger / 100.0;
  }

  get health(): f32 {
    return this._health.value;
  }

  /** 0..1: the share of full health left. */
  get healthShare(): f32 {
    return this._health.share;
  }

  /** Lowering it counts as damage from the world. */
  set health(value: f32) {
    const health = this._health;
    if (value < health.value) health.damage(health.value - value, WORLD_DAMAGE);
    else health.heal(value - health.value);
    this._showHealth();
  }

  /** True once health reaches zero. */
  get dead(): boolean {
    return this._health.dead;
  }

  damage(amount: number, source: DamageSource): void {
    this._health.damage(amount, source);
    this._showHealth();
  }

  heal(amount: number): void {
    this._health.heal(amount);
    this._showHealth();
  }

  /** Drains hunger, starves once it is empty, and refills health after a rest from hurt. */
  digest(delta: f32): void {
    if (this._hunger > 0) this.hunger -= HUNGER_DRAIN_PER_SEC * delta;
    else this.health -= STARVATION_DAMAGE_PER_SEC * delta;
    this._health.update(delta);
    if (this._health.sinceHurt >= HEALTH_REGEN_AFTER)
      this.health += HEALTH_REGEN_PER_SEC * delta;
  }

  /** Uses up oxygen under water, and drowns once it is gone. */
  breathe(underWater: boolean, delta: f32): void {
    this.health -= this.oxygen.update(underWater, delta);
  }

  /** Warms or cools the body by the weather, the water and the effort. */
  weather(sky: SkyRenderer, swimming: boolean, delta: f32): void {
    const rain = rainShare(sky.precipitation, sky.temperature);
    this.body.update(
      sky.temperature,
      sky.upDot,
      sky.wind.vec[2],
      rain,
      Math.max(0, sky.precipitation) - rain,
      swimming,
      1 - this.stamina.value / STAMINA_FULL,
      delta
    );
  }

  /** Gives the HUD the stamina, oxygen and body temperature. */
  showBars(): void {
    const hud = this._hud;
    if (!hud) return;
    hud.staminaValue = this.stamina.value / STAMINA_FULL;
    hud.oxygenValue = this.oxygen.value / OXYGEN_FULL;
    hud.temperature = this.body.value;
  }

  private _showHealth(): void {
    if (this._hud) this._hud.healthValue = this._health.share;
  }
}
