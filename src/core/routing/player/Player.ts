import { ICameraController, PerspectiveCamera } from 'rewild-renderer';
import { Level, Node } from 'rewild-routing';
import { PersonalAssistant } from '../../assistant/PersonalAssistant';
import { MouseRay } from '../../assistant/MouseRay';
import { createSkinnedArms } from '../../assistant/AssistantArms';
import { levelPortal } from '../../assistant/PortalTab';
import { audio, footstepsDef, voiceDef } from '../../audio/audio';
import { PlayerSounds } from '../../audio/PlayerSounds';
import { DamageSource } from '../../creatures/Health';
import { Prey, gamePrey } from '../../creatures/Prey';
import { Threat, gameThreats } from '../../creatures/Threats';
import { PARTICLE_EFFECTS } from '../../effects/ParticleEffects';
import { Inventory, ItemStack } from '../../inventory/Inventory';
import { WorldItem } from '../../inventory/WorldItems';
import { GameMessage } from '../../messages/GameMessage';
import { Asset3D } from '../Asset3D';
import { StateMachineData } from '../Types';
import { BodyTemperature } from './BodyTemperature';
import { Hud } from './Hud';
import { OXYGEN_FULL, Oxygen } from './Oxygen';
import { PlayerBleeding } from './PlayerBleeding';
import { PlayerFlashlight } from './PlayerFlashlight';
import { FollowTarget, PlayerFollow } from './PlayerFollow';
import { PlayerGrip } from './PlayerGrip';
import { PlayerInput, lockPointer } from './PlayerInput';
import { PlayerItems } from './PlayerItems';
import { PlayerMovement } from './PlayerMovement';
import { PlayerPrey } from './PlayerPrey';
import { PlayerTools } from './PlayerTools';
import { PlayerVitals } from './PlayerVitals';
import { STAMINA_FULL, Stamina } from './Stamina';

/** Oxygen each struggle against a hold uses. */
const STRUGGLE_OXYGEN = 1.5;
/** Radians a second a creature's blow jolts the view by, down and either way. */
const BLOW_KICK_PITCH = 2.5;
const BLOW_KICK_YAW = 1.5;
/** Radians a second a struggle jolts the view by, down and either way. */
const STRUGGLE_KICK_PITCH = 0.6;
const STRUGGLE_KICK_YAW = 0.8;
/** Metres above the feet a swimmer bleeds from. */
const BLEED_ABOVE_FEET = 0.5;

/**
 * The player in a running game. It joins the parts that each own one job:
 * input, movement, vitals, items and the flashlight. It owns the HUD, the
 * personal assistant, the sounds, and what the rest of the game asks of the
 * player.
 */
export class Player extends Node {
  /** The player in the running game, for the console. */
  static current: Player | null = null;

  cameraController: ICameraController;
  asset: Asset3D;
  // Movement reads the input and the vitals as it is made.
  readonly input = new PlayerInput(this);
  readonly vitals = new PlayerVitals();
  readonly movement = new PlayerMovement(this);
  readonly items = new PlayerItems(this);
  readonly tools = new PlayerTools(this);
  /** A creature's hold on the player. */
  readonly grip = new PlayerGrip();
  readonly bleeding = new PlayerBleeding();
  /** How creatures see the player as a threat. A thrust jolts it. */
  readonly threat: Threat = {
    fright: 1,
    jolt: 0,
    player: true,
    position: (out) => {
      if (!this.asset) return false;
      out.copy(this.asset.transform.position);
      return true;
    },
  };
  /** The player as something predators hunt and jellyfish sting. */
  readonly prey: Prey = new PlayerPrey(this);
  /** The player as the dealer of a blow. */
  readonly source: DamageSource = {
    kind: 'player',
    position: (out) => this.threat.position(out),
    prey: this.prey,
  };
  /** Flies where the camera looks, faster, with hunger and oxygen held. */
  godMode: boolean = false;
  /** The orbit camera round a creature, while following one. */
  readonly follow = new PlayerFollow(this);
  /** The messages sent to the player, oldest first. They last for one play session. */
  readonly messages: GameMessage[] = [];
  /** Called once when health reaches zero. */
  onDeath: (() => void) | null = null;
  private _hud: Hud | null = null;
  private _sounds: PlayerSounds | null = null;
  private _flashlight: PlayerFlashlight | null = null;
  private _assistant: PersonalAssistant | null = null;
  private _mouseRay: MouseRay | null = null;
  private _menuOpen = false;
  private _dead: boolean = false;
  // God mode and the look from before following began.
  private _followGodMode = false;
  private _followYaw: f32 = 0;
  private _followPitch: f32 = 0;

