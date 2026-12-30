import type { Ray } from '@dimforge/rapier3d-compat';
import { Vector3 } from 'rewild-common';
import {
  PerspectiveCamera,
  Renderer,
  createWaterQuerySample,
} from 'rewild-renderer';
import { Prey, gamePrey } from '../../creatures/Prey';
import { BODY_HARVESTS, harvestStack } from '../../inventory/Harvest';
import { ItemStack } from '../../inventory/Inventory';
import { ItemModels } from '../../inventory/ItemModels';
import { ItemDef, itemDef } from '../../inventory/Items';
import { StateMachineData } from '../Types';
import { HeldItem } from './HeldItem';
import type { Player } from './Player';
import { SpearAction } from './SpearAction';
import { createSpearHit, spearHit } from './SpearHit';
import { FlightWorld, ThrownSpears } from './ThrownSpears';

/** Blows a thrust and a throw deal. */
export const THRUST_DAMAGE = 35;
export const THROW_DAMAGE = 60;
/** Metres round the tip that touch a creature. */
const TIP_REACH = 0.1;
/** m/s a spear leaves the hand at. */
const THROW_SPEED = 24;
/** Metres along the view the throw aims for. */
const AIM_DISTANCE = 20;
/** Metres right of and below the eye a throw starts. */
const THROW_RIGHT = 0.15;
const THROW_DOWN = 0.05;
/** Part of the spread the view wobbles by, and its two rates in cycles a second. */
const WOBBLE = 0.35;
const WOBBLE_RATE_A = 1.3;
const WOBBLE_RATE_B = 0.7;
/** Pixels across the aim ring while the aim holds steady. */
const AIM_RING_MIN = 10;
/** Seconds the thrust stops when it meets a body. */
const HIT_PAUSE = 0.07;
/** Radians a second a hit knocks the view down, and at most sideways. */
const KICK_PITCH = 1.1;
const KICK_YAW = 0.45;
/** Stiffness and damping of the spring that brings the view back after a kick. */
const KICK_STIFFNESS = 230;
const KICK_DAMPING = 16;

const TWO_PI = Math.PI * 2;
const _tip = new Vector3();
const _forward = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _start = new Vector3();
const _water = createWaterQuerySample();

/**
 * What the player holds and uses: the item in the selected quick slot, shown
 * in front of the camera, and the spear's thrust and throw. Selecting a slot
 * holds what it has, and selecting an empty slot or another item puts the
 * held item away. Using the held slot again puts it away too. A slot emptied
 * while held stays held, so the same item put back comes up again. The
 * assistant lowers it while it is open.
 */
export class PlayerTools {
  readonly spear = new SpearAction();
  private readonly hit = createSpearHit();
  /** Radians the view wobbles by, over where the player looks. */
  swayYaw = 0;
  swayPitch = 0;
  private models: ItemModels | null = null;
  private _held: HeldItem | null = null;
  private thrown: ThrownSpears | null = null;
  private armed = -1;
  /** The selected quick slot, as last seen. */
  private selected = -1;
  /** Put away by using its slot. */
  private stowed = true;
  /** The item the selected slot last held, kept while it is empty. */
  private slotId: string | null = null;
  /** The item armed last frame, to sound arming and disarming. */
  private lastArmed: ItemDef | null = null;
  private lastArmedSlot = -1;
  private readonly lastTip = new Vector3();
  private time = 0;
  private ray: Ray | null = null;
  private ringShown = -1;
  private hitPause = 0;
  private wobbleYaw = 0;
  private wobblePitch = 0;
  private kickYaw = 0;
  private kickPitch = 0;
  private kickYawSpeed = 0;
  private kickPitchSpeed = 0;

  constructor(private readonly player: Player) {}

  get held(): HeldItem | null {
    return this._held;
  }

  /** The quick slot held, or −1. */
  get armedSlot(): number {
    return this.armed;
  }

