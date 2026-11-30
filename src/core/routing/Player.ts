import {
  gustField,
  gustShare,
  ICameraController,
  PerspectiveCamera,
  WaterQuery,
  createWaterQuerySample,
} from 'rewild-renderer';
import type { WaterLens } from 'rewild-renderer/lib/renderers/water/WaterLens';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import { Level, Node } from 'rewild-routing';
import { Threat, gameThreats } from '../creatures/Threats';
import { DamageSource, Health, WORLD_DAMAGE } from '../creatures/Health';
import { PLAYER_PREY, Prey, gamePrey } from '../creatures/Prey';
import { Asset3D } from './Asset3D';
import { PersonalAssistant } from '../assistant/PersonalAssistant';
import { MouseRay } from '../assistant/MouseRay';
import { createSkinnedArms } from '../assistant/AssistantArms';
import { levelPortal } from '../assistant/PortalTab';
import { StateMachineData } from './Types';
import { Raycaster } from 'node_modules/rewild-renderer/lib/core/Raycaster';
import { SpotLight } from 'node_modules/rewild-renderer/lib/core/lights/SpotLight';
import {
  World,
  RigidBody,
  ColliderDesc,
  KinematicCharacterController,
  RigidBodyDesc,
  Vector3 as RapierVector3,
  Collider,
  Ray,
} from '@dimforge/rapier3d-compat';
import { RigidBodyBehaviour } from './behaviours/RigidBodyBehaviour';
import { UILookPointer } from 'rewild-gpu-ui';
import { Hud } from './Hud';
import {
  clamp,
  Color,
  Euler,
  EulerRotationOrder,
  Vector3,
} from 'node_modules/rewild-common';
import {
  BED_CLEARANCE,
  SWIM_EYE_ABOVE,
  deadFloatStep,
  SWIM_SPEED_SHARE,
  holdHeight,
  isSwimming,
  keepsSwimming,
  swimStep,
  wadeSpeedShare,
  waterDrag,
} from './utils/Swimming';
import {
  easeGustPush,
  gustPushSpeed,
  headwindSpeedShare,
} from './utils/Headwind';
import { rainShare } from 'rewild-renderer/lib/renderers/sky/RainWetness';
import {
  FALL_HURT_FROM,
  GroundSlide,
  MAX_SLOPE_CLIMB,
  fallDamage,
  impactDamage,
  slideDamage,
} from './utils/Sliding';
import { STAMINA_FULL, Stamina } from './utils/Stamina';
import { fallStep, freefallShare } from './utils/Freefall';
import { OXYGEN_FULL, Oxygen } from './utils/Oxygen';
import { BodyTemperature } from './utils/BodyTemperature';
import {
  COLLAPSE_ROLL,
  LYING_EYE_ABOVE_FEET,
  collapseRoll,
  collapseShare,
  collapseTime,
  easeEye,
  floatNod,
  floatRock,
} from './utils/Posture';
import { audio, footstepsDef, voiceDef } from '../audio/audio';
import { GamepadButton } from '../input/Gamepad';
import { PlayerSounds } from '../audio/PlayerSounds';

const _euler = new Euler(0, 0, 0, EulerRotationOrder.YXZ);
const _PI_HALF = Math.PI / 2 - 0.01;
const _MOUSE_SENSITIVITY = 0.002;
// Radians a second with the right stick pushed all the way.
const _PAD_LOOK_SPEED = 3.0;
const _LOOK_SPIKE_MIN = 250;
const _LOOK_SPIKE_RATIO = 8;

/** Locks with raw mouse input where supported, falling back to a plain lock. */
function lockPointer(): void {
  const body = document.body;
  try {
    const pending = body.requestPointerLock({ unadjustedMovement: true });
    if (pending) pending.catch(() => body.requestPointerLock());
  } catch {
    body.requestPointerLock();
  }
}
// Per dt (two seconds' worth of delta): walking is 3 m/s.
const _MOVE_SPEED: f32 = 1.5;
const _RUN_MULTIPLIER: f32 = 4.0;
// Sprint speed falls with stamina from the run to the jog.
const _JOG_MULTIPLIER: f32 = 1.8;
const _SWIM_JOG_MULTIPLIER: f32 = 1.3;
// How much faster than walking a player in god mode flies.
const GOD_SPEED_SHARE: f32 = 3.0;
const _SWIM_RUN_MULTIPLIER: f32 = 2.5;
const _CROUCH_SPEED_MULTIPLIER: f32 = 0.5;
// The body is 1.78 m tall; eye heights are over the capsule centre (0.89 m up).
const _STANDING_EYE_HEIGHT: f32 = 0.77;
const _CROUCH_EYE_HEIGHT: f32 = 0.11;
// Flashlight hangs below the camera eye line (chest/hip level) to create natural shadow offset.
const _FLASHLIGHT_BODY_DROP: f32 = 0.5;
const _DEG2RAD = Math.PI / 180;
const _CAPSULE_HALF_HEIGHT: f32 = 0.59;
const _CAPSULE_RADIUS: f32 = 0.3;
// Distance from the capsule's centre to its base.
const _CAPSULE_HALF_EXTENT: f32 = _CAPSULE_HALF_HEIGHT + _CAPSULE_RADIUS;
// A swimmer's capsule is half as long, so they can dive close to the bed.
const _SWIM_HALF_HEIGHT: f32 = 0.15;
const _SWIM_HALF_EXTENT: f32 = _SWIM_HALF_HEIGHT + _CAPSULE_RADIUS;
// How far the capsule centre moves up as the swimmer's capsule shrinks to it.
const _SWIM_CENTRE_SHIFT: f32 = _CAPSULE_HALF_EXTENT - _SWIM_HALF_EXTENT;
// A swimmer's eye over their capsule centre: as far above its top as standing.
const _SWIM_EYE_HEIGHT: f32 = _STANDING_EYE_HEIGHT - _SWIM_CENTRE_SHIFT;
const _SWIM_EYE_ABOVE_FEET: f32 = _SWIM_HALF_EXTENT + _SWIM_EYE_HEIGHT;
// Metres the feet keep above the bed as a swimmer stands up.
const _STAND_BED_CLEARANCE: f32 = 0.02;
// The standing eye's height above the feet; water depths are measured by it.
const _EYE_ABOVE_FEET: f32 = _CAPSULE_HALF_EXTENT + _STANDING_EYE_HEIGHT;
// The eye's height over the capsule centre once a body lies on the ground.
const _LYING_EYE: f32 = LYING_EYE_ABOVE_FEET - _CAPSULE_HALF_EXTENT;
// verticalVelocity times this is metres a second.
const _VELOCITY_TO_SPEED: f32 = 2;
// Where the capsule centre goes when spawning onto a known ground height: just
// clear of the surface, so the character controller settles the last fraction
// instead of starting interpenetrated.
const _SPAWN_GROUND_CLEARANCE: f32 = _CAPSULE_HALF_EXTENT + 0.6;
// Metres the ground ray reaches below the player before they first land.
const _GROUND_RAY_REACH: f32 = 2000;
// Collision groups of terrain colliders.
const _TERRAIN_GROUPS = (1 << 16) | 1;
// Metres above the generated ground a falling player holds while no ground
// collider is built beneath them yet.
const _GROUND_HOLD_ABOVE: f32 = 20;
// Lowest the capsule centre may sit when no ground height is known — keeps its
// base on y=0 rather than below it.
const _MIN_CAPSULE_Y: f32 = _CAPSULE_HALF_EXTENT;
// Downward nudge applied while grounded; Rapier only snaps a movement that
// already points down.
const _GROUND_STICK: f32 = 0.001;
// Hunger empties over ten minutes; once it has, starvation drains health over one.
const _HUNGER_DRAIN_PER_SEC: f32 = 100 / 600;
const _STARVATION_DAMAGE_PER_SEC: f32 = 100 / 60;
// Health refills over three and a half minutes, from twenty seconds after the last hurt.
const _HEALTH_REGEN_PER_SEC: f32 = 50 / 210;
const _HEALTH_REGEN_AFTER: f32 = 20;
// Reused so the per-frame update allocates nothing.
const _spawnTranslation = { x: 0, y: 0, z: 0 };
const _resizeTranslation = { x: 0, y: 0, z: 0 };
const _lookOrigin = { x: 0, y: 0, z: 0 };
const _lookDirection = { x: 0, y: 0, z: -1 };