  setCamera(cameraController: ICameraController): void {
    this.cameraController = cameraController;
    this.asset = new Asset3D(cameraController.camera.transform);
  }

  get hud(): Hud | null {
    return this._hud;
  }

  get sounds(): PlayerSounds | null {
    return this._sounds;
  }

  get dead(): boolean {
    return this._dead;
  }

  /** What the player carries. It lasts for one play session. */
  get inventory(): Inventory {
    return this.items.inventory;
  }

  get hunger(): f32 {
    return this.vitals.hunger;
  }

  set hunger(value: f32) {
    this.vitals.hunger = value;
  }

  get health(): f32 {
    return this.vitals.health;
  }

  /** Lowering it counts as damage from the world. */
  set health(value: f32) {
    this.vitals.health = value;
  }

  get stamina(): Stamina {
    return this.vitals.stamina;
  }

  get oxygen(): Oxygen {
    return this.vitals.oxygen;
  }

  get bodyTemperature(): BodyTemperature {
    return this.vitals.body;
  }

  /** World height of the bottom of the player's body. */
  get feetY(): f32 {
    return this.movement.feetY;
  }

  /** Lowers health by `amount`, dealt by `source`. */
  damage(amount: number, source: DamageSource): void {
    if (this._dead) return;
    this.vitals.damage(amount, source);
    if (source.kind !== 'creature') return;
    this.tools.kick(BLOW_KICK_PITCH, BLOW_KICK_YAW);
    if (this.movement.water.swimming) this.bleed(1);
  }

  /** Struggles once against a hold, which uses some breath. */
  struggle(): void {
    if (!this.grip.held) return;
    const oxygen = this.vitals.oxygen;
    oxygen.value = Math.max(0, oxygen.value - STRUGGLE_OXYGEN);
    this.tools.kick(STRUGGLE_KICK_PITCH, STRUGGLE_KICK_YAW);
    this.grip.struggle();
  }

  /** Bleeds a cloud of `size` into the water at the player's body. */
  bleed(size: number): void {
    const particles = this.data?.renderer?.particles;
    const effect = PARTICLE_EFFECTS.blood;
    if (!particles || !effect || !this.asset) return;
    const { x, z } = this.asset.transform.position;
    particles.burst(effect, x, this.feetY + BLEED_ABOVE_FEET, z, size);
  }

  /** Moves the capsule's centre to (`x`, `y`, `z`) at rest. False before the capsule exists. */
  teleport(x: number, y: number, z: number): boolean {
    return this.movement.teleport(x, y, z);
  }

  /** Drops any slide and ground contact, e.g. after a teleport. */
  stopMotion(): void {
    this.movement.stopMotion();
  }

  requestLock(): void {
    if (this._dead) return;
    lockPointer();
  }

  /** True while the camera orbits a creature, with the player hidden. */
  get following(): boolean {
    return this.follow.active;
  }

  /**
   * Orbits the camera round the next creature or school not yet followed, in
   * god mode, hidden from every creature. Null when there is none.
   */
  followNext(): FollowTarget | null {
    if (this._dead) return null;
    const starting = !this.follow.active;
    const yaw = this.input.yaw;
    const pitch = this.input.pitch;
    const target = this.follow.next();
    if (!target || !starting) return target;
    this._followGodMode = this.godMode;
    this._followYaw = yaw;
    this._followPitch = pitch;
    this.godMode = true;
    this.input.release();
    this.closeAssistant(false);
    this.closeInventory(false);
    this.grip.letGo();
    this.tools.stow();
    this.tools.setHidden(true);
    if (this._flashlight) this._flashlight.on = false;
    gameThreats.remove(this.threat);
    gamePrey.remove(this.prey);
    this._fadeHud();
    return target;
  }

  /**
   * Stops following. In god mode, which `godMode` asks for whatever it was
   * before, the body flies on from the camera as it is. Otherwise the camera
   * goes back to the body, as it was before following.
   */
  stopFollowing(godMode = false): void {
    if (!this.follow.active) return;
    this.follow.stop();
    this.godMode = godMode || this._followGodMode;
    this.input.release();
    if (this.godMode) {
      const eye = this.cameraController.camera.transform.position;
      this.movement.placeEye(eye.x, eye.y, eye.z);
      this.syncLookFromCamera();
    } else {
      this.input.yaw = this._followYaw;
      this.input.pitch = this._followPitch;
    }
    this.tools.setHidden(false);
    if (this.mounted) {
      gameThreats.add(this.threat);
      gamePrey.add(this.prey);
    }
    this._fadeHud();
  }

