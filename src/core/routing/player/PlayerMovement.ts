import {
  Collider,
  ColliderDesc,
  KinematicCharacterController,
  RigidBody,
  RigidBodyDesc,
  Vector3 as RapierVector3,
  World,
} from '@dimforge/rapier3d-compat';
import { Euler, EulerRotationOrder, Vector3 } from 'rewild-common';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import { StateMachineData } from '../Types';
import { fallStep, freefallShare } from './Freefall';
import {
  CAPSULE_HALF_EXTENT,
  CAPSULE_HALF_HEIGHT,
  CAPSULE_RADIUS,
  CROUCH_EYE_HEIGHT,
  EYE_ABOVE_FEET,
  LYING_EYE,
  MIN_CAPSULE_Y,
  STANDING_EYE_HEIGHT,
  SWIM_CENTRE_SHIFT,
  SWIM_EYE_HEIGHT,
  SWIM_HALF_EXTENT,
  SWIM_HALF_HEIGHT,
} from './PlayerBody';
import { PlayerGround } from './PlayerGround';
import {
  MOVE_SPEED,
  PlayerWalk,
  RUN_MULTIPLIER,
  WalkState,
} from './PlayerWalk';
import { PlayerWater } from './PlayerWater';
import {
  COLLAPSE_ROLL,
  collapseRoll,
  collapseShare,
  collapseTime,
  easeEye,
  floatNod,
  floatRock,
} from './Posture';
import {
  FALL_HURT_FROM,
  GroundSlide,
  MAX_SLOPE_CLIMB,
  fallDamage,
  impactDamage,
  slideDamage,
} from './Sliding';
import { CLIMB_SPEED, LEDGE_REACH, ledgeClimb, waterDrag } from './Swimming';
import type { Player } from './Player';

// How much faster than walking a player in god mode flies.
const GOD_SPEED_SHARE: f32 = 3.0;
// Holding Alt in god mode flies at this share of the pace, for fine moves.
const GOD_SLOW_SHARE: f32 = 0.2;
// Seconds god mode's flight takes to reach ~63% of the pace asked for, and
// to lose ~63% of it once the keys are let go.
const GOD_SPEED_UP: f32 = 0.12;
const GOD_GLIDE: f32 = 0.45;
// Rises about 1 m.
const JUMP_IMPULSE: f32 = 8.5;
// Metres the feet keep above the bed as a swimmer stands up.
const STAND_BED_CLEARANCE: f32 = 0.02;
// verticalVelocity times this is metres a second.
const VELOCITY_TO_SPEED: f32 = 2;
// Downward nudge applied while grounded; Rapier only snaps a movement that
// already points down.
const GROUND_STICK: f32 = 0.001;
// Metres in front of the player that a dropped item lands, give or take the scatter.
const DROP_AHEAD: f32 = 0.7;
const DROP_SCATTER: f32 = 0.15;
// Metres above the eye that the drop's ground ray starts, so it finds a ledge at chest height.
const DROP_RAY_RISE: f32 = 0.5;
// Metres above a swimmer's feet that the ray for what they could stand on
// starts, inside their own capsule.
const SUPPORT_RAY_RISE: f32 = 0.2;
// Metres past the capsule's edge that a blocked swimmer looks for a ledge.
const LEDGE_PROBE: f32 = 0.25;
// Share of the push a swimmer must lose against something to try climbing it.
const LEDGE_BLOCKED: f32 = 0.5;
// Seconds a climb may take before the swimmer lets go.
const CLIMB_MAX_TIME: f32 = 2;

const _euler = new Euler(0, 0, 0, EulerRotationOrder.YXZ);
const _mouth = new Vector3();
/** m/s a held player is pulled to a captor's mouth at, at most. */
const GRIP_CATCH = 20;
// Reused so the per-frame update allocates nothing.
const _translation = { x: 0, y: 0, z: 0 };

/**
 * The player's body in the physics world: a kinematic capsule moved by a
 * character controller. Each frame it takes the push from the walk and the
 * rise from the water, adds jumps and falls, slides, moves the capsule and
 * puts the camera at the eye. God mode flies instead. A dead body collapses
 * to the ground or floats.
 */