/** The player as prey: its body runs from the feet up to the eye. */
class PlayerPrey implements Prey {
  readonly kind = PLAYER_PREY;

  constructor(private readonly player: Player) {}

  get count(): number {
    return this.player.asset && !this.player.dead ? 1 : 0;
  }

  position(_i: number, out: Vector3): boolean {
    if (!this.count) return false;
    out.copy(this.player.asset.transform.position);
    return true;
  }

  distance(_i: number, x: number, y: number, z: number): number {
    const { player } = this;
    const eye = player.asset.transform.position;
    const bottom = Math.min(player.feetY + _CAPSULE_RADIUS, eye.y);
    const dy = y < bottom ? bottom - y : y > eye.y ? y - eye.y : 0;
    return Math.max(0, Math.hypot(eye.x - x, dy, eye.z - z) - _CAPSULE_RADIUS);
  }

  centre(out: Vector3): boolean {
    return this.position(0, out);
  }

  damage(_i: number, amount: number, source: DamageSource): boolean {
    this.player.damage(amount, source);
    return this.player.dead || this.player.health <= 0;
  }
}

export class Player extends Node {
  /** The player in the running game, for the console. */
  static current: Player | null = null;

  cameraController: ICameraController;
  asset: Asset3D;
  private _hunger: f32;
  private readonly _health = new Health(100);
  raycaster: Raycaster;
  rapierWorld: World;
  characterController: KinematicCharacterController;
  capsuleBody: RigidBody;
  collider: Collider;
  verticalVelocity: f32 = 0.0;
  /** Whether the player stands on ground gentle enough to jump from. */
  grounded: boolean = false;
  // Whether the capsule rests on any ground, however steep.
  private _onGround: boolean = false;
  private _groundRay: Ray | null = null;
  private _slide = new GroundSlide();
  // How slippery the ground underfoot is, 0..1.
  private _slip: f32 = 0;
  // Set once the level's rigid bodies have been released — the world is as
  // ready as it is going to get.
  terrainLoaded: boolean = false;
  // Set once there is collidable ground beneath the player. Gravity stays off
  // until then so nobody falls through terrain whose collider hasn't been built.
  hasGround: boolean = false;
  // Set once the player has been placed somewhere valid — by a PlayerStart, or
  // by the terrain-surface fallback for levels that have no PlayerStart.
  spawnResolved: boolean = false;
  /** Whether the player is swimming rather than standing. */
  swimming: boolean = false;
  /** World height of the bottom of the player's body. */
  feetY: f32 = 0;
  /** Metres of water over the player's feet, waves included. */
  immersion: f32 = 0;
  /** How creatures see the player as a threat. */
  readonly threat: Threat = {
    fright: 1,
    position: (out) => {
      if (!this.asset) return false;
      out.copy(this.asset.transform.position);
      return true;
    },
  };
  /** The player as the dealer of a blow. */
  readonly source: DamageSource = {
    kind: 'player',
    position: (out) => this.threat.position(out),
  };
  /** The player as something predators hunt and jellyfish sting. */
  readonly prey: Prey = new PlayerPrey(this);
  /** Whether the camera's eye is below the water's surface. */
  cameraUnderWater: boolean = false;
  /** Flies where the camera looks, faster, with hunger and oxygen held. */
  godMode: boolean = false;
  private _flyMove = new RapierVector3(0, 0, 0);
  private _sounds: PlayerSounds | null = null;
  private _water = createWaterQuerySample();
  // World height a submerged swimmer holds their eye at; NaN while floating.
  private _swimHold: f32 = NaN;
  private _waterProbe = -1;
  private _waterQuery: WaterQuery | null = null;
  private _waterLens: WaterLens | null = null;
  // Metres a second the wind's gusts shove the player downwind.
  private _gustPush: f32 = 0;
  private _hud: Hud | null = null;
  private _menuOpen = false;
  // The look-at pointer, for the buttons of world panels.
  private _look: UILookPointer | null = null;
  private _lookRay: Ray | null = null;
  private _assistant: PersonalAssistant | null = null;
  private _mouseRay: MouseRay | null = null;
  private _stamina = new Stamina();
  private _oxygen = new Oxygen();
  private _body = new BodyTemperature();
  /** Called once when health reaches zero. */
  onDeath: (() => void) | null = null;
  private _dead: boolean = false;
  // Seconds since the body began to collapse.
  private _sinceDeath: f32 = 0;
  // Seconds the head takes to reach the ground, and how fast it started down.
  private _collapseTime: f32 = 0;
  private _collapseSpeed: f32 = 0;
  // The eye's height over the capsule centre as the body began to fall.
  private _deathEye: f32 = 0;
  // Radians the head rolls as the body falls, signed for the side it falls to.
  private _deathRoll: f32 = 0;
  // The camera's height over the capsule centre, easing to the posture's eye.
  private _eye: f32 = _STANDING_EYE_HEIGHT;

  // Pointer-lock / mouse-look state
  private _yaw: f32 = 0;
  private _pitch: f32 = 0;
  private _lastLookDelta: f32 = 0;
  private _movingForward = false;
  private _movingBackward = false;
  private _movingLeft = false;
  private _movingRight = false;
  private _sprinting = false;
  // Held keys: C dives and Space rises while swimming.
  private _downHeld = false;
  private _upHeld = false;
  // The gamepad's share of this frame's input. The keys add to it.
  private _padMoveX: f32 = 0;
  private _padMoveY: f32 = 0;
  private _padSprint = false;
  private _padDown = false;
  private _padUp = false;
  jumpRequested: boolean = false;
  private _isLocked = false;
  private _canvas: HTMLCanvasElement | null = null;