  /** True while the personal assistant is open, so the mouse is free for it. */
  get assistantOpen(): boolean {
    return !!this._assistant?.isOpen;
  }

  /** True while the backpack is open. */
  get inventoryOpen(): boolean {
    return this.items.isOpen;
  }

  /** True while the assistant or the backpack has the mouse, so losing the lock opens no menu. */
  get mouseFree(): boolean {
    return this.assistantOpen || this.inventoryOpen;
  }

  /** Opens the personal assistant and frees the mouse to point at it. */
  openAssistant(): void {
    const assistant = this._assistant;
    const canvas = this.data?.renderer.canvas;
    if (!assistant || assistant.isOpen || this._dead || !canvas) return;
    const camera = this.cameraController as PerspectiveCamera;
    assistant.open(camera.fov, camera.aspect);
    this._fadeHud();
    if (document.pointerLockElement) document.exitPointerLock();
    this._mouseRay?.attach(canvas);
  }

  /**
   * Closes the personal assistant. With `relock`, it locks the mouse again.
   * Without it, the next click on the canvas locks it.
   */
  closeAssistant(relock = true): void {
    const assistant = this._assistant;
    if (!assistant?.isOpen) return;
    assistant.close();
    this._fadeHud();
    this._mouseRay?.detach();
    if (relock) this.requestLock();
  }

  /** Opens the backpack and frees the mouse. */
  openInventory(): void {
    this.items.open();
  }

  /** Closes the backpack. With `relock`, it locks the mouse again. */
  closeInventory(relock = true): void {
    this.items.close(relock);
  }

  /** Takes the stack out of the world and opens the backpack with it carried. */
  pickUp(item: WorldItem): void {
    this.items.pickUp(item);
  }

  /** Puts the stack on the ground in front of the player. False when its item has no model. */
  dropStack(stack: ItemStack): boolean {
    return this.items.drop(stack);
  }

  /** Uses one of the item in slot `i` of the inventory. */
  useItem(i: number): boolean {
    return this.items.use(i);
  }

  /** Empties the inventory, puts on the small pack and gives the starting items. */
  resetInventory(): void {
    this.items.reset();
  }

  /** Crouches or stands, on land and out of god mode. */
  toggleCrouch(): void {
    const movement = this.movement;
    if (!movement.water.swimming && !this.godMode)
      movement.crouching = !movement.crouching;
  }

  toggleFlashlight(): void {
    const flashlight = this._flashlight;
    if (!flashlight) return;
    flashlight.on = !flashlight.on;
    this._sounds?.flashlight();
  }

  /** Hides the HUD bars while a menu, game over or a loading screen shows. */
  setMenuOpen(open: boolean): void {
    this._menuOpen = open;
    this._fadeHud();
  }

  /** Sync internal yaw/pitch from the camera quaternion (e.g. after an external lookAt). */
  syncLookFromCamera(): void {
    this.input.lookFrom(this.cameraController.camera.transform.quaternion);
  }

  private get data(): StateMachineData | undefined {
    return this.stateMachine?.data as StateMachineData | undefined;
  }

  // The HUD bars fade out while the personal assistant or a menu shows, and
  // while following a creature.
  private _fadeHud(): void {
    if (!this._hud) return;
    this._hud.root.style.opacity =
      this._menuOpen || this.assistantOpen || this.following ? 0 : 1;
  }

  mount(): void {
    super.mount();
    Player.current = this;
    gameThreats.add(this.threat);
    gamePrey.add(this.prey);

    const data = this.data!;
    const renderer = data.renderer;
    this._hud ??= new Hud(renderer.ui);
    this._fadeHud();
    this.input.createLook(renderer.ui);
    this._assistant ??= new PersonalAssistant(
      this.messages,
      () =>
        levelPortal(
          this.stateMachine?.nodes.find(
            (node): node is Level => node instanceof Level
          ) ?? null
        ),
      // The click that pressed Close goes on to the canvas, and the canvas's
      // click handler locks the mouse. Locking here too would ask twice.
      () => this.closeAssistant(false),
      createSkinnedArms(renderer)
    );
    this._mouseRay ??= new MouseRay(renderer.ui.input, this.cameraController);
    this.cameraController.camera.transform.addChild(this._assistant.rig);
    this.items.mount(renderer);
    this.tools.mount(renderer);

    this.vitals.attach(this._hud);
    this.vitals.reset();
    this.grip.letGo();
    this.bleeding.reset();
    this._hud.reset();
    this._dead = false;
    this.input.release();
    this.cameraController.camera.transform.position.set(0, 0, -10);
    this.cameraController.camera.lookAt(0, 0, 0);
    this.syncLookFromCamera();
    this.movement.mount(data);

    this._sounds?.dispose();
    const scope = data.gameManager?.levelSound;
    this._sounds = scope
      ? new PlayerSounds(audio, scope, footstepsDef(), voiceDef())
      : null;

    this.input.attach(renderer.canvas);
    this._flashlight ??= new PlayerFlashlight();
    this._flashlight.mount(renderer.scene);
  }