export class PlayerMovement {
  rapierWorld: World;
  characterController: KinematicCharacterController;
  capsuleBody: RigidBody;
  collider: Collider;
  readonly ground: PlayerGround;
  readonly water = new PlayerWater();
  readonly walk = new PlayerWalk();
  verticalVelocity: f32 = 0.0;
  /** Whether the player stands on ground gentle enough to jump from. */
  grounded: boolean = false;
  crouching: boolean = false;
  /** World height of the bottom of the player's body. */
  feetY: f32 = 0;
  /** Metres a second the head fell at in a hurting landing this frame, or 0. */
  hurtSpeed: f32 = 0;
  // Whether the capsule rests on any ground, however steep.
  private _onGround: boolean = false;
  // Height a swimmer's feet are climbing to onto a ledge; NaN when not.
  private _climbTo: f32 = NaN;
  // Seconds the climb has taken.
  private _climbTime: f32 = 0;
  private _slide = new GroundSlide();
  // How slippery the ground underfoot is, 0..1.
  private _slip: f32 = 0;
  private _flyMove = new RapierVector3(0, 0, 0);
  // Metres a second god mode flies along x, y and z.
  private _flyX: f32 = 0;
  private _flyY: f32 = 0;
  private _flyZ: f32 = 0;
  private _walkState: WalkState;
  // The camera's height over the capsule centre, easing to the posture's eye.
  private _eye: f32 = STANDING_EYE_HEIGHT;
  // Seconds since the body began to collapse.
  private _sinceDeath: f32 = 0;
  // Seconds the head takes to reach the ground, and how fast it started down.
  private _collapseTime: f32 = 0;
  private _collapseSpeed: f32 = 0;
  // The eye's height over the capsule centre as the body began to fall.
  private _deathEye: f32 = 0;
  // Radians the head rolls as the body falls, signed for the side it falls to.
  private _deathRoll: f32 = 0;

  constructor(private readonly player: Player) {
    this.ground = new PlayerGround(player);
    this._walkState = {
      input: player.input,
      stamina: player.vitals.stamina,
      overweight: false,
      swimming: false,
      crouching: false,
      immersion: 0,
      wind: null,
      x: 0,
      z: 0,
    };
  }

  private get data(): StateMachineData | undefined {
    return this.player.stateMachine?.data as StateMachineData | undefined;
  }