  private _flashlight: SpotLight | null = null;
  private _flashlightOn: boolean = false;
  private _crouching: boolean = false;
  // Modelled on a 1000-lumen LED torch: ~5,000 cd peak, ANSI throw 141m — the
  // distance at which it lights a surface as brightly as a full moon (moon key
  // light intensity 18). Intensity is set so the beam meets that at 141m under
  // its own decay: 18 * 141^1.2 ≈ 6800.
  //
  // Decay is below inverse-square because exposure is fixed: real 1/d² spans
  // too many stops between 5m and 100m for one exposure to show both, and
  // without eye adaptation the near ground blows out while the far end vanishes.
  private static readonly _FLASHLIGHT_INTENSITY: f32 = 5800;
  private static readonly _FLASHLIGHT_DECAY: f32 = 1.2;
  // Window stays near 1 through the 141m throw and reaches zero at range.
  private static readonly _FLASHLIGHT_RANGE: f32 = 400;

  private _onMouseMove: (e: MouseEvent) => void;
  private _onMouseDown: (e: MouseEvent) => void;
  private _onMouseUp: (e: MouseEvent) => void;
  private _onKeyDown: (e: KeyboardEvent) => void;
  private _onKeyUp: (e: KeyboardEvent) => void;
  private _onPointerlockChange: () => void;
  private _onCanvasClick: () => void;

  constructor(name: string, autoDispose: boolean = false) {
    super(name, autoDispose);
    this._hunger = 100.0;
    this.raycaster = new Raycaster();

    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onPointerlockChange = this._handlePointerlockChange.bind(this);
    this._onCanvasClick = this._handleCanvasClick.bind(this);
  }

  setCamera(cameraController: ICameraController): void {
    this.cameraController = cameraController;
    this.asset = new Asset3D(cameraController.camera.transform);
  }

  requestLock() {
    if (this._dead) return;
    lockPointer();
  }

  /** True while the personal assistant is open, so the mouse is free for it. */
  get assistantOpen(): boolean {
    return !!this._assistant?.isOpen;
  }