  unMount(): void {
    this.stopFollowing();
    super.unMount();
    if (Player.current === this) Player.current = null;
    gameThreats.remove(this.threat);
    gamePrey.remove(this.prey);

    this.input.detach();
    this._mouseRay?.detach();
    this._assistant?.hide();
    this._assistant?.rig.removeFromParent();
    this.items.unMount();
    this.tools.unMount();
    this._fadeHud();
    this._flashlight?.unMount();
    this.movement.unMount();
    this._sounds?.dispose();
    this._sounds = null;
  }

  /** Takes the capsule and the character controller out of the physics world. */
  dispose(): void {
    super.dispose();
    this.items.dispose();
    this.tools.dispose();
    this.movement.dispose();
  }

  onUpdate(delta: f32, total: u32): void {
    const alive = !this._dead;
    const { input, movement, vitals } = this;
    const data = this.data;
    input.readGamepad(data?.gameManager, delta);
    input.easeLook(delta);
    if (this.follow.active) {
      this._updateFollow(delta);
      return;
    }
    this._assistant?.update(delta);
    this._hud?.update(delta);
    this.items.aim(delta);
    this.items.update(delta);
    movement.orient(delta, alive);

    const flying = movement.update(delta, alive);
    const live = !flying && movement.ground.spawnResolved && alive;
    if (live) {
      vitals.digest(delta);
      vitals.breathe(movement.water.cameraUnderWater, delta);
      const cloud = this.bleeding.update(
        delta,
        vitals.healthShare,
        movement.water.swimming
      );
      if (cloud > 0) this.bleed(cloud);
    }
    const sky = data?.renderer?.sky?.skyRenderer;
    if (!flying && sky) vitals.weather(sky, movement.water.swimming, delta);
    vitals.showBars();

    if (alive) this._updateSounds(delta);

    this.tools.update(delta);
    this.threat.jolt = this.tools.jolt;

    const eye = this.cameraController.camera.transform.position;
    this._flashlight?.place(eye.x, eye.y, eye.z, input.yaw, input.pitch);
    if (flying) return;

    input.aimPointer(
      data?.gameManager?.RAPIER,
      movement.rapierWorld,
      movement.capsuleBody,
      eye.x,
      eye.y,
      eye.z,
      alive
    );
    if (alive && vitals.dead) this._die(movement.hurtSpeed);
  }

  /** Plays the player's sounds for this frame's vitals and weather. */
  private _updateSounds(delta: f32): void {
    const sounds = this._sounds;
    if (!sounds) return;
    const { vitals } = this;
    const sky = this.data?.renderer?.sky?.skyRenderer;
    const s = sounds.state;
    s.wetness = sky?.rainWetness.soak ?? 0;
    s.windiness = sky?.wind.vec[2] ?? 0;
    s.stamina = vitals.stamina.value / STAMINA_FULL;
    s.bodyTemperature = vitals.body.value;
    s.oxygen = vitals.oxygen.value / OXYGEN_FULL;
    s.health = vitals.health;
    s.hunger = vitals.hunger;
    s.drowning = vitals.oxygen.drowning;
    s.held = this.grip.held;
    sounds.update(delta);
  }

  // The camera orbits the followed creature while the body waits where it
  // was. Once the creature is gone it follows the next, or comes back.
  private _updateFollow(delta: f32): void {
    const renderer = this.data?.renderer?.terrainRenderer;
    const terrain = renderer?.enabled ? renderer : null;
    if (
      !this.follow.update(delta, terrain) &&
      (!this.follow.next() || !this.follow.update(delta, terrain))
    ) {
      this.stopFollowing();
      return;
    }
    const eye = this.cameraController.camera.transform.position;
    this.movement.watch(eye.x, eye.y, eye.z, terrain);
    this.vitals.oxygen.reset();
    this._updateSounds(delta);
  }

  /** Kills the player, the head already falling at `speed` metres a second. */
  private _die(speed: f32): void {
    this._dead = true;
    this.grip.letGo();
    this.movement.collapse(speed);
    this._sounds?.die();
    this.input.release();
    this.closeAssistant(false);
    this.closeInventory(false);
    this.onDeath?.();
  }
}