  /** m/s creatures see added to the player's speed. */
  get jolt(): number {
    return this.spear.jolt;
  }

  /** Spears in the air. */
  get flying(): number {
    return this.thrown?.count ?? 0;
  }

  mount(renderer: Renderer): void {
    this.models ??= new ItemModels(renderer);
    this._held ??= new HeldItem(this.models);
    this.thrown ??= new ThrownSpears(this.models);
    this.player.cameraController.camera.transform.addChild(this._held.rig);
    renderer.scene.addChild(this.thrown.root);
    this.stow();
  }

  unMount(): void {
    this.stow();
    this._held?.clear();
    this._held?.rig.removeFromParent();
    this.thrown?.clear();
    this.thrown?.root.removeFromParent();
    this.spear.cancel();
    this.player.hud?.setAim(null);
    this.ringShown = -1;
    this.hitPause = 0;
    this.swayYaw = this.swayPitch = 0;
    this.wobbleYaw = this.wobblePitch = 0;
    this.kickYaw = this.kickPitch = 0;
    this.kickYawSpeed = this.kickPitchSpeed = 0;
  }

  dispose(): void {
    this._held?.dispose();
    this.thrown?.dispose();
    this.models?.dispose();
    this._held = null;
    this.thrown = null;
    this.models = null;
  }

  /** Puts the held item away, or holds the selected slot's item again. */
  toggle(): void {
    this.stowed = !this.stowed;
    this.spear.cancel();
  }

  /** Puts the held item away, and takes the selection as it is now. */
  stow(): void {
    this.stowed = true;
    this.armed = -1;
    this.selected = this.player.items.selectedQuick;
    this.slotId = null;
    this.lastArmed = null;
    this.lastArmedSlot = -1;
    this.spear.cancel();
  }

  /** Hides the held item, as while the camera is away from the body. */
  setHidden(hidden: boolean): void {
    if (this._held) this._held.rig.visible = !hidden;
  }

  /** Jolts the view, `pitch` radians a second down and up to `yaw` either way. */
  kick(pitch: number, yaw: number): void {
    this.kickPitchSpeed -= pitch;
    this.kickYawSpeed += (Math.random() * 2 - 1) * yaw;
  }

  /**
   * The quick slot a taken stack of `id` should go to first: the selected
   * one, while it is empty and last held that item. −1 otherwise.
   */
  claim(id: string): number {
    const j = this.selected;
    if (j < 0 || this.slotId !== id || this.player.inventory.quick(j))
      return -1;
    return j;
  }

  update(delta: number): void {
    const held = this._held;
    if (!held) return;
    this.time += delta;
    const { player } = this;
    const { input } = player;
    const gripped = player.grip.held;
    if (gripped) this.stowed = true;
    const item = this.armedItem();
    this.soundArming(item);
    held.hold(item);
    held.away = player.assistantOpen || player.dead;

    const spear = this.spear;
    const canAct =
      item?.tool === 'spear' && held.ready && input.locked && !player.dead;
    const thrust = input.thrustRequested;
    input.thrustRequested = false;
    if (gripped && thrust && !player.dead) player.struggle();
    if (!canAct) spear.cancel();
    else if (thrust && spear.thrust()) {
      held.grip(this.lastTip);
      player.sounds?.items.thrust();
    }
    const paused = Math.min(this.hitPause, delta);
    this.hitPause -= paused;
    if (spear.update(delta - paused, canAct && input.aiming) && item)
      this.throw(item);

    held.action = spear.pose;
    held.actionWeight = spear.weight;
    const walk = player.movement.walk;
    held.update(
      delta,
      delta > 0 ? Math.hypot(walk.moveX, walk.moveZ) / delta : 0
    );
    if (spear.striking) this.strike();

    this.wobble(delta);
    this.settleKick(delta);
    this.swayYaw = this.wobbleYaw + this.kickYaw;
    this.swayPitch = this.wobblePitch + this.kickPitch;
    this.showAim();
    this.thrown?.update(delta, this.flightWorld);
  }

