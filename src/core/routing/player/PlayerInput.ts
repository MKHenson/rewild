import type { RigidBody, World } from '@dimforge/rapier3d-compat';
import { Ray } from '@dimforge/rapier3d-compat';
import { Euler, EulerRotationOrder, Quaternion } from 'rewild-common';
import { UILookPointer, UILookPointerHost } from 'rewild-gpu-ui';
import { GamepadButton } from '../../input/Gamepad';
import { blurPageControl, isPageControlKey } from '../../input/pageFocus';
import { StateMachineData } from '../Types';
import type { Player } from './Player';

type Rapier = StateMachineData['gameManager']['RAPIER'];
type GameManager = StateMachineData['gameManager'];

const PI_HALF = Math.PI / 2 - 0.01;
const MOUSE_SENSITIVITY = 0.002;
// Radians a second with the right stick pushed all the way.
const PAD_LOOK_SPEED = 3.0;
// Seconds the view takes to cover ~63% of the way to where the look was aimed.
const LOOK_EASE = 0.03;
const GOD_LOOK_EASE = 0.08;
const LOOK_SPIKE_MIN = 250;
const LOOK_SPIKE_RATIO = 8;
/** Wheel pixels that step the quick slot selection once. */
const WHEEL_STEP = 50;
// The keys that select and use each quick slot.
const QUICK_KEYS = [
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
];

const _euler = new Euler(0, 0, 0, EulerRotationOrder.YXZ);
// Reused so the per-frame update allocates nothing.
const _lookOrigin = { x: 0, y: 0, z: 0 };
const _lookDirection = { x: 0, y: 0, z: -1 };

/** Locks with raw mouse input where supported, falling back to a plain lock. */
export function lockPointer(): void {
  const body = document.body;
  try {
    const pending = body.requestPointerLock({ unadjustedMovement: true });
    if (pending) pending.catch(() => body.requestPointerLock());
  } catch {
    body.requestPointerLock();
  }
}

/**
 * What the player asks for with the keyboard, the mouse and the gamepad: where
 * they look, which way they push, and the keys that act at once. It also aims
 * the look-at pointer, which clicks the buttons of world panels.
 */
export class PlayerInput {
  movingForward = false;
  movingBackward = false;
  movingLeft = false;
  movingRight = false;
  /** Shift is held. */
  sprinting = false;
  /** C is held: it dives while swimming. */
  downHeld = false;
  /** Space is held: it rises while swimming. */
  upHeld = false;
  /** Alt is held: god mode flies slowly. */
  slowHeld = false;
  /** The gamepad's share of this frame's input. The keys add to it. */
  padMoveX: f32 = 0;
  padMoveY: f32 = 0;
  padSprint = false;
  padDown = false;
  padUp = false;
  jumpRequested = false;
  /** The main button or the right trigger asked the held tool to strike. */
  thrustRequested = false;
  /** The right button holds the tool's aim. */
  aimMouse = false;
  /** The left trigger holds the tool's aim, while a tool is held. */
  aimPad = false;
  /** Whether the mouse is locked to the game. */
  locked = false;
  /** True when the gamepad, not the keyboard or mouse, was used last. */
  usingPad = false;
  /**
   * Metres along the view to the nearest collider, from the last frame the
   * look-at pointer aimed. Infinity when there is none within its reach.
   */
  sceneDistance = Infinity;
  /** The look-at pointer, for the buttons of world panels. */
  look: UILookPointer | null = null;
  private _yaw: f32 = 0;
  private _pitch: f32 = 0;
  /** Where the mouse and the stick aim; the view eases toward it. */
  private _aimYaw: f32 = 0;
  private _aimPitch: f32 = 0;
  private _lastLookDelta: f32 = 0;
  /** Wheel pixels not yet turned into a quick slot step. */
  private _wheel = 0;
  private _canvas: HTMLCanvasElement | null = null;
  private _lookRay: Ray | null = null;

  constructor(private readonly player: Player) {}

  /** Radians the view turns about the vertical. Setting it snaps the view, with no easing. */
  get yaw(): f32 {
    return this._yaw;
  }

  set yaw(value: f32) {
    this._yaw = value;
    this._aimYaw = value;
  }

