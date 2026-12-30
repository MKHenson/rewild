import { Quaternion, Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { Prey, gamePrey } from '../../creatures/Prey';
import { ItemStack } from '../../inventory/Inventory';
import {
  ItemInstance,
  ItemModels,
  releaseItemInstance,
} from '../../inventory/ItemModels';
import { ItemDef } from '../../inventory/Items';
import { createSpearHit, spearHit } from './SpearHit';

/** m/s² a spear falls at in air, and sinks at in water. */
const GRAVITY = 9.8;
const WATER_GRAVITY = 1.2;
/** How fast water slows a spear, per second. */
const WATER_DRAG = 3;
/** Part of its speed a spear keeps after it hits a creature. */
const HIT_KEEP = 0.2;
/** Metres round the tip that touch a creature. */
const TIP_REACH = 0.08;
/** Seconds a spear flies or sinks before it lands where it is. */
const MAX_FLIGHT = 30;
/** Metres a landed catch lies from the spear. */
const CATCH_ASIDE = 0.25;
/** Metres the tip sinks into what it strikes. */
const STICK_DEPTH = 0.12;

/** What a thrown spear needs from the world. */
export interface FlightWorld {
  /** Height of the ground at (x, z), or null where it is not loaded. */
  ground(x: number, z: number): number | null;
  /** Metres along the stroke to the first collider, or Infinity. */
  cast(
    ax: number,
    ay: number,
    az: number,
    dx: number,
    dy: number,
    dz: number,
    length: number
  ): number;
  /** Height of the water's surface at (x, z), or −Infinity with none. */
  water(x: number, z: number): number;
  /** Puts the stack on the ground at (x, y, z), turned `yaw` radians. */
  land(stack: ItemStack, x: number, y: number, z: number, yaw: number): void;
  /**
   * Leaves the stack in the world as the spear's model now shows it, aimed
   * at within `radius` metres of `centre`. False when it cannot, so the
   * model is freed.
   */
  stick(
    stack: ItemStack,
    instance: ItemInstance,
    centre: Vector3,
    radius: number
  ): boolean;
  /** The spear meets member `i` of `prey`. Gives the catch it carries, or null. */
  strike(prey: Prey, i: number): ItemStack | null;
}

interface Flight {
  readonly item: ItemDef;
  readonly instance: ItemInstance;
  /** Metres from the grip to the tip. */
  readonly length: number;
  /** The grip. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  struck: boolean;
  catch: ItemStack | null;
}

const _back = new Vector3(0, 0, -1);
const _dir = new Vector3();
const _turn = new Quaternion();
const _centre = new Vector3();
const _from = new Vector3();
const _to = new Vector3();

/**
 * Spears the player has thrown, flying under gravity, slowed and sinking in
 * water. One strikes the first creature it meets, then falls short. A spear
 * that meets the ground or a collider sticks in it, as an item to pick up
 * again, with what it caught on the ground below. One that flies too long
 * lies on the ground under it.
 */
export class ThrownSpears {
  readonly root = new Transform();
  private readonly flights: Flight[] = [];
  private readonly hit = createSpearHit();

  constructor(private readonly models: ItemModels) {
    this.root.name = 'thrown-spears';
  }

  get count(): number {
    return this.flights.length;
  }

  /** Throws one of `item` from the grip at (x, y, z) with velocity (vx, vy, vz). */
  throw(
    item: ItemDef,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number
  ): void {
    const instance = this.models.create(item);
    if (!instance) return;
    this.root.addChild(instance.transform);
    const length = instance.tip
      ? instance.tip.length()
      : item.model && 'radius' in item.model
      ? item.model.radius
      : 0;
    const flight: Flight = {
      item,
      instance,
      length,
      x,
      y,
      z,
      vx,
      vy,
      vz,
      age: 0,
      struck: false,
      catch: null,
    };
    this.flights.push(flight);
    this.place(flight);
  }

  update(dt: number, world: FlightWorld): void {
    for (let i = this.flights.length - 1; i >= 0; i--)
      if (this.fly(this.flights[i], dt, world)) this.flights.splice(i, 1);
  }

  /** Takes every spear out of the air, landing none. */
  clear(): void {
    for (const flight of this.flights) releaseItemInstance(flight.instance);
    this.flights.length = 0;
  }

  dispose(): void {
    this.clear();
    this.root.removeFromParent();
  }

  // Moves the spear on. True once it has landed.
  private fly(f: Flight, dt: number, world: FlightWorld): boolean {
    f.age += dt;
    const wet = f.y < world.water(f.x, f.z);
    if (wet) {
      const keep = Math.exp(-WATER_DRAG * dt);
      f.vx *= keep;
      f.vy *= keep;
      f.vz *= keep;
    }
    f.vy -= (wet ? WATER_GRAVITY : GRAVITY) * dt;

    const speed = Math.hypot(f.vx, f.vy, f.vz);
    const ax = f.x + (speed > 0 ? (f.vx / speed) * f.length : 0);
    const ay = f.y + (speed > 0 ? (f.vy / speed) * f.length : 0);
    const az = f.z + (speed > 0 ? (f.vz / speed) * f.length : 0);
    const mx = f.vx * dt;
    const my = f.vy * dt;
    const mz = f.vz * dt;
    const step = Math.hypot(mx, my, mz);

    _from.set(ax, ay, az);
    _to.set(ax + mx, ay + my, az + mz);
    if (
      !f.struck &&
      spearHit(gamePrey, _from, _to, TIP_REACH, this.hit) &&
      this.hit.prey
    ) {
      f.struck = true;
      f.catch = world.strike(this.hit.prey, this.hit.index);
      f.vx *= HIT_KEEP;
      f.vy *= HIT_KEEP;
      f.vz *= HIT_KEEP;
      return false;
    }

    const blocked =
      step > 0
        ? world.cast(ax, ay, az, mx / step, my / step, mz / step, step)
        : Infinity;
    let share = blocked < step ? blocked / step : 1;
    const ground = world.ground(ax + mx * share, az + mz * share);
    const grounded = ground !== null && ay + my * share <= ground;
    // Back up to where the tip crosses the ground, not where the step ends.
    if (grounded && my < 0 && ay > ground)
      share = Math.min(share, (ay - ground) / -my);
    f.x += mx * share;
    f.y += my * share;
    f.z += mz * share;
    const tipX = ax + mx * share;
    const tipZ = az + mz * share;
    if (blocked < step || grounded) {
      this.stick(f, world, tipX, tipZ);
      return true;
    }
    if (f.age >= MAX_FLIGHT) {
      this.lie(f, world);
      return true;
    }
    this.place(f);
    return false;
  }

  // Sinks the tip into what it struck and leaves the spear there, its catch
  // on the ground below.
  private stick(
    f: Flight,
    world: FlightWorld,
    tipX: number,
    tipZ: number
  ): void {
    const speed = Math.hypot(f.vx, f.vy, f.vz);
    if (speed > 0) {
      const sink = STICK_DEPTH / speed;
      f.x += f.vx * sink;
      f.y += f.vy * sink;
      f.z += f.vz * sink;
    }
    this.place(f);
    const half = f.length / 2;
    _centre.set(
      f.x + (speed > 0 ? (f.vx / speed) * half : 0),
      f.y + (speed > 0 ? (f.vy / speed) * half : 0),
      f.z + (speed > 0 ? (f.vz / speed) * half : 0)
    );
    const stack = { id: f.item.id, count: 1 };
    if (!world.stick(stack, f.instance, _centre, half)) {
      releaseItemInstance(f.instance);
      world.land(stack, f.x, world.ground(f.x, f.z) ?? f.y, f.z, 0);
    }
    if (f.catch) {
      const yaw = Math.atan2(-f.vx, -f.vz);
      const x = tipX + Math.cos(yaw) * CATCH_ASIDE;
      const z = tipZ - Math.sin(yaw) * CATCH_ASIDE;
      world.land(f.catch, x, world.ground(x, z) ?? f.y, z, yaw);
    }
  }

  // Lays the spear and its catch on the ground under it.
  private lie(f: Flight, world: FlightWorld): void {
    releaseItemInstance(f.instance);
    const ground = world.ground(f.x, f.z) ?? f.y;
    const yaw = Math.atan2(-f.vx, -f.vz);
    world.land({ id: f.item.id, count: 1 }, f.x, ground, f.z, yaw);
    if (f.catch)
      world.land(
        f.catch,
        f.x + Math.cos(yaw) * CATCH_ASIDE,
        ground,
        f.z - Math.sin(yaw) * CATCH_ASIDE,
        yaw
      );
  }

  // Points the spear along its flight.
  private place(f: Flight): void {
    const transform = f.instance.transform;
    transform.position.set(f.x, f.y, f.z);
    const speed = Math.hypot(f.vx, f.vy, f.vz);
    if (speed <= 0) return;
    _dir.set(f.vx / speed, f.vy / speed, f.vz / speed);
    _turn.setFromUnitVectors(_back, _dir);
    transform.quaternion.copy(_turn);
    this.models.moved(f.instance);
  }
}