  // The selected slot's item while it can be held and is not put away. A
  // new selection takes it out.
  private armedItem(): ItemDef | null {
    const j = this.player.items.selectedQuick;
    if (j !== this.selected) {
      this.selected = j;
      this.stowed = false;
      this.slotId = null;
      this.spear.cancel();
    }
    const stack = this.player.inventory.quick(j);
    const item = stack ? itemDef(stack.id) : null;
    if (stack) this.slotId = item?.held ? stack.id : null;
    const held =
      item?.held && !this.stowed && !this.player.grip.held ? item : null;
    this.armed = held ? j : -1;
    return held;
  }

  // Sounds an item coming to hand or being put away. A slot emptied by
  // throwing its last item is silent.
  private soundArming(item: ItemDef | null): void {
    const slot = this.selected;
    if (item === this.lastArmed) {
      this.lastArmedSlot = slot;
      return;
    }
    const moved = slot !== this.lastArmedSlot;
    this.lastArmed = item;
    this.lastArmedSlot = slot;
    const sound = this.player.sounds?.items;
    if (item) sound?.equip();
    else if (moved || this.stowed || this.player.inventory.quick(slot))
      sound?.unequip();
  }

  // Tests the stroke of the tip since last frame, and hurts what it meets.
  private strike(): void {
    if (!this._held?.tip(_tip)) return;
    const last = this.lastTip;
    if (spearHit(gamePrey, last, _tip, TIP_REACH, this.hit) && this.hit.prey) {
      this.spear.struck = true;
      this.hitPause = HIT_PAUSE;
      this.player.sounds?.items.hit();
      this.kickPitchSpeed -= KICK_PITCH;
      this.kickYawSpeed += (Math.random() * 2 - 1) * KICK_YAW;
      const caught = this.hurt(this.hit.prey, this.hit.index, THRUST_DAMAGE);
      if (caught) this.player.items.keep(caught);
    }
    last.copy(_tip);
  }

  /** A blow to member `i` of `prey`. Gives its body's item when it dies and can be kept. */
  private hurt(prey: Prey, i: number, amount: number): ItemStack | null {
    const kind = prey.kind;
    if (!prey.damage(i, amount, this.player.source)) return null;
    const harvest = BODY_HARVESTS.get(kind);
    if (!harvest || !prey.take?.(i)) return null;
    return harvestStack(harvest);
  }

  // Throws one spear from the armed slot toward the centre of the screen,
  // strayed by the spread to a random point within it.
  private throw(item: ItemDef): void {
    const { player } = this;
    const inventory = player.inventory;
    if (!this.thrown || !inventory.takeOne(inventory.quickIndex(this.armed)))
      return;
    const camera = player.cameraController.camera.transform;
    const eye = camera.position;
    const turn = camera.quaternion;
    _forward.set(0, 0, -1).applyQuaternion(turn);
    _right.set(1, 0, 0).applyQuaternion(turn);
    _up.set(0, 1, 0).applyQuaternion(turn);
    const spread = this.spear.spread;
    const r = spread * Math.sqrt(Math.random());
    const a = Math.random() * TWO_PI;
    const sideways = Math.tan(r * Math.cos(a));
    const upward = Math.tan(r * Math.sin(a));
    _start.copy(eye);
    _start.addScaledVector(_right, THROW_RIGHT);
    _start.addScaledVector(_up, -THROW_DOWN);
    _tip.copy(_forward);
    _tip.addScaledVector(_right, sideways);
    _tip.addScaledVector(_up, upward);
    _tip.normalize().multiplyScalar(AIM_DISTANCE).add(eye).sub(_start);
    _tip.normalize();
    this.thrown.throw(
      item,
      _start.x,
      _start.y,
      _start.z,
      _tip.x * THROW_SPEED,
      _tip.y * THROW_SPEED,
      _tip.z * THROW_SPEED
    );
    this.player.sounds?.items.throw();
    this._held?.reraise();
  }