  /** Radians the view tilts up. Setting it snaps the view, with no easing. */
  get pitch(): f32 {
    return this._pitch;
  }

  set pitch(value: f32) {
    this._pitch = value;
    this._aimPitch = value;
  }

  /** Eases the view toward the aim, more slowly in god mode. */
  easeLook(delta: f32): void {
    const ease = this.player.godMode ? GOD_LOOK_EASE : LOOK_EASE;
    const t = 1 - Math.exp(-delta / ease);
    this._yaw += (this._aimYaw - this._yaw) * t;
    this._pitch += (this._aimPitch - this._pitch) * t;
  }

  private turn(yaw: f32, pitch: f32): void {
    this._aimYaw += yaw;
    this._aimPitch = Math.max(
      -PI_HALF,
      Math.min(PI_HALF, this._aimPitch + pitch)
    );
  }

  /** True while any key or the stick pushes the player along. */
  get pushing(): boolean {
    return (
      this.movingForward ||
      this.movingBackward ||
      this.movingLeft ||
      this.movingRight ||
      this.padMoveX !== 0 ||
      this.padMoveY !== 0
    );
  }

  /** True while the mouse or the gamepad holds the tool's aim. */
  get aiming(): boolean {
    return this.aimMouse || this.aimPad;
  }

  /** True while the keys or the gamepad ask to sprint. */
  get sprintHeld(): boolean {
    return this.sprinting || this.padSprint;
  }

  /** True while C or the gamepad's B dives. */
  get diving(): boolean {
    return this.downHeld || this.padDown;
  }

  /** True while Space or the gamepad's A rises. */
  get rising(): boolean {
    return this.upHeld || this.padUp;
  }

  /** Makes the look-at pointer, once. */
  createLook(ui: UILookPointerHost): void {
    this.look ??= new UILookPointer(ui);
  }

  /** Listens to the document and the canvas. */
  attach(canvas: HTMLCanvasElement): void {
    this._canvas = canvas;
    // The lock may already be held: GameManager requests it before the first
    // OnLoop mounts the player, so the change event has fired without us.
    this.locked = !!document.pointerLockElement;
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mousedown', this.onMouseDown);
    document.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('pointerlockchange', this.onPointerlockChange);
    document.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('wheel', this.onWheel, { passive: true });
    canvas.addEventListener('click', this.onCanvasClick);
  }

  detach(): void {
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('mousedown', this.onMouseDown);
    document.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('pointerlockchange', this.onPointerlockChange);
    document.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('wheel', this.onWheel);
    this._canvas?.removeEventListener('click', this.onCanvasClick);
    this._canvas = null;
    this.look?.stop();
  }

  /** Lets go of every held key, as if each were released. */
  release(): void {
    this.movingForward = false;
    this.movingBackward = false;
    this.movingLeft = false;
    this.movingRight = false;
    this.sprinting = false;
    this.downHeld = false;
    this.upHeld = false;
    this.slowHeld = false;
    this.jumpRequested = false;
    this.thrustRequested = false;
    this.aimMouse = false;
  }

  /** Takes the yaw and the pitch from a camera's rotation. */
  lookFrom(quaternion: Quaternion): void {
    _euler.setFromQuaternion(quaternion);
    this.yaw = _euler.y;
    this.pitch = _euler.x;
  }