  /**
   * Starts a new game's body: under the camera, standing, and held until the
   * ground beneath it is found. Makes the capsule the first time.
   */
  mount(data: StateMachineData): void {
    this._eye = STANDING_EYE_HEIGHT;
    this._sinceDeath = 0;
    this.crouching = false;
    // A remount is a fresh game: re-run spawn placement and re-arm the ground
    // gate rather than inheriting the previous session's state.
    this.ground.reset();
    this.grounded = false;
    this.verticalVelocity = 0.0;
    this.stopMotion();
    this.collider?.setHalfHeight(CAPSULE_HALF_HEIGHT);
    this.water.mount(data.renderer.terrainRenderer);

    const camPos = this.player.cameraController.camera.transform.position;
    const y = Math.max(camPos.y - STANDING_EYE_HEIGHT, MIN_CAPSULE_Y);
    if (this.characterController) {
      this.capsuleBody.setTranslation({ x: camPos.x, y, z: camPos.z }, true);
      return;
    }
    this.rapierWorld = data.gameManager.physicsWorld;
    this.capsuleBody = this.rapierWorld.createRigidBody(
      RigidBodyDesc.kinematicPositionBased().setTranslation(
        camPos.x,
        y,
        camPos.z
      )
    );
    this.collider = this.rapierWorld.createCollider(
      ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS),
      this.capsuleBody
    );
    const offset = 0.01;
    this.characterController =
      this.rapierWorld.createCharacterController(offset);
    this.characterController.setApplyImpulsesToDynamicBodies(true);
    this.characterController.setCharacterMass(80.0);
    this.characterController.setMaxSlopeClimbAngle(MAX_SLOPE_CLIMB);
  }

  unMount(): void {
    this.water.unMount();
  }

  /** Takes the capsule and the character controller out of the physics world. */
  dispose(): void {
    if (!this.rapierWorld) return;
    if (this.characterController)
      this.rapierWorld.removeCharacterController(this.characterController);
    if (this.capsuleBody) this.rapierWorld.removeRigidBody(this.capsuleBody);
  }

  /** Moves the capsule's centre to (`x`, `y`, `z`) at rest. False before the capsule exists. */
  teleport(x: number, y: number, z: number): boolean {
    if (!this.capsuleBody) return false;
    this.grounded = false;
    this.verticalVelocity = 0;
    this.stopMotion();
    this.stopFlying();
    this.walk.stop();
    this.capsuleBody.setTranslation({ x, y, z }, true);
    return true;
  }

  /** Stands the body, out of the water, with its eye at (`x`, `y`, `z`). */
  placeEye(x: number, y: number, z: number): boolean {
    if (!this.collider) return false;
    this.water.leave();
    this.crouching = false;
    this.collider.setHalfHeight(CAPSULE_HALF_HEIGHT);
    this._eye = STANDING_EYE_HEIGHT;
    return this.teleport(x, y - STANDING_EYE_HEIGHT, z);
  }

  /** Drops any slide and ground contact, e.g. after a teleport. */
  stopMotion(): void {
    this._onGround = false;
    this._climbTo = NaN;
    this._slide.reset();
  }

  /** Drops god mode's glide. */
  private stopFlying(): void {
    this._flyX = 0;
    this._flyY = 0;
    this._flyZ = 0;
  }

  /** Starts the body's collapse, the head already falling at `speed` metres a second. */
  collapse(speed: f32): void {
    this.water.calmFall();
    this._sinceDeath = 0;
    this._deathEye = this._eye;
    this._collapseSpeed = speed;
    this._collapseTime = collapseTime(this._eye - LYING_EYE, speed);
    this._deathRoll = (Math.random() < 0.5 ? -1 : 1) * COLLAPSE_ROLL;
  }

  /** Turns the camera to the view. A dying body levels its gaze and rolls onto its side. */
  orient(delta: f32, alive: boolean): void {
    const input = this.player.input;
    let pitch = input.pitch;
    let roll: f32 = 0;
    if (!alive) {
      this._sinceDeath += delta;
      const share = collapseRoll(this._sinceDeath, this._collapseTime);
      pitch *= 1 - share;
      roll = this._deathRoll * share;
      if (this.water.swimming) {
        pitch += floatNod(this._sinceDeath) * share;
        roll += floatRock(this._sinceDeath) * share;
      }
    }
    const { tools } = this.player;
    _euler.set(
      pitch + tools.swayPitch,
      input.yaw + tools.swayYaw,
      roll,
      EulerRotationOrder.YXZ
    );
    this.player.cameraController.camera.transform.quaternion.setFromEuler(
      _euler,
      true
    );
  }

  /**
   * Places the player on the ground when the level gave no start, then moves
   * them one frame. Gives true when god mode flew them instead.
   */
  update(delta: f32, alive: boolean): boolean {
    this.hurtSpeed = 0;
    if (!this.capsuleBody) return false;
    const renderer = this.data?.renderer?.terrainRenderer;
    const terrain = renderer?.enabled ? renderer : null;
    if (terrain && this.ground.settle(terrain)) {
      this.verticalVelocity = 0.0;
      this.grounded = false;
      this.stopMotion();
    }
    if (this.player.godMode && alive) {
      this.fly(delta, terrain);
      return true;
    }
    this.stopFlying();
    this.step(delta, alive, terrain);
    return false;
  }

  /**
   * Fills `out` with where a dropped item lands: on the ground in front of the
   * player, scattered a little so drops do not overlap. False before the
   * capsule exists.
   */
  dropSpot(out: Vector3): boolean {
    if (!this.capsuleBody) return false;
    const p = this.capsuleBody.translation();
    const yaw = this.player.input.yaw;
    const scatter = () => (Math.random() * 2 - 1) * DROP_SCATTER;
    const x = p.x - Math.sin(yaw) * DROP_AHEAD + scatter();
    const z = p.z - Math.cos(yaw) * DROP_AHEAD + scatter();
    const feet = p.y - CAPSULE_HALF_EXTENT;
    const y = this.ground.heightUnder(
      x,
      z,
      feet + EYE_ABOVE_FEET + DROP_RAY_RISE
    );
    out.set(x, y ?? feet, z);
    return true;
  }

  private step(delta: f32, alive: boolean, terrain: TerrainRenderer | null) {
    const { input, vitals, sounds } = this.player;
    const { water, walk } = this;
    const R = this.data?.gameManager?.RAPIER;
    const gravityEnabled = this.ground.gravity(terrain, water.swimming);

    // The water over the feet, with the waves the probe last reported.
    let body = this.capsuleBody.translation();
    const feet =
      body.y - (water.swimming ? SWIM_HALF_EXTENT : CAPSULE_HALF_EXTENT);
    water.sense(terrain, body.x, body.z, feet);
    const entryVelocity = this.verticalVelocity;
    // A swimmer over a rock stands on it once it is shallow enough.
    const support =
      water.swimming && water.inWater
        ? this.ground.heightUnder(body.x, body.z, feet + SUPPORT_RAY_RISE) ??
          -Infinity
        : -Infinity;
    if (water.decide(gravityEnabled, support)) {
      this.resizeForSwimming(
        water.swimming,
        feet,
        water.inWater ? water.bed(support) : feet
      );
      body = this.capsuleBody.translation();
    }
    const swimming = water.swimming;
    if (swimming) this.crouching = false;

    if (input.jumpRequested) {
      if (this.grounded && !swimming) {
        sounds?.jump();
        this.verticalVelocity = JUMP_IMPULSE * vitals.stamina.jump();
        this.grounded = false;
        this._onGround = false;
      }
      input.jumpRequested = false;
    }

    const gravity = gravityEnabled ? -9.81 : 0.0;
    const dt = delta / 0.5;

    if (!gravityEnabled) {
      this.verticalVelocity = 0.0;
    } else if (swimming) {
      this.verticalVelocity = waterDrag(this.verticalVelocity, delta);
    } else if (!this._onGround) {
      this.verticalVelocity = fallStep(this.verticalVelocity, gravity, dt);
    } else if (this.verticalVelocity <= 0.0) {
      this.verticalVelocity = 0.0;
    }

    const eyeHeight = swimming
      ? SWIM_EYE_HEIGHT
      : this.crouching
      ? CROUCH_EYE_HEIGHT
      : STANDING_EYE_HEIGHT;

    const state = this._walkState;
    state.overweight = this.player.inventory.overweight;
    state.swimming = swimming;
    state.crouching = this.crouching;
    state.immersion = water.immersion;
    state.wind = this.data?.renderer?.sky?.skyRenderer?.wind ?? null;
    state.x = body.x;
    state.z = body.z;
    walk.step(state, dt, delta);
    let moveX: f32 = walk.moveX;
    let moveZ: f32 = walk.moveZ;

    // Held in place until the ground under the spawn is found.
    if (!this.ground.terrainLoaded) {
      moveX = 0;
      moveZ = 0;
    }

    this._slip =
      terrain && this._onGround ? terrain.sampleSlip(body.x, body.z) : 0;
    this._slide.step(
      moveX,
      moveZ,
      this._onGround,
      gravityEnabled && !swimming,
      dt,
      delta,
      this._slip
    );
    moveX = this._slide.moveX;
    moveZ = this._slide.moveZ;

    let moveY: f32 = gravityEnabled ? this.verticalVelocity * dt : 0.0;
    moveY += water.rise(
      body.y + eyeHeight,
      alive,
      input.diving,
      input.rising,
      delta
    );
    // A climber rises to the ledge and holds there until they stand on it.
    if (!Number.isNaN(this._climbTo)) {
      this._climbTime += delta;
      if (
        !alive ||
        !swimming ||
        this._climbTime > CLIMB_MAX_TIME ||
        (moveX === 0 && moveZ === 0)
      )
        this._climbTo = NaN;
      else {
        const bodyFeet = body.y - SWIM_HALF_EXTENT;
        const left = this._climbTo - bodyFeet;
        moveY = Math.max(0, Math.min(CLIMB_SPEED * delta, left));
        this.verticalVelocity = 0.0;
      }
    }

    // A held player is pulled with the eye to the captor's mouth.
    const held = alive && this.player.grip.mouth(_mouth);
    if (held) {
      const dx = _mouth.x - body.x;
      const dy = _mouth.y - eyeHeight - body.y;
      const dz = _mouth.z - body.z;
      const gap = Math.hypot(dx, dy, dz);
      const most = GRIP_CATCH * delta;
      const pull = gap > most ? most / gap : 1;
      moveX = dx * pull;
      moveY = dy * pull;
      moveZ = dz * pull;
      water.holdAt(body.y + eyeHeight + moveY);
      this.verticalVelocity = 0.0;
      this._climbTo = NaN;
    }

    // Snapping keeps the player on the ground going downhill, where the step
    // would otherwise carry them off the slope into a fall. Rapier only snaps
    // from a grounded start, so jumps and falls are unaffected.
    if (swimming) this.characterController.disableSnapToGround();
    else {
      this.characterController.enableSnapToGround(
        this._slide.snapDistance(Math.hypot(moveX, moveZ))
      );
      if (this._onGround) moveY -= GROUND_STICK;
    }

    const desiredMove = new RapierVector3(moveX, moveY, moveZ);

    this.characterController.computeColliderMovement(
      this.collider,
      desiredMove
    );

    const correctedMovement = this.characterController.computedMovement();
    const impact = impactDamage(
      this._slide.collide(
        moveX,
        moveZ,
        correctedMovement.x,
        correctedMovement.z,
        dt
      )
    );
    if (impact > 0 && alive && !held) {
      vitals.health -= impact;
      sounds?.impact();
    }

    if (swimming && alive && !held && Number.isNaN(this._climbTo)) {
      this._climbTime = 0;
      this._climbTo = this.ledgeAhead(
        body.x,
        body.z,
        feet,
        moveX,
        moveZ,
        correctedMovement.x,
        correctedMovement.z
      );
    }

    const controllerGrounded = this.characterController.computedGrounded();

    const fallSpeed = -this.verticalVelocity;
    const hurt = alive && controllerGrounded && fallSpeed > FALL_HURT_FROM;
    if (hurt) {
      vitals.health -= fallDamage(fallSpeed);
      this.hurtSpeed = fallSpeed * VELOCITY_TO_SPEED;
    }

    this._onGround =
      controllerGrounded && this.verticalVelocity <= 0.0 && !swimming;
    if (this._onGround && this.verticalVelocity < 0)
      this.verticalVelocity = 0.0;
    const freefall = this._onGround || swimming ? 0 : freefallShare(fallSpeed);
    water.freefall = freefall;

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
      vitals.health -= slideDamage(
        Math.hypot(this._slide.velocityX, this._slide.velocityZ),
        delta,
        this._slip
      );

    const pos = this.capsuleBody.translation();
    if (alive) this._eye = easeEye(this._eye, eyeHeight, delta);
    else {
      // A swimmer's body floats; one on land falls to lie on the ground.
      const lying = swimming ? eyeHeight : LYING_EYE;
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
    this.player.cameraController.camera.transform.position.set(
      pos.x,
      camY,
      pos.z
    );
    this.feetY = pos.y - (swimming ? SWIM_HALF_EXTENT : CAPSULE_HALF_EXTENT);
    water.see(camY);

    // The player fills in the stats and plays the sounds after the vitals update.
    if (!sounds || !alive) return;
    const s = sounds.state;
    s.x = nextX;
    s.y = nextY - (swimming ? SWIM_HALF_EXTENT : CAPSULE_HALF_EXTENT);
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
    s.swimming = swimming;
    s.immersion = water.immersion;
    s.waterDepth = water.depth;
    s.cameraUnderWater = water.cameraUnderWater;
    s.crouching = this.crouching;
    s.sprinting = walk.sprinting;
    s.pushing = input.pushing;
    s.diving = input.diving;
    s.rising = input.rising;
    s.ground = terrain;
  }

  /**
   * God mode's step: W and S along the camera's look, A and D sideways, Space
   * and C straight up and down, at GOD_SPEED_SHARE times walking pace. The
   * capsule still collides, but nothing pulls it down, and neither hunger nor
   * oxygen fall.
   */
  private fly(delta: f32, terrain: TerrainRenderer | null): void {
    const input = this.player.input;
    const water = this.water;
    const wasSwimming = water.swimming;
    water.leave();
    if (wasSwimming) {
      const p = this.capsuleBody.translation();
      this.resizeForSwimming(false, p.y - SWIM_HALF_EXTENT, -Infinity);
    }
    this.crouching = false;
    this.verticalVelocity = 0;
    input.jumpRequested = false;
    this.grounded = false;
    this.stopMotion();
    water.calmFall();
    this.player.vitals.oxygen.reset();

    const sinYaw = Math.sin(input.yaw);
    const cosYaw = Math.cos(input.yaw);
    const sinPitch = Math.sin(input.pitch);
    const cosPitch = Math.cos(input.pitch);
    const forward =
      (input.movingForward ? 1 : 0) - (input.movingBackward ? 1 : 0);
    const right = (input.movingRight ? 1 : 0) - (input.movingLeft ? 1 : 0);
    const up = (input.upHeld ? 1 : 0) - (input.downHeld ? 1 : 0);
    const speed =
      (MOVE_SPEED *
        GOD_SPEED_SHARE *
        (input.sprinting ? RUN_MULTIPLIER : 1.0) *
        (input.slowHeld ? GOD_SLOW_SHARE : 1.0)) /
      0.5;
    const pushing = forward !== 0 || right !== 0 || up !== 0;
    const t = 1 - Math.exp(-delta / (pushing ? GOD_SPEED_UP : GOD_GLIDE));
    const aimX = (-sinYaw * cosPitch * forward + cosYaw * right) * speed;
    const aimY = (sinPitch * forward + up) * speed;
    const aimZ = (-cosYaw * cosPitch * forward - sinYaw * right) * speed;
    this._flyX += (aimX - this._flyX) * t;
    this._flyY += (aimY - this._flyY) * t;
    this._flyZ += (aimZ - this._flyZ) * t;

    const move = this._flyMove;
    move.x = this._flyX * delta;
    move.y = this._flyY * delta;
    move.z = this._flyZ * delta;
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

    this._eye = easeEye(this._eye, STANDING_EYE_HEIGHT, delta);
    const camY = nextY + this._eye;
    this.player.cameraController.camera.transform.position.set(
      nextX,
      camY,
      nextZ
    );
    this.feetY = nextY - CAPSULE_HALF_EXTENT;
    water.sense(terrain, nextX, nextZ, this.feetY);
    water.see(camY);
    this.quietSounds(nextX, this.feetY, nextZ, terrain);
  }

  /**
   * Keeps the body where it is while the camera is away at (`x`, `y`, `z`):
   * the under-water view and mix follow the camera, and the body is silent.
   */
  watch(x: f32, y: f32, z: f32, terrain: TerrainRenderer | null): void {
    const water = this.water;
    water.sense(terrain, x, z, y);
    water.see(y);
    this.quietSounds(x, y, z, terrain);
  }

  /** Fills the sound state for a body that only floats where it is put, so
   *  the under-water mix follows the eye and nothing else plays. */
  private quietSounds(
    x: number,
    y: number,
    z: number,
    terrain: TerrainRenderer | null
  ): void {
    const sounds = this.player.sounds;
    if (!sounds) return;
    const s = sounds.state;
    s.x = x;
    s.y = y;
    s.z = z;
    s.moved = 0;
    s.onGround = false;
    s.grounded = false;
    s.slideX = 0;
    s.slideZ = 0;
    s.climbing = false;
    s.fallSpeed = 0;
    s.hurt = false;
    s.freefall = 0;
    s.entryVelocity = 0;
    s.swimming = false;
    s.immersion = 0;
    s.waterDepth = 0;
    s.cameraUnderWater = this.water.cameraUnderWater;
    s.crouching = false;
    s.sprinting = false;
    s.pushing = false;
    s.diving = false;
    s.rising = false;
    s.ground = terrain;
  }

  /**
   * The height a swimmer at (`x`, `z`) with feet at `feet` climbs to, when
   * their push (`moveX`, `moveZ`) was blocked down to (`madeX`, `madeZ`) by
   * a ledge in reach above the water; NaN otherwise.
   */
  private ledgeAhead(
    x: number,
    z: number,
    feet: number,
    moveX: number,
    moveZ: number,
    madeX: number,
    madeZ: number
  ): number {
    const wanted = Math.hypot(moveX, moveZ);
    if (wanted < 1e-5 || Math.hypot(madeX, madeZ) > wanted * LEDGE_BLOCKED)
      return NaN;
    const surface = this.water.sample.surface;
    const reach = CAPSULE_RADIUS + LEDGE_PROBE;
    const top = this.ground.heightUnder(
      x + (moveX / wanted) * reach,
      z + (moveZ / wanted) * reach,
      surface + LEDGE_REACH
    );
    return top === null ? NaN : ledgeClimb(top, feet, surface);
  }

  /**
   * Shrinks the capsule to the swimmer's as they start to swim, keeping its
   * top and the eye where they are, and grows it back as they stand, reaching
   * down as far as the bed under `feet` allows so the eye rises no more than
   * it must.
   */
  private resizeForSwimming(
    swimming: boolean,
    feet: number,
    bed: number
  ): void {
    const p = this.capsuleBody.translation();
    let shift = SWIM_CENTRE_SHIFT;
    if (!swimming) {
      const room = feet - (bed + STAND_BED_CLEARANCE);
      shift -= Math.min(2 * SWIM_CENTRE_SHIFT, Math.max(0, room));
    }
    this.collider.setHalfHeight(
      swimming ? SWIM_HALF_HEIGHT : CAPSULE_HALF_HEIGHT
    );
    _translation.x = p.x;
    _translation.y = p.y + shift;
    this._eye -= shift;
    this._deathEye -= shift;
    _translation.z = p.z;
    this.capsuleBody.setTranslation(_translation, true);
  }
}