  // The view wanders with the spread of a long aim, and settles after.
  private wobble(delta: number): void {
    const spread = this.spear.spread * WOBBLE;
    const t = this.time * TWO_PI;
    const yaw = spread * Math.sin(t * WOBBLE_RATE_A);
    const pitch = spread * Math.sin(t * WOBBLE_RATE_B + 1);
    const ease = 1 - Math.exp(-delta / 0.1);
    this.wobbleYaw += (yaw - this.wobbleYaw) * ease;
    this.wobblePitch += (pitch - this.wobblePitch) * ease;
  }

  // Springs the view back from a hit's kick.
  private settleKick(delta: number): void {
    const dt = Math.min(delta, 1 / 30);
    this.kickPitchSpeed +=
      (-KICK_STIFFNESS * this.kickPitch - KICK_DAMPING * this.kickPitchSpeed) *
      dt;
    this.kickYawSpeed +=
      (-KICK_STIFFNESS * this.kickYaw - KICK_DAMPING * this.kickYawSpeed) * dt;
    this.kickPitch += this.kickPitchSpeed * dt;
    this.kickYaw += this.kickYawSpeed * dt;
  }

  // The ring the throw lands within, while the spear is drawn.
  private showAim(): void {
    const hud = this.player.hud;
    if (!hud) return;
    const state = this.spear.state;
    let size = -1;
    if (state === 'aim') {
      const camera = this.player.cameraController as PerspectiveCamera;
      const height = this.data?.renderer.canvas.clientHeight ?? 0;
      const half = Math.tan(((camera.fov ?? 50) * Math.PI) / 360);
      const across = (Math.tan(this.spear.spread) / half) * height;
      size = Math.round(Math.max(AIM_RING_MIN, across));
    }
    if (size === this.ringShown) return;
    this.ringShown = size;
    hud.setAim(size < 0 ? null : size);
  }

  private get data(): StateMachineData | undefined {
    return this.player.stateMachine?.data as StateMachineData | undefined;
  }

  private readonly flightWorld: FlightWorld = {
    ground: (x, z) => {
      const terrain = this.data?.renderer?.terrainRenderer;
      return terrain?.enabled ? terrain.sampleHeight(x, z) : null;
    },
    cast: (ax, ay, az, dx, dy, dz, length) => {
      const R = this.data?.gameManager?.RAPIER;
      const movement = this.player.movement;
      const world = movement.rapierWorld;
      if (!R || !world) return Infinity;
      const ray = (this.ray ??= new R.Ray(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: -1 }
      ));
      ray.origin.x = ax;
      ray.origin.y = ay;
      ray.origin.z = az;
      ray.dir.x = dx;
      ray.dir.y = dy;
      ray.dir.z = dz;
      const hit = world.castRay(
        ray,
        length,
        true,
        R.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        movement.capsuleBody
      );
      return hit ? hit.timeOfImpact : Infinity;
    },
    water: (x, z) => {
      const terrain = this.data?.renderer?.terrainRenderer;
      return terrain?.enabled &&
        terrain.waterQuery.sample(x, z, _water) &&
        _water.coverage > 0
        ? _water.surface
        : -Infinity;
    },
    land: (stack, x, y, z, yaw) => this.player.items.place(stack, x, y, z, yaw),
    stick: (stack, instance, centre, radius) =>
      this.player.items.stick(
        stack,
        instance.transform,
        instance.skinned,
        centre,
        radius
      ),
    strike: (prey, i) => {
      if (prey.position(i, _tip))
        this.player.sounds?.items.hitAt(_tip.x, _tip.y, _tip.z);
      return this.hurt(prey, i, THROW_DAMAGE);
    },
  };
}