  /** Opens the personal assistant and frees the mouse to point at it. */
  openAssistant(): void {
    const assistant = this._assistant;
    if (!assistant || assistant.isOpen || this._dead || !this._canvas) return;
    const camera = this.cameraController as PerspectiveCamera;
    assistant.open(camera.fov, camera.aspect);
    this._fadeHud();
    if (document.pointerLockElement) document.exitPointerLock();
    this._mouseRay?.attach(this._canvas);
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

  /** Hides the HUD bars while a menu, game over or a loading screen shows. */
  setMenuOpen(open: boolean): void {
    this._menuOpen = open;
    this._fadeHud();
  }

  // The HUD bars fade out while the personal assistant or a menu shows.
  private _fadeHud(): void {
    if (!this._hud) return;
    this._hud.root.style.opacity = this._menuOpen || this.assistantOpen ? 0 : 1;
  }

  /** Sync internal yaw/pitch from the camera quaternion (e.g. after an external lookAt). */
  syncLookFromCamera() {
    _euler.setFromQuaternion(this.cameraController.camera.transform.quaternion);
    this._yaw = _euler.y;
    this._pitch = _euler.x;
  }

  mount(): void {
    super.mount();
    Player.current = this;
    gameThreats.add(this.threat);
    gamePrey.add(this.prey);

    const stateData = this.stateMachine?.data as StateMachineData;

    if (!this._hud) this._hud = new Hud(stateData.renderer.ui);
    this._fadeHud();
    this._look ??= new UILookPointer(stateData.renderer.ui);
    this._assistant ??= new PersonalAssistant(
      () =>
        levelPortal(
          this.stateMachine?.nodes.find(
            (node): node is Level => node instanceof Level
          ) ?? null
        ),
      // The click that pressed Close goes on to the canvas, and the canvas's
      // click handler locks the mouse. Locking here too would ask twice.
      () => this.closeAssistant(false),
      createSkinnedArms(stateData.renderer)
    );
    this._mouseRay ??= new MouseRay(
      stateData.renderer.ui.input,
      this.cameraController
    );
    this.cameraController.camera.transform.addChild(this._assistant.rig);

    this.hunger = 100.0;
    this._health.reset();
    this._health.sinceHurt = 0;
    this._showHealth();
    this._stamina.reset();
    this._oxygen.reset();
    this._body.reset();
    this._hud?.reset();
    this._dead = false;
    this._sinceDeath = 0;
    this._eye = _STANDING_EYE_HEIGHT;
    this._crouching = false;
    this._releaseInput();
    this.cameraController.camera.transform.position.set(0, 0, -10);
    this.cameraController.camera.lookAt(0, 0, 0);
    this.syncLookFromCamera();

    // A remount is a fresh game: re-run spawn placement and re-arm the ground
    // gate rather than inheriting the previous session's state.
    this.terrainLoaded = false;
    this.hasGround = false;
    this.spawnResolved = false;
    this.grounded = false;
    this.verticalVelocity = 0.0;
    this.stopMotion();
    this.swimming = false;
    this.collider?.setHalfHeight(_CAPSULE_HALF_HEIGHT);
    this._swimHold = NaN;
    this.immersion = 0;
    this.cameraUnderWater = false;
    this._waterQuery = stateData.renderer.terrainRenderer.waterQuery;
    this._waterLens = stateData.renderer.terrainRenderer.waterLens;
    this._sounds?.dispose();
    const scope = stateData.gameManager?.levelSound;
    this._sounds = scope
      ? new PlayerSounds(audio, scope, footstepsDef(), voiceDef())
      : null;
    if (this._waterProbe < 0)
      this._waterProbe = this._waterQuery.acquireProbe();

    this._canvas = stateData.renderer.canvas;
    // The lock may already be held: GameManager requests it before the first
    // OnLoop mounts this node, so the change event has fired without us.
    this._isLocked = !!document.pointerLockElement;
    document.addEventListener('mousemove', this._onMouseMove);
    document.addEventListener('mousedown', this._onMouseDown);
    document.addEventListener('mouseup', this._onMouseUp);
    document.addEventListener('pointerlockchange', this._onPointerlockChange);
    document.addEventListener('keydown', this._onKeyDown);
    document.addEventListener('keyup', this._onKeyUp);
    this._canvas.addEventListener('click', this._onCanvasClick);

    if (!this._flashlight) {
      const flash = new SpotLight(
        new Color(1, 0.95, 0.85),
        Player._FLASHLIGHT_INTENSITY
      );
      flash.range = Player._FLASHLIGHT_RANGE;
      flash.decay = Player._FLASHLIGHT_DECAY;
      // ~10° hotspot fading into a ~40° spill, typical of a reflector torch.
      flash.innerAngle = 5 * _DEG2RAD;
      flash.outerAngle = 20 * _DEG2RAD;
      flash.castShadow = true;
      this._flashlight = flash;
    }
    this._flashlightOn = false;
    this._flashlight.intensity = 0.0;
    stateData.renderer.scene.addChild(this._flashlight.transform);

    if (!this.characterController) {
      this.rapierWorld = stateData.gameManager.physicsWorld;

      const camPos = this.cameraController.camera.transform.position;
      const rigidBodyDesc =
        RigidBodyDesc.kinematicPositionBased().setTranslation(
          camPos.x,
          Math.max(camPos.y - _STANDING_EYE_HEIGHT, _MIN_CAPSULE_Y),
          camPos.z
        );

      this.capsuleBody = this.rapierWorld.createRigidBody(rigidBodyDesc);

      const capsuleDesc = ColliderDesc.capsule(
        _CAPSULE_HALF_HEIGHT,
        _CAPSULE_RADIUS
      );
      this.collider = this.rapierWorld.createCollider(
        capsuleDesc,
        this.capsuleBody
      );

      let offset = 0.01;
      this.characterController =
        this.rapierWorld.createCharacterController(offset);

      this.characterController.setApplyImpulsesToDynamicBodies(true);
      this.characterController.setCharacterMass(80.0);
      this.characterController.setMaxSlopeClimbAngle(MAX_SLOPE_CLIMB);
    } else {
      const camPos = this.cameraController.camera.transform.position;
      this.capsuleBody.setTranslation(
        {
          x: camPos.x,
          y: Math.max(camPos.y - _STANDING_EYE_HEIGHT, _MIN_CAPSULE_Y),
          z: camPos.z,
        },
        true
      );
    }
  }

  get hunger(): f32 {
    return this._hunger;
  }

  set hunger(value: f32) {
    this._hunger = clamp(value, 0.0, 100.0);
    if (this._hud) this._hud.hungerValue = this._hunger / 100.0;
  }

  get stamina(): Stamina {
    return this._stamina;
  }

  get oxygen(): Oxygen {
    return this._oxygen;
  }

  get bodyTemperature(): BodyTemperature {
    return this._body;
  }

  get dead(): boolean {
    return this._dead;
  }

  get health(): f32 {
    return this._health.value;
  }

  /** Lowering it counts as damage from the world. */
  set health(value: f32) {
    const health = this._health;
    if (value < health.value) health.damage(health.value - value, WORLD_DAMAGE);
    else health.heal(value - health.value);
    this._showHealth();
  }

  /** Lowers health by `amount`, dealt by `source`. */
  damage(amount: number, source: DamageSource): void {
    if (this._dead) return;
    this._health.damage(amount, source);
    this._showHealth();
  }

  private _showHealth(): void {
    if (this._hud) this._hud.healthValue = this._health.share;
  }

  // Gives the HUD the stamina, oxygen and body temperature.
  private _showBars(): void {
    const hud = this._hud;
    if (!hud) return;
    hud.staminaValue = this._stamina.value / STAMINA_FULL;
    hud.oxygenValue = this._oxygen.value / OXYGEN_FULL;
    hud.temperature = this._body.value;
  }

  unMount(): void {
    super.unMount();
    if (Player.current === this) Player.current = null;
    gameThreats.remove(this.threat);
    gamePrey.remove(this.prey);

    document.removeEventListener('mousemove', this._onMouseMove);
    document.removeEventListener('mousedown', this._onMouseDown);
    document.removeEventListener('mouseup', this._onMouseUp);
    this._look?.stop();
    this._mouseRay?.detach();
    this._assistant?.hide();
    this._assistant?.rig.removeFromParent();
    this._fadeHud();
    document.removeEventListener(
      'pointerlockchange',
      this._onPointerlockChange
    );
    document.removeEventListener('keydown', this._onKeyDown);
    document.removeEventListener('keyup', this._onKeyUp);
    this._canvas?.removeEventListener('click', this._onCanvasClick);
    this._canvas = null;

    if (this._flashlight) {
      this._flashlight.transform.removeFromParent();
    }

    this._waterQuery?.releaseProbe(this._waterProbe);
    this._waterProbe = -1;
    this._waterQuery = null;
    this._calmFall();
    this._waterLens = null;

    this._sounds?.dispose();
    this._sounds = null;
  }

  /** Takes the capsule and the character controller out of the physics world. */
  dispose(): void {
    super.dispose();
    if (!this.rapierWorld) return;
    if (this.characterController)
      this.rapierWorld.removeCharacterController(this.characterController);
    if (this.capsuleBody) this.rapierWorld.removeRigidBody(this.capsuleBody);
  }

  /**
   * Shrinks the capsule to the swimmer's as they start to swim, keeping its
   * top and the eye where they are, and grows it back as they stand, reaching
   * down as far as the bed under `feet` allows so the eye rises no more than
   * it must.
   */
  private _resizeForSwimming(
    swimming: boolean,
    feet: number,
    bed: number
  ): void {
    const p = this.capsuleBody.translation();
    let shift = _SWIM_CENTRE_SHIFT;
    if (!swimming) {
      const room = feet - (bed + _STAND_BED_CLEARANCE);
      shift -= Math.min(2 * _SWIM_CENTRE_SHIFT, Math.max(0, room));
    }
    this.collider.setHalfHeight(
      swimming ? _SWIM_HALF_HEIGHT : _CAPSULE_HALF_HEIGHT
    );
    _resizeTranslation.x = p.x;
    _resizeTranslation.y = p.y + shift;
    this._eye -= shift;
    this._deathEye -= shift;
    _resizeTranslation.z = p.z;
    this.capsuleBody.setTranslation(_resizeTranslation, true);
  }

  /** Whether a terrain collider lies anywhere below the capsule. */
  private _groundBelow(R: StateMachineData['gameManager']['RAPIER']): boolean {
    const pos = this.capsuleBody.translation();
    const ray = (this._groundRay ??= new R.Ray(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: -1, z: 0 }
    ));
    ray.origin.x = pos.x;
    ray.origin.y = pos.y + 2;
    ray.origin.z = pos.z;
    return (
      this.rapierWorld.castRay(
        ray,
        _GROUND_RAY_REACH,
        true,
        R.QueryFilterFlags.EXCLUDE_DYNAMIC | R.QueryFilterFlags.EXCLUDE_SENSORS,
        _TERRAIN_GROUPS,
        undefined,
        this.capsuleBody
      ) !== null
    );
  }

  /**
   * Whether the player is high enough to fall before the ground's collider is
   * needed. High up no chunk streams in beneath until the player has fallen to
   * it; near the generated ground the player holds until its collider is
   * built. The generated ground ignores edits and reads the sea's surface.
   */
  private _farAboveGround(terrain: TerrainRenderer): boolean {
    const pos = this.capsuleBody.translation();
    return (
      pos.y - terrain.generatedGroundHeight(pos.x, pos.z) > _GROUND_HOLD_ABOVE
    );
  }

  /** Clears the falling blur from the lens. */
  private _calmFall(): void {
    if (this._waterLens) this._waterLens.freefall = 0;
  }

  /** Drops any slide and ground contact, e.g. after a teleport. */
  stopMotion(): void {
    this._onGround = false;
    this._slide.reset();
  }

  /** Kills the player, the head already falling at `speed` metres a second. */
  private _die(speed: f32): void {
    this._dead = true;
    this._calmFall();
    this._sounds?.die();
    this._sinceDeath = 0;
    this._deathEye = this._eye;
    this._collapseSpeed = speed;
    this._collapseTime = collapseTime(this._eye - _LYING_EYE, speed);
    this._deathRoll = (Math.random() < 0.5 ? -1 : 1) * COLLAPSE_ROLL;
    this._releaseInput();
    this.closeAssistant(false);
    this.onDeath?.();
  }