  /**
   * Reads the gamepad, while the player has it and is in play. The right
   * stick looks and the left stick moves. A clicks the node under the
   * crosshair, or else jumps and rises in water. B crouches and dives, the
   * left stick's click or the left trigger sprints, Y toggles the
   * flashlight, X picks up and Back opens the backpack. The D-pad's left
   * and right select a quick slot, and up uses it. While a tool is held,
   * the right trigger strikes and the left trigger aims instead of
   * sprinting.
   */
  readGamepad(gameManager: GameManager | undefined, delta: f32): void {
    const pad = gameManager?.gamepad;
    if (
      !pad?.connected ||
      !gameManager?.playerHasPad ||
      !this.locked ||
      this.player.dead
    ) {
      this.padMoveX = 0;
      this.padMoveY = 0;
      this.padSprint = false;
      this.padDown = false;
      this.padUp = false;
      this.aimPad = false;
      this.look?.release('pad');
      return;
    }
    if (pad.active) this.usingPad = true;
    // A square curve aims finely near the centre and turns fast at the edge.
    const { look, move } = pad;
    this.turn(
      -look.x * Math.abs(look.x) * PAD_LOOK_SPEED * delta,
      -look.y * Math.abs(look.y) * PAD_LOOK_SPEED * delta
    );
    if (this.player.following) {
      this.padMoveX = 0;
      this.padMoveY = 0;
      return;
    }
    this.padMoveX = move.x;
    this.padMoveY = move.y;
    const tool = this.player.tools.armedSlot >= 0;
    const leftTrigger = pad.held(GamepadButton.LeftTrigger);
    this.padSprint =
      pad.held(GamepadButton.LeftStick) || (leftTrigger && !tool);
    this.aimPad = leftTrigger && tool;
    if (tool && pad.pressed(GamepadButton.RightTrigger))
      this.thrustRequested = true;
    const pointer = this.look;
    if (pad.pressed(GamepadButton.A) && !pointer?.press('pad'))
      this.jumpRequested = true;
    if (!pad.held(GamepadButton.A)) pointer?.release('pad');
    this.padUp = pad.held(GamepadButton.A) && !pointer?.pressed;
    this.padDown = pad.held(GamepadButton.B);
    const player = this.player;
    if (pad.pressed(GamepadButton.B)) player.toggleCrouch();
    if (pad.pressed(GamepadButton.Y)) player.toggleFlashlight();
    if (pad.pressed(GamepadButton.X)) player.items.takeAimed();
    if (pad.pressed(GamepadButton.Back)) player.openInventory();
    if (pad.pressed(GamepadButton.DpadLeft)) player.items.moveQuick(-1);
    if (pad.pressed(GamepadButton.DpadRight)) player.items.moveQuick(1);
    if (pad.pressed(GamepadButton.DpadUp)) player.items.useSelectedQuick();
  }

  /**
   * Points the look-at ray from the eye along the view while the player
   * looks round, so the button of a world panel lights and shows the
   * crosshair. Anything with a collider in front of a panel blocks it.
   */
  aimPointer(
    R: Rapier | undefined,
    world: World | undefined,
    self: RigidBody | undefined,
    x: f32,
    y: f32,
    z: f32,
    alive: boolean
  ): void {
    const look = this.look;
    this.sceneDistance = Infinity;
    if (!look) return;
    if (!this.locked || !alive) {
      look.stop();
      return;
    }
    const cosPitch = Math.cos(this.pitch);
    _lookOrigin.x = x;
    _lookOrigin.y = y;
    _lookOrigin.z = z;
    _lookDirection.x = -Math.sin(this.yaw) * cosPitch;
    _lookDirection.y = Math.sin(this.pitch);
    _lookDirection.z = -Math.cos(this.yaw) * cosPitch;
    this.sceneDistance = this.castView(R, world, self, look.reach);
    look.aim(_lookOrigin, _lookDirection, this.sceneDistance);
  }

  /**
   * Metres along the look-at ray to the nearest collider other than the
   * player's own, or Infinity when there is none within `reach`.
   */
  private castView(
    R: Rapier | undefined,
    world: World | undefined,
    self: RigidBody | undefined,
    reach: number
  ): number {
    if (!R || !world) return Infinity;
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
    const hit = world.castRay(
      ray,
      reach,
      true,
      R.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      self
    );
    return hit ? hit.timeOfImpact : Infinity;
  }

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.locked || this.player.dead) return;
    this.usingPad = false;
    const dx = e.movementX;
    const dy = e.movementY;
    const size = Math.abs(dx) + Math.abs(dy);
    // Chrome occasionally reports a single bogus delta of hundreds of pixels under pointer lock.
    if (
      size > LOOK_SPIKE_MIN &&
      size > this._lastLookDelta * LOOK_SPIKE_RATIO
    ) {
      this._lastLookDelta = 0;
      return;
    }
    this._lastLookDelta = size;
    this.turn(-dx * MOUSE_SENSITIVITY, -dy * MOUSE_SENSITIVITY);
  };

  // The main button clicks the node under the crosshair, or else strikes
  // with the held tool. The right button holds its aim.
  private onMouseDown = (e: MouseEvent): void => {
    if (!this.locked || this.player.following) return;
    if (e.button === 0 && !this.look?.press('mouse'))
      this.thrustRequested = true;
    else if (e.button === 2) this.aimMouse = true;
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.look?.release('mouse');
    else if (e.button === 2) this.aimMouse = false;
  };

  // The wheel steps the quick slot selection, down to the next, up to the
  // last. A notch steps once; a touchpad's small scrolls add up to a step.
  // While following a creature it zooms the orbit instead.
  private onWheel = (e: WheelEvent): void => {
    const player = this.player;
    if (!this.locked || player.dead || player.mouseFree || e.deltaY === 0)
      return;
    if (player.following) {
      player.follow.zoom(e);
      return;
    }
    const notch =
      e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      Math.abs(e.deltaY) >= WHEEL_STEP;
    this._wheel = notch
      ? Math.sign(e.deltaY) * WHEEL_STEP
      : this._wheel + e.deltaY;
    if (Math.abs(this._wheel) < WHEEL_STEP) return;
    player.items.moveQuick(this._wheel > 0 ? 1 : -1);
    this._wheel = 0;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    const player = this.player;
    if (player.dead || isPageControlKey(e, this._canvas)) return;
    if (player.following) {
      if (e.code === 'KeyM' && !e.repeat) player.stopFollowing(true);
      return;
    }
    this.usingPad = false;
    const quick = QUICK_KEYS.indexOf(e.code);
    if (quick >= 0) {
      if (!e.repeat && !player.mouseFree) player.items.useQuick(quick);
    } else if (e.code === 'KeyE') {
      // E clicks the node under the crosshair, or else picks up the item aimed at.
      if (!e.repeat && !this.look?.press('key')) player.items.takeAimed();
    } else if (e.code === 'KeyQ') {
      if (!e.repeat && !player.mouseFree) player.items.dropSelectedQuick();
    } else if (e.code === 'KeyW') this.movingForward = true;
    else if (e.code === 'KeyS') this.movingBackward = true;
    else if (e.code === 'KeyA') this.movingLeft = true;
    else if (e.code === 'KeyD') this.movingRight = true;
    else if (e.code === 'Space') {
      this.jumpRequested = true;
      this.upHeld = true;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight')
      this.sprinting = true;
    else if (e.code === 'AltLeft' || e.code === 'AltRight') {
      // Stops the browser moving focus to its menu when Alt is released.
      e.preventDefault();
      this.slowHeld = true;
    } else if (e.code === 'KeyP' && !e.repeat) {
      if (player.assistantOpen) player.closeAssistant();
      else player.openAssistant();
    } else if (e.code === 'KeyI' && !e.repeat) player.openInventory();
    else if (e.code === 'KeyC') {
      this.downHeld = true;
      if (!e.repeat) player.toggleCrouch();
    } else if (e.code === 'KeyF') player.toggleFlashlight();
    else if (e.code === 'KeyM') {
      if (player.godMode && !e.repeat) player.followNext();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'KeyE') this.look?.release('key');
    else if (e.code === 'KeyW') this.movingForward = false;
    else if (e.code === 'KeyS') this.movingBackward = false;
    else if (e.code === 'KeyA') this.movingLeft = false;
    else if (e.code === 'KeyD') this.movingRight = false;
    else if (e.code === 'Space') this.upHeld = false;
    else if (e.code === 'KeyC') this.downHeld = false;
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight')
      this.sprinting = false;
    else if (e.code === 'AltLeft' || e.code === 'AltRight') {
      e.preventDefault();
      this.slowHeld = false;
    }
  };

  private onPointerlockChange = (): void => {
    this.locked = !!document.pointerLockElement;
    this._lastLookDelta = 0;
    // A control that kept focus would go on taking the game's keys.
    if (this.locked) blurPageControl();
    else this.aimMouse = false;
  };

  private onCanvasClick = (): void => {
    const player = this.player;
    if (!this.locked && !player.dead && !player.mouseFree)
      document.body.requestPointerLock();
  };
}