  /** Lets go of every held key, as if each were released. */
  private _releaseInput(): void {
    this._movingForward = false;
    this._movingBackward = false;
    this._movingLeft = false;
    this._movingRight = false;
    this._sprinting = false;
    this._downHeld = false;
    this._upHeld = false;
    this.jumpRequested = false;
  }

  // The level's rigid bodies start disabled so props don't sink through
  // terrain whose colliders haven't been built yet; this releases them once the
  // world is settled (or once we know no terrain is coming).
  private enableAssetBodies(): void {
    this.stateMachine?.getAllAssets().forEach((asset) => {
      const asset3D = asset as Asset3D;
      asset3D.behaviours.forEach((behaviour) => {
        if (behaviour.name !== 'rigid-body') return;
        const rbBehaviour = behaviour as RigidBodyBehaviour;
        rbBehaviour.rb.setEnabled(true);
      });
    });
  }

  onUpdate(delta: f32, total: u32): void {
    const alive = !this._dead;
    this._readGamepad(delta);
    this._assistant?.update(delta);
    this._hud?.update(delta);

    // Mouse look; a dying body levels its gaze and rolls onto its side.
    let pitch = this._pitch;
    let roll: f32 = 0;
    if (!alive) {
      this._sinceDeath += delta;
      const share = collapseRoll(this._sinceDeath, this._collapseTime);
      pitch *= 1 - share;
      roll = this._deathRoll * share;
      if (this.swimming) {
        pitch += floatNod(this._sinceDeath) * share;
        roll += floatRock(this._sinceDeath) * share;
      }
    }
    _euler.set(pitch, this._yaw, roll, EulerRotationOrder.YXZ);
    this.cameraController.camera.transform.quaternion.setFromEuler(
      _euler,
      true
    );

    const stateData = this.stateMachine?.data as StateMachineData;
    const R = stateData?.gameManager?.RAPIER;
    const terrainRenderer = stateData?.renderer?.terrainRenderer;
    const hasTerrain = terrainRenderer ? terrainRenderer.enabled : false;

    // A level with no PlayerStart (or no level at all) leaves the player at the
    // origin, which is buried anywhere the terrain rises above y=0. Drop them
    // onto the surface instead. The height comes straight from the heightfield
    // rather than the ground ray below, so it resolves at any altitude — the
    // ray only reaches 100 units and finds nothing when spawning underground.
    // Chunks stream in asynchronously, so this retries until one has heights.
    if (!this.spawnResolved && hasTerrain && this.capsuleBody) {
      const spawnPos = this.capsuleBody.translation();
      const groundY = terrainRenderer!.sampleHeight(spawnPos.x, spawnPos.z);

      if (groundY !== null) {
        _spawnTranslation.x = spawnPos.x;
        _spawnTranslation.y = groundY + _SPAWN_GROUND_CLEARANCE;
        _spawnTranslation.z = spawnPos.z;
        this.capsuleBody.setTranslation(_spawnTranslation, true);
        this.spawnResolved = true;
        this.verticalVelocity = 0.0;
        this.grounded = false;
        this.stopMotion();
      }
    }

    // A body under the heightfield spawned inside the ground or fell through a
    // collider that wasn't built yet; put it back on the surface.
    if (this.spawnResolved && hasTerrain && this.capsuleBody) {
      const p = this.capsuleBody.translation();
      const groundY = terrainRenderer!.sampleHeight(p.x, p.z);
      if (groundY !== null && p.y < groundY) {
        _spawnTranslation.x = p.x;
        _spawnTranslation.y = groundY + _SPAWN_GROUND_CLEARANCE;
        _spawnTranslation.z = p.z;
        this.capsuleBody.setTranslation(_spawnTranslation, true);
        this.verticalVelocity = 0.0;
        this.grounded = false;
        this.stopMotion();
      }
    }

    if (this.godMode && alive && this.capsuleBody) {
      this._fly(delta, hasTerrain ? terrainRenderer! : null);
      return;
    }

    // Gravity is held off until there is ground to land on, so an early frame
    // (or a terrain-less level) can't drop the player out of the world.
    let gravityEnabled = this.hasGround;

    if (!this.terrainLoaded && !hasTerrain) {
      // No terrain means nothing to stand on and nothing to wait for. Release
      // the level's rigid bodies so its props behave, and leave the player
      // hovering where they are instead of falling forever.
      this.terrainLoaded = true;
      this.spawnResolved = true;
      this.enableAssetBodies();
    } else if (
      !this.terrainLoaded &&
      R &&
      this.rapierWorld &&
      this.capsuleBody
    ) {
      const hit = this._groundBelow(R);
      if (hit) {
        this.terrainLoaded = true;
        this.hasGround = true;
        this.enableAssetBodies();
      }
      gravityEnabled = hit || this._farAboveGround(terrainRenderer!);
    } else if (this.hasGround && hasTerrain && R && !this.swimming) {
      gravityEnabled =
        this._groundBelow(R) || this._farAboveGround(terrainRenderer!);
    }

    // The water over the feet, with the waves the probe last reported.
    const water = this._water;
    let body = this.capsuleBody.translation();
    const feet =
      body.y - (this.swimming ? _SWIM_HALF_EXTENT : _CAPSULE_HALF_EXTENT);
    const inWater =
      hasTerrain &&
      terrainRenderer!.waterQuery.sample(
        body.x,
        body.z,
        water,
        this._waterProbe
      ) &&
      water.coverage > 0;
    this.immersion = inWater ? Math.max(0, water.surface - feet) : 0;
    const entryVelocity = this.verticalVelocity;
    const wasSwimming = this.swimming;
    this.swimming =
      gravityEnabled &&
      inWater &&
      (wasSwimming
        ? keepsSwimming(water.surface - water.ground, _EYE_ABOVE_FEET)
        : isSwimming(false, this.immersion, _EYE_ABOVE_FEET));
    if (this.swimming !== wasSwimming) {
      this._resizeForSwimming(
        this.swimming,
        feet,
        inWater ? water.ground : feet
      );
      body = this.capsuleBody.translation();
    }
    if (this.swimming) this._crouching = false;

    // Jump
    // Rises about 1 m.
    const JUMP_IMPULSE: f32 = 8.5;
    if (this.jumpRequested) {
      if (this.grounded && !this.swimming) {
        this._sounds?.jump();
        this.verticalVelocity = JUMP_IMPULSE * this._stamina.jump();
        this.grounded = false;
        this._onGround = false;
      }
      this.jumpRequested = false;
    }

    const gravity = gravityEnabled ? -9.81 : 0.0;
    const dt = delta / 0.5;

    if (!gravityEnabled) {
      this.verticalVelocity = 0.0;
    } else if (this.swimming) {
      this.verticalVelocity = waterDrag(this.verticalVelocity, delta);
    } else if (!this._onGround) {
      this.verticalVelocity = fallStep(this.verticalVelocity, gravity, dt);
    } else if (this.verticalVelocity <= 0.0) {
      this.verticalVelocity = 0.0;
    }

    // Compute horizontal movement from key state (yaw-relative, XZ plane only)
    const sinYaw = Math.sin(this._yaw);
    const cosYaw = Math.cos(this._yaw);
    const eyeHeight = this.swimming
      ? _SWIM_EYE_HEIGHT
      : this._crouching
      ? _CROUCH_EYE_HEIGHT
      : _STANDING_EYE_HEIGHT;
    const pushing =
      this._movingForward ||
      this._movingBackward ||
      this._movingLeft ||
      this._movingRight ||
      this._padMoveX !== 0 ||
      this._padMoveY !== 0;
    const sprintHeld = this._sprinting || this._padSprint;
    const sprinting = sprintHeld && this._stamina.canSprint;
    const sprintShare = this._stamina.sprintShare;
    this._stamina.update(sprinting && pushing, delta);
    const jog = this.swimming ? _SWIM_JOG_MULTIPLIER : _JOG_MULTIPLIER;
    const run = this.swimming ? _SWIM_RUN_MULTIPLIER : _RUN_MULTIPLIER;
    const speed =
      _MOVE_SPEED *
      (sprintHeld ? jog + (run - jog) * sprintShare : 1.0) *
      (this._crouching && !this.swimming ? _CROUCH_SPEED_MULTIPLIER : 1.0) *
      (this.swimming
        ? SWIM_SPEED_SHARE
        : wadeSpeedShare(this.immersion, _EYE_ABOVE_FEET));
    let moveX: f32 = 0;
    let moveZ: f32 = 0;

    if (this._movingForward) {
      moveX -= sinYaw * speed * dt;
      moveZ -= cosYaw * speed * dt;
    }
    if (this._movingBackward) {
      moveX += sinYaw * speed * dt;
      moveZ += cosYaw * speed * dt;
    }
    if (this._movingRight) {
      moveX += cosYaw * speed * dt;
      moveZ -= sinYaw * speed * dt;
    }
    if (this._movingLeft) {
      moveX -= cosYaw * speed * dt;
      moveZ += sinYaw * speed * dt;
    }
    // The left stick moves at its push, so a light push walks slowly.
    const padForward = -this._padMoveY;
    const padRight = this._padMoveX;
    moveX += (cosYaw * padRight - sinYaw * padForward) * speed * dt;
    moveZ += (-sinYaw * padRight - cosYaw * padForward) * speed * dt;

    // A gale holds back a player walking into it, and its gusts shove them
    // downwind, arriving with the gusts the trees around them bend to.
    const windState = stateData?.renderer?.sky?.skyRenderer?.wind;
    const wind = windState?.vec;
    if (windState && wind && !this.swimming) {
      const share = headwindSpeedShare(moveX, moveZ, wind[0], wind[1], wind[2]);
      moveX *= share;
      moveZ *= share;
      const gust = gustShare(gustField(body.x, body.z, windState.gustDrift));
      this._gustPush = easeGustPush(
        this._gustPush,
        gustPushSpeed(gust, wind[2]),
        delta
      );
      moveX += wind[0] * this._gustPush * delta;
      moveZ += wind[1] * this._gustPush * delta;
    } else {
      this._gustPush = 0;
    }

    // Held in place until the ground under the spawn is found.
    if (!this.terrainLoaded) {
      moveX = 0;
      moveZ = 0;
    }

    this._slip =
      hasTerrain && this._onGround
        ? terrainRenderer!.sampleSlip(body.x, body.z)
        : 0;
    this._slide.step(
      moveX,
      moveZ,
      this._onGround,
      gravityEnabled && !this.swimming,
      dt,
      delta,
      this._slip
    );
    moveX = this._slide.moveX;
    moveZ = this._slide.moveZ;

    let moveY: f32 = gravityEnabled ? this.verticalVelocity * dt : 0.0;
    if (this.swimming && !alive) {
      this._swimHold = NaN;
      moveY += deadFloatStep(body.y + eyeHeight, water.surface, delta);
    } else if (this.swimming) {
      const eyeY = body.y + eyeHeight;
      this._swimHold = holdHeight(
        this._swimHold,
        eyeY,
        this._downHeld || this._padDown,
        this._upHeld || this._padUp,
        delta,
        water.level,
        water.ground + _SWIM_EYE_ABOVE_FEET + BED_CLEARANCE
      );
      const target = Number.isNaN(this._swimHold)
        ? water.surface + SWIM_EYE_ABOVE
        : this._swimHold;
      moveY += swimStep(eyeY, target, delta);
    } else this._swimHold = NaN;

    // Snapping keeps the player on the ground going downhill, where the step
    // would otherwise carry them off the slope into a fall. Rapier only snaps
    // from a grounded start, so jumps and falls are unaffected.
    if (this.swimming) this.characterController.disableSnapToGround();
    else {
      this.characterController.enableSnapToGround(
        this._slide.snapDistance(Math.hypot(moveX, moveZ))
      );
      if (this._onGround) moveY -= _GROUND_STICK;
    }

    const desiredMove = new RapierVector3(moveX, moveY, moveZ);

    this.characterController.computeColliderMovement(
      this.collider,
      desiredMove
    );

    let correctedMovement = this.characterController.computedMovement();
    const impact = impactDamage(
      this._slide.collide(
        moveX,
        moveZ,
        correctedMovement.x,
        correctedMovement.z,
        dt
      )
    );
    if (impact > 0 && alive) {
      this.health -= impact;
      this._sounds?.impact();
    }

    const controllerGrounded = this.characterController.computedGrounded();

    const fallSpeed = -this.verticalVelocity;
    const hurt = alive && controllerGrounded && fallSpeed > FALL_HURT_FROM;
    if (hurt) this.health -= fallDamage(fallSpeed);

    if (this.spawnResolved && alive) {
      if (this._hunger > 0) this.hunger -= _HUNGER_DRAIN_PER_SEC * delta;
      else this.health -= _STARVATION_DAMAGE_PER_SEC * delta;
      this._health.update(delta);
      if (this._health.sinceHurt >= _HEALTH_REGEN_AFTER)
        this.health += _HEALTH_REGEN_PER_SEC * delta;
    }

    this._onGround =
      controllerGrounded && this.verticalVelocity <= 0.0 && !this.swimming;
    if (this._onGround && this.verticalVelocity < 0)
      this.verticalVelocity = 0.0;
    const freefall =
      this._onGround || this.swimming ? 0 : freefallShare(fallSpeed);
    if (this._waterLens) this._waterLens.freefall = freefall;

    const currentPos = this.capsuleBody.translation();
    const nextX = currentPos.x + correctedMovement.x;
    const nextY = currentPos.y + correctedMovement.y;
    const nextZ = currentPos.z + correctedMovement.z;
    this.capsuleBody.setNextKinematicTranslation({
      x: nextX,
      y: nextY,
      z: nextZ,
    });

    if (R)
      this._slide.probe(
        R,
        this.rapierWorld,
        this.collider,
        this.capsuleBody,
        this._onGround,
        nextX,
        nextY,
        nextZ
      );
    this.grounded = this._onGround && this._slide.walkable;
    if (this._onGround && alive)
      this.health -= slideDamage(
        Math.hypot(this._slide.velocityX, this._slide.velocityZ),
        delta,
        this._slip
      );

    const pos = this.capsuleBody.translation();
    const camX = pos.x;
    if (alive) this._eye = easeEye(this._eye, eyeHeight, delta);
    else {
      // A swimmer's body floats; one on land falls to lie on the ground.
      const lying = this.swimming ? eyeHeight : _LYING_EYE;
      this._eye =
        this._deathEye +
        (lying - this._deathEye) *
          collapseShare(
            this._sinceDeath,
            this._collapseTime,
            this._collapseSpeed
          );
    }
    const camY = pos.y + this._eye;
    const camZ = pos.z;
    this.cameraController.camera.transform.position.set(camX, camY, camZ);
    this.feetY =
      pos.y - (this.swimming ? _SWIM_HALF_EXTENT : _CAPSULE_HALF_EXTENT);
    this.cameraUnderWater = inWater && camY < water.surface;
    if (this.spawnResolved && alive)
      this.health -= this._oxygen.update(this.cameraUnderWater, delta);
    const sky = stateData?.renderer?.sky?.skyRenderer;
    if (sky) {
      const rain = rainShare(sky.precipitation, sky.temperature);
      this._body.update(
        sky.temperature,
        sky.upDot,
        sky.wind.vec[2],
        rain,
        Math.max(0, sky.precipitation) - rain,
        this.swimming,
        1 - this._stamina.value / STAMINA_FULL,
        delta
      );
    }
    this._showBars();

    const sounds = this._sounds;
    if (sounds && alive) {
      const s = sounds.state;
      s.x = nextX;
      s.y = nextY - (this.swimming ? _SWIM_HALF_EXTENT : _CAPSULE_HALF_EXTENT);
      s.z = nextZ;
      s.moved = Math.hypot(correctedMovement.x, correctedMovement.z);
      s.onGround = this._onGround;
      s.grounded = this.grounded;
      s.slideX = this._slide.velocityX;
      s.slideZ = this._slide.velocityZ;
      s.climbing = this._slide.climbing;
      s.fallSpeed = fallSpeed;
      s.hurt = hurt;
      s.freefall = freefall;
      s.entryVelocity = entryVelocity;
      s.swimming = this.swimming;
      s.immersion = this.immersion;
      s.waterDepth = inWater ? water.surface - water.ground : 0;
      s.cameraUnderWater = this.cameraUnderWater;
      s.crouching = this._crouching;
      s.sprinting = sprinting;
      s.pushing = pushing;
      s.diving = this._downHeld || this._padDown;
      s.rising = this._upHeld || this._padUp;
      s.wetness = sky?.rainWetness.soak ?? 0;
      s.stamina = this._stamina.value / STAMINA_FULL;
      s.bodyTemperature = this._body.value;
      s.oxygen = this._oxygen.value / OXYGEN_FULL;
      s.windiness = sky?.wind.vec[2] ?? 0;
      s.health = this._health.value;
      s.hunger = this._hunger;
      s.ground = hasTerrain ? terrainRenderer! : null;
      sounds.update(delta);
    }

    this._placeFlashlight(camX, camY, camZ);

    this._aimLook(R, camX, camY, camZ, alive);

    if (alive && this._health.dead)
      this._die(hurt ? fallSpeed * _VELOCITY_TO_SPEED : 0);
  }

  /**
   * Points the look-at ray from the eye along the view while the player
   * looks round, so the button of a world panel lights and shows the
   * crosshair. Anything with a collider in front of a panel blocks it.
   */
  private _aimLook(
    R: StateMachineData['gameManager']['RAPIER'] | undefined,
    x: f32,
    y: f32,
    z: f32,
    alive: boolean
  ): void {
    const look = this._look;
    if (!look) return;
    if (!this._isLocked || !alive) {
      look.stop();
      return;
    }
    const cosPitch = Math.cos(this._pitch);
    _lookOrigin.x = x;
    _lookOrigin.y = y;
    _lookOrigin.z = z;
    _lookDirection.x = -Math.sin(this._yaw) * cosPitch;
    _lookDirection.y = Math.sin(this._pitch);
    _lookDirection.z = -Math.cos(this._yaw) * cosPitch;
    look.aim(_lookOrigin, _lookDirection, this._sceneDistance(R, look.reach));
  }

  /**
   * Metres along the look-at ray to the nearest collider other than the
   * player's own, or Infinity when there is none within `reach`.
   */
  private _sceneDistance(
    R: StateMachineData['gameManager']['RAPIER'] | undefined,
    reach: number
  ): number {
    if (!R || !this.rapierWorld) return Infinity;
    const ray = (this._lookRay ??= new R.Ray(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 }
    ));
    ray.origin.x = _lookOrigin.x;
    ray.origin.y = _lookOrigin.y;
    ray.origin.z = _lookOrigin.z;
    ray.dir.x = _lookDirection.x;
    ray.dir.y = _lookDirection.y;
    ray.dir.z = _lookDirection.z;
    const hit = this.rapierWorld.castRay(
      ray,
      reach,
      true,
      R.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      this.capsuleBody
    );
    return hit ? hit.timeOfImpact : Infinity;
  }

  /**
   * God mode's step: W and S along the camera's look, A and D sideways, Space
   * and C straight up and down, at GOD_SPEED_SHARE times walking pace. The
   * capsule still collides, but nothing pulls it down, and neither hunger nor
   * oxygen fall.
   */
  private _fly(delta: f32, terrain: TerrainRenderer | null): void {
    if (this.swimming) {
      const p = this.capsuleBody.translation();
      this.swimming = false;
      this._resizeForSwimming(false, p.y - _SWIM_HALF_EXTENT, -Infinity);
    }
    this._crouching = false;
    this.verticalVelocity = 0;
    this.jumpRequested = false;
    this.grounded = false;
    this._swimHold = NaN;
    this.stopMotion();
    this._calmFall();
    this._oxygen.reset();

    const sinYaw = Math.sin(this._yaw);
    const cosYaw = Math.cos(this._yaw);
    const sinPitch = Math.sin(this._pitch);
    const cosPitch = Math.cos(this._pitch);
    const forward =
      (this._movingForward ? 1 : 0) - (this._movingBackward ? 1 : 0);
    const right = (this._movingRight ? 1 : 0) - (this._movingLeft ? 1 : 0);
    const up = (this._upHeld ? 1 : 0) - (this._downHeld ? 1 : 0);
    const step =
      _MOVE_SPEED *
      GOD_SPEED_SHARE *
      (this._sprinting ? _RUN_MULTIPLIER : 1.0) *
      (delta / 0.5);

    const move = this._flyMove;
    move.x = (-sinYaw * cosPitch * forward + cosYaw * right) * step;
    move.y = (sinPitch * forward + up) * step;
    move.z = (-cosYaw * cosPitch * forward - sinYaw * right) * step;
    this.characterController.disableSnapToGround();
    this.characterController.computeColliderMovement(this.collider, move);
    const moved = this.characterController.computedMovement();
    const current = this.capsuleBody.translation();
    const nextX = current.x + moved.x;
    const nextY = current.y + moved.y;
    const nextZ = current.z + moved.z;
    this.capsuleBody.setNextKinematicTranslation({
      x: nextX,
      y: nextY,
      z: nextZ,
    });

    this._eye = easeEye(this._eye, _STANDING_EYE_HEIGHT, delta);
    const camY = nextY + this._eye;
    this.cameraController.camera.transform.position.set(nextX, camY, nextZ);
    this.feetY = nextY - _CAPSULE_HALF_EXTENT;

    const water = this._water;
    const inWater =
      !!terrain &&
      terrain.waterQuery.sample(nextX, nextZ, water, this._waterProbe) &&
      water.coverage > 0;
    this.immersion = inWater ? Math.max(0, water.surface - this.feetY) : 0;
    this.cameraUnderWater = inWater && camY < water.surface;

    this._showBars();
    this._placeFlashlight(nextX, camY, nextZ);
  }

  /** Puts the flashlight just under the eye, pointing where the camera looks. */
  private _placeFlashlight(camX: f32, camY: f32, camZ: f32): void {
    if (!this._flashlight) return;
    const flashY = camY - _FLASHLIGHT_BODY_DROP;
    this._flashlight.transform.position.set(camX, flashY, camZ);
    const sinYaw = Math.sin(this._yaw);
    const cosYaw = Math.cos(this._yaw);
    const sinPitch = Math.sin(this._pitch);
    const cosPitch = Math.cos(this._pitch);
    this._flashlight.target.position.set(
      camX - sinYaw * cosPitch,
      flashY + sinPitch,
      camZ - cosYaw * cosPitch
    );
  }

  private _handleMouseMove(e: MouseEvent) {
    if (!this._isLocked || this._dead) return;
    const dx = e.movementX;
    const dy = e.movementY;
    const size = Math.abs(dx) + Math.abs(dy);
    // Chrome occasionally reports a single bogus delta of hundreds of pixels under pointer lock.
    if (
      size > _LOOK_SPIKE_MIN &&
      size > this._lastLookDelta * _LOOK_SPIKE_RATIO
    ) {
      this._lastLookDelta = 0;
      return;
    }
    this._lastLookDelta = size;
    this._yaw -= dx * _MOUSE_SENSITIVITY;
    this._pitch -= dy * _MOUSE_SENSITIVITY;
    this._pitch = Math.max(-_PI_HALF, Math.min(_PI_HALF, this._pitch));
  }

  /** The main button clicks the node under the crosshair, while the mouse looks round. */
  private _handleMouseDown(e: MouseEvent) {
    if (this._isLocked && e.button === 0) this._look?.press('mouse');
  }

  private _handleMouseUp(e: MouseEvent) {
    if (e.button === 0) this._look?.release('mouse');
  }

  private _handleKeyDown(e: KeyboardEvent) {
    if (this._dead) return;
    if (e.code === 'KeyE') {
      // E clicks the node under the crosshair.
      if (!e.repeat) this._look?.press('key');
    } else if (e.code === 'KeyW') this._movingForward = true;
    else if (e.code === 'KeyS') this._movingBackward = true;
    else if (e.code === 'KeyA') this._movingLeft = true;
    else if (e.code === 'KeyD') this._movingRight = true;
    else if (e.code === 'Space') {
      this.jumpRequested = true;
      this._upHeld = true;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight')
      this._sprinting = true;
    else if (e.code === 'KeyI' && !e.repeat) {
      if (this.assistantOpen) this.closeAssistant();
      else this.openAssistant();
    } else if (e.code === 'KeyC') {
      this._downHeld = true;
      if (!e.repeat && !this.swimming && !this.godMode)
        this._crouching = !this._crouching;
    } else if (e.code === 'KeyF' && this._flashlight) {
      this._flashlightOn = !this._flashlightOn;
      this._sounds?.flashlight();
      this._flashlight.intensity = this._flashlightOn
        ? Player._FLASHLIGHT_INTENSITY
        : 0.0;
    }
  }

  private _toggleCrouch(): void {
    if (!this.swimming) this._crouching = !this._crouching;
  }

  private _toggleFlashlight(): void {
    if (!this._flashlight) return;
    this._flashlightOn = !this._flashlightOn;
    this._sounds?.flashlight();
    this._flashlight.intensity = this._flashlightOn
      ? Player._FLASHLIGHT_INTENSITY
      : 0.0;
  }

  /**
   * Reads the gamepad, while the player has it and is in play. The right
   * stick looks and the left stick moves. A clicks the node under the
   * crosshair, or else jumps and rises in water. B crouches and dives, the
   * left stick's click or the left trigger sprints, and Y toggles the
   * flashlight.
   */
  private _readGamepad(delta: f32): void {
    const gameManager = (this.stateMachine?.data as StateMachineData)
      ?.gameManager;
    const pad = gameManager?.gamepad;
    if (
      !pad?.connected ||
      !gameManager.playerHasPad ||
      !this._isLocked ||
      this._dead
    ) {
      this._padMoveX = 0;
      this._padMoveY = 0;
      this._padSprint = false;
      this._padDown = false;
      this._padUp = false;
      this._look?.release('pad');
      return;
    }
    // A square curve aims finely near the centre and turns fast at the edge.
    const { look, move } = pad;
    this._yaw -= look.x * Math.abs(look.x) * _PAD_LOOK_SPEED * delta;
    this._pitch -= look.y * Math.abs(look.y) * _PAD_LOOK_SPEED * delta;
    this._pitch = Math.max(-_PI_HALF, Math.min(_PI_HALF, this._pitch));
    this._padMoveX = move.x;
    this._padMoveY = move.y;
    this._padSprint =
      pad.held(GamepadButton.LeftStick) || pad.held(GamepadButton.LeftTrigger);
    const pointer = this._look;
    if (pad.pressed(GamepadButton.A) && !pointer?.press('pad'))
      this.jumpRequested = true;
    if (!pad.held(GamepadButton.A)) pointer?.release('pad');
    this._padUp = pad.held(GamepadButton.A) && !pointer?.pressed;
    this._padDown = pad.held(GamepadButton.B);
    if (pad.pressed(GamepadButton.B)) this._toggleCrouch();
    if (pad.pressed(GamepadButton.Y)) this._toggleFlashlight();
  }

  private _handleKeyUp(e: KeyboardEvent) {
    if (e.code === 'KeyE') this._look?.release('key');
    else if (e.code === 'KeyW') this._movingForward = false;
    else if (e.code === 'KeyS') this._movingBackward = false;
    else if (e.code === 'KeyA') this._movingLeft = false;
    else if (e.code === 'KeyD') this._movingRight = false;
    else if (e.code === 'Space') this._upHeld = false;
    else if (e.code === 'KeyC') this._downHeld = false;
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight')
      this._sprinting = false;
  }

  private _handlePointerlockChange() {
    this._isLocked = !!document.pointerLockElement;
    this._lastLookDelta = 0;
  }

  private _handleCanvasClick() {
    if (!this._isLocked && !this._dead && !this.assistantOpen)
      document.body.requestPointerLock();
  }
}
