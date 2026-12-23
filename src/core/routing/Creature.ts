import { Vector3 } from 'rewild-common';
import { ICreatureAnimation } from 'models';
import {
  SkinnedInstance,
  WaterQuerySample,
  getWaterTypeIndex,
  resolveClimatePreset,
} from 'rewild-renderer';
import { StateMachine } from 'rewild-routing';
import {
  isDawn,
  wrapDegrees,
} from 'rewild-renderer/lib/atmosphere/DayNightCycle';
import type { ParticleEffect } from 'rewild-renderer';
import { Bleeding } from '../creatures/Bleeding';
import { Breathing } from '../creatures/Breathing';
import { Calls } from '../creatures/Calls';
import { CreaturePreset, MovementSettings } from '../creatures/CreaturePresets';
import { FootPlant } from '../creatures/FootPlant';
import { CreatureWorld, createHabitat } from '../creatures/Habitat';
import { HeadLook } from '../creatures/HeadLook';
import { Damageable, DamageSource } from '../creatures/Health';
import { Prey, gamePrey } from '../creatures/Prey';
import { Sting } from '../creatures/Sting';
import { SurfaceChurn } from '../creatures/SurfaceChurn';
import { SurfaceSplash, splashRate } from '../creatures/SurfaceSplash';
import { Threat, gameThreats } from '../creatures/Threats';
import { IMovementMode, MovementSystem } from '../creatures/MovementSystem';
import { Leap } from '../creatures/actions/Leap';
import { SpyHop } from '../creatures/actions/SpyHop';
import { TailSlap } from '../creatures/actions/TailSlap';
import { Filter } from '../creatures/modes/Filter';
import { Inspect } from '../creatures/modes/Inspect';
import { Hunt } from '../creatures/modes/Hunt';
import { Play } from '../creatures/modes/Play';
import { Seek } from '../creatures/modes/Seek';
import { Roam } from '../creatures/modes/Roam';
import { Tow, towOf } from '../creatures/modes/Tow';
import { Wander } from '../creatures/modes/Wander';
import { SwimDriver } from '../creatures/SwimDriver';
import { Vitals } from '../creatures/Vitals';
import {
  BLOW_EFFECT,
  PARTICLE_EFFECTS,
  throwSplash,
} from '../effects/ParticleEffects';
import { SkinnedAsset } from './SkinnedAsset';
import { StateMachineData } from './Types';

/** Splashes a second a lone fish at the surface makes, at full speed. */
export const LONE_SPLASH_RATE = 0.05;
/** Seconds between a lone fish's splashes, at least. */
const LONE_SPLASH_GAP = 1.5;
/** Metres long a body is whose splash at SPLASH_SPEED is the splash effect
 *  at scale 1. */
const SPLASH_LENGTH = 6;
const SPLASH_SPEED = 8;

const _bleedAt = new Vector3();

/** The world as creatures read it in game. */
export function createCreatureWorld(data: StateMachineData): CreatureWorld {
  const terrain = data.renderer.terrainRenderer;
  const sky = data.renderer.sky;
  const player = data.player;
  return {
    sampleHeight: (x, z) => terrain.sampleHeight(x, z),
    sampleWater: (x, z, out: WaterQuerySample, probe?: number) =>
      terrain.waterQuery.sample(x, z, out, probe),
    troughDepth: (water: WaterQuerySample) =>
      terrain.troughDepth(water.typeWeights),
    acquireProbe: () => terrain.waterQuery.acquireProbe(),
    releaseProbe: (probe) => terrain.waterQuery.releaseProbe(probe),
    waterTypeIndex: (name) =>
      getWaterTypeIndex(resolveClimatePreset(terrain.climatePreset), name),
    isMorning: () => {
      const elevation = sky?.skyRenderer?.elevation;
      if (elevation === undefined) return false;
      return isDawn(elevation) || wrapDegrees(elevation) < 90;
    },
    playerPosition: (out: Vector3) => {
      if (!player?.asset) return false;
      out.copy(player.asset.transform.position);
      return true;
    },
    playerSeen: (out: Vector3) => {
      if (!player?.asset || player.following) return false;
      out.copy(player.asset.transform.position);
      return true;
    },
    nearestThreat: (x, y, z, reach, out, ignore, kind, predatorsOnly) =>
      gameThreats.nearest(x, y, z, reach, out, ignore, kind, predatorsOnly),
    nearestPrey: (x, y, z, appetite, reach, out, range, dive, taste) =>
      gamePrey.nearest(x, y, z, appetite, reach, out, range, dive, taste),
  };
}

/**
 * A skinned asset that moves on its own. In game it reads the world from the
 * state machine on mount and builds its movement system and vitals. In the
 * editor it only plays idle.
 */
export class Creature extends SkinnedAsset implements Damageable {
  /** Every creature mounted in game and not yet disposed. */
  static readonly live = new Set<Creature>();
  readonly preset: CreaturePreset;
  movement: MovementSystem | null = null;
  headLook: HeadLook | null = null;
  footPlant: FootPlant | null = null;
  swim: SwimDriver | null = null;
  vitals: Vitals | null = null;
  sting: Sting | null = null;
  breathing: Breathing | null = null;
  /** Bites left on its body for hunters to eat. */
  food = 0;
  calls: Calls | null = null;
  bleeding: Bleeding | null = null;
  private bloodEffect: ParticleEffect | null = null;
  private trailEffect: ParticleEffect | null = null;
  /** When it breaks the surface, if it swims. */
  splash: SurfaceSplash | null = null;
  /** Foam it churns where it breaks the surface; swimmers only. */
  churn: SurfaceChurn | null = null;
  /** Its template's name, which predators hunt it by. */
  kind = '';
  /** It as the dealer of a blow. */
  readonly source: DamageSource;
  /** How others fear it, while alive in game, if its preset says they do. */
  readonly threat: Threat | null;
  /** It as something predators hunt. */
  readonly prey: Prey;

  private readonly hasLookChain: boolean;
  private readonly hasLegs: boolean;
  private lastMode: string | null = null;
  private game: StateMachineData | null = null;

  constructor(
    skinned: SkinnedInstance,
    animation: ICreatureAnimation,
    preset: CreaturePreset
  ) {
    super(skinned, animation);
    this.preset = preset;
    const self = this;
    const huntable = (): boolean => Creature.live.has(this) && !this.dead;
    const edible = (): boolean =>
      Creature.live.has(this) && (!this.dead || this.biteable > 0);
    const { position } = this.transform;
    const hunts = preset.movement.modes.hunt?.prey;
    const filters = preset.movement.modes.filter?.prey;
    const eats =
      hunts || filters
        ? (kind: string) => !!hunts?.[kind] || !!filters?.[kind]
        : undefined;
    const { fright, smallFright = 1 } = preset;
    this.threat = fright
      ? {
          get fright() {
            return fright * (1 + (smallFright - 1) * self.youth());
          },
          frightens: eats,
          position: (out) => {
            if (!huntable()) return false;
            out.copy(position);
            return true;
          },
        }
      : null;
    this.prey = {
      get kind() {
        return self.kind;
      },
      get count() {
        return edible() ? 1 : 0;
      },
      position: (_i, out) => {
        if (!edible()) return false;
        out.copy(position);
        return true;
      },
      distance: (_i, x, y, z) =>
        Math.hypot(position.x - x, position.y - y, position.z - z),
      centre: (out) => this.prey.position(0, out),
      damage: (_i, amount, source) => {
        this.damage(amount, source);
        return this.dead;
      },
      get radius() {
        return self.bodyRadius;
      },
      hit: (_i, a, b, reach) => this.skinned.strokeHit(a, b, reach),
      take: () => this.takeBody(),
      bites: () => this.biteable,
      eat: () => this.eat(),
      hurt: () => (this.vitals ? 1 - this.vitals.health.share : 0),
      knock: (_i, dirX, dirZ, speed) => {
        if (!this.dead) this.movement?.knock(dirX, dirZ, speed);
      },
      grab: (_i, captor) => {
        const { movement } = this;
        if (!movement || this.dead || movement.captor) return false;
        movement.captor = captor;
        return true;
      },
      holds: (_i, captor) => this.movement?.captor === captor,
      letGo: (_i, captor) => {
        const { movement } = this;
        if (movement?.captor === captor) movement.captor = null;
      },
    };
    this.source = {
      kind: 'creature',
      position: (out) => {
        out.copy(position);
        return true;
      },
      prey: this.prey,
    };

    const chain = animation.bones?.lookAt;
    this.hasLookChain = !!chain && !!preset.lookAt;
    if (chain && preset.lookAt) skinned.setLookChain(chain);

    const legs = animation.bones?.legs;
    this.hasLegs = !!legs && !!preset.footIK;
    if (legs && preset.footIK) skinned.setLegs(legs);

    if (preset.driver === 'swim') {
      const spine = animation.bones?.spine;
      if (!spine || !preset.swim)
        throw new Error(
          `The swim driver needs the template's bones.spine and the preset's swim.`
        );
      skinned.setChain(spine, preset.swim);
    }
  }

  mount(): void {
    super.mount();
    const sm = this.stateMachine as StateMachine<StateMachineData> | null;
    const data = sm?.data;
    if (!data?.gameManager) return;
    this.game = data;

    if (!this.movement) {
      const world = createCreatureWorld(data);
      this.movement = this.createMovement(world);
      if (this.hasLookChain)
        this.headLook = new HeadLook(
          this.preset.lookAt!,
          this.skinned,
          this.transform,
          world
        );
      if (this.hasLegs)
        this.footPlant = new FootPlant(
          this.preset.footIK!,
          this.skinned,
          this.transform,
          world
        );
      this.vitals = new Vitals(
        this.preset,
        this.movement,
        this.skinned.chainLength * this.transform.scale.x,
        this.animator
      );
      if (this.preset.driver === 'swim')
        this.swim = new SwimDriver(
          this.preset.swim!,
          this.skinned.chainLength * this.transform.scale.x,
          this.skinned,
          this.animator
        );
      if (this.preset.sting)
        this.sting = new Sting(this.preset.sting, world, this.source);
      if (this.preset.breath)
        this.breathing = new Breathing(
          this.preset.breath,
          this.transform.scale.x
        );
      if (this.preset.calls) this.calls = new Calls(this.preset.calls);
      const { bleed } = this.preset;
      if (bleed) {
        const effect = PARTICLE_EFFECTS[bleed.effect];
        if (!effect)
          throw new Error(`No particle effect '${bleed.effect}' to bleed.`);
        const trail = bleed.trail ? PARTICLE_EFFECTS[bleed.trail] : effect;
        if (!trail)
          throw new Error(`No particle effect '${bleed.trail}' to bleed.`);
        this.bleeding = new Bleeding(bleed);
        this.bloodEffect = effect;
        this.trailEffect = trail;
      }
      this.movement.threat = this.threat;
      this.movement.sounds = data.gameManager.creatureSounds;
      this.movement.length = this.skinned.chainLength * this.transform.scale.x;
      this.movement.scale = this.transform.scale.x;
      this.movement.growth = 1 - this.youth();
      if (this.preset.leap) this.movement.leap = new Leap(this.preset.leap);
      if (this.preset.spyHop)
        this.movement.spyHop = new SpyHop(this.preset.spyHop);
      if (this.preset.tailSlap)
        this.movement.tailSlap = new TailSlap(
          this.preset.tailSlap,
          this.transform.scale.x
        );
      this.movement.onSplash = (x, y, z, speed) =>
        this.splashAt(x, y, z, speed);
      if (this.preset.driver === 'swim') {
        this.splash = new SurfaceSplash(
          world,
          this.movement.length,
          LONE_SPLASH_GAP
        );
        this.churn = new SurfaceChurn(world, this.movement.length);
      }
    }
    this.lastMode = null;
    this.movement.placeAt(this.initialPosition, this.initialRotation);
    this.swim?.reset(this.movement.heading, this.movement.pitch);
    this.vitals?.reset();
    this.bleeding?.reset();
    this.churn?.reset();
    this.food = this.bites;
    this.skinned.visible = true;
    this.kind = this.data?.templateId ?? this.name;
    if (this.movement) this.movement.kind = this.kind;
    Creature.live.add(this);
    gamePrey.add(this.prey);
    if (this.threat) gameThreats.add(this.threat);
  }

  get dead(): boolean {
    return this.vitals?.dead ?? false;
  }

  /** Its tow, which the player may hold on to, if its preset has one. */
  get tow(): Tow | null {
    return this.movement ? towOf(this.movement) : null;
  }

  /** Metres from its pivot to the furthest point of its body, in any pose. */
  get bodyRadius(): number {
    const reach = this.skinned.meshes[0]?.localBounds.max.x ?? 0;
    return reach * this.transform.scale.x;
  }

  /** True while its dead body lies in the world, for the player to take. */
  get bodyLies(): boolean {
    const vitals = this.vitals;
    return !!vitals?.dead && !vitals.gone;
  }

  /** Bites hunters can take of its body now: none while it lives. */
  get biteable(): number {
    return this.bodyLies ? this.food : 0;
  }

  /** Bites its body makes: its preset's `food`, grown with its scale. */
  get bites(): number {
    const food = this.preset.food ?? 1;
    return Math.max(1, Math.round(food * this.transform.scale.x));
  }

  /** A hunter's bite of its body: the share of a full-size body it was, so a
   *  larger body feeds more. The last takes the body away. */
  eat(): number {
    if (this.biteable <= 0) return 0;
    this.food--;
    if (this.food <= 0) this.takeBody();
    return this.transform.scale.x / this.bites;
  }

  /**
   * Takes the dead body out of the world, as the player picks it up. The
   * spawner removes it on its next update. False while it lives.
   */
  takeBody(): boolean {
    if (!this.bodyLies) return false;
    this.vitals!.gone = true;
    this.skinned.visible = false;
    return true;
  }

  /** Breaks the surface now and then near the player, and as it takes
   *  fright. */
  updateSplash(dt: number): void {
    const { splash, movement } = this;
    const sounds = movement?.sounds;
    if (!splash || !movement || !sounds) return;
    const mode = movement.activeMode;
    if (mode === 'evade' && this.lastMode !== 'evade') splash.startle();
    this.lastMode = mode;
    const { x, y, z } = movement;
    const rate = splashRate(LONE_SPLASH_RATE, movement.speed);
    if (splash.update(dt, x, y, z, rate))
      sounds.splash(x, splash.level, z, movement.length);
  }

  /** Churns foam where its body cuts the surface. */
  updateChurn(dt: number): void {
    const { churn, game, movement } = this;
    if (!churn || !game || !movement) return;
    const foam = game.renderer.terrainRenderer.surfaceFoam;
    if (foam) churn.update(dt, movement, foam);
  }

  /** Blows at the surface: a spout and its sound. */
  blow(): void {
    const { breathing, game, movement } = this;
    if (!breathing || !game) return;
    const { x, y, z } = breathing.blowAt;
    const size = breathing.settings.spout * this.transform.scale.x;
    game.renderer.particles.burst(BLOW_EFFECT, x, y, z, size);
    movement?.sounds?.blow(x, y, z, size);
  }

  /** Calls from its head end. */
  call(): void {
    const { calls, movement } = this;
    if (!calls || !movement?.sounds) return;
    const { x, y, z } = movement;
    movement.sounds.call(calls.settings.sound, x, y, z, this.transform.scale.x);
  }

  /** White water and its sound where its body breaks the surface at
   *  `speed` m/s, as a leap or a tail slap does. */
  splashAt(x: number, y: number, z: number, speed: number): void {
    const { game, movement } = this;
    if (!game || !movement) return;
    const { length } = movement;
    const size =
      (length / SPLASH_LENGTH) *
      Math.min(1.5, Math.max(0.3, speed / SPLASH_SPEED));
    throwSplash(game.renderer, x, y, z, size);
    movement.sounds?.hitWater(x, y, z, length, speed);
  }

  /** Bleeds a cloud `share` the size of a wound's. */
  bleed(share: number, trail = false): void {
    const { bleeding, game, movement } = this;
    const effect = trail ? this.trailEffect : this.bloodEffect;
    if (!bleeding || !effect || !game || !movement) return;
    const scale = bleeding.settings.size * share * this.transform.scale.x;
    const at = this.skinned.bodyCentre(_bleedAt);
    game.renderer.particles.burst(effect, at.x, at.y, at.z, scale);
  }

  /** Does nothing in the editor. */
  damage(amount: number, source: DamageSource): void {
    const { vitals } = this;
    if (!vitals || vitals.dead || amount <= 0) return;
    vitals.damage(amount, source);
    if (this.bleeding?.hurt(source)) this.bleed(1);
  }

  dispose(): void {
    if (this.movement) this.breathing?.stop(this.movement);
    this.vitals?.release();
    Creature.live.delete(this);
    gamePrey.remove(this.prey);
    if (this.threat) gameThreats.remove(this.threat);
    super.dispose();
  }

  /** 0 for the largest of its kind to 1 for the smallest. */
  private youth(): number {
    const { size } = this.preset;
    if (!size || size[1] <= size[0]) return 0.5;
    const share = (this.transform.scale.x - size[0]) / (size[1] - size[0]);
    return 1 - Math.max(0, Math.min(1, share));
  }

  /** Its movement for its size: turning quicker the smaller it is, by its
   *  preset's `nimble`, and swimming slower, by its `smallSpeed` and its
   *  `smallSprint`. */
  private sizedMovement(): MovementSettings {
    const { movement } = this.preset;
    const { nimble = 1, smallSpeed = 1, stamina } = movement;
    const { smallSprint = smallSpeed } = movement;
    if (nimble === 1 && smallSpeed === 1 && smallSprint === 1) return movement;
    const youth = this.youth();
    const times = 1 + (nimble - 1) * youth;
    const pace = 1 + (smallSpeed - 1) * youth;
    const sprint = 1 + (smallSprint - 1) * youth;
    return {
      ...movement,
      walkSpeed: movement.walkSpeed * pace,
      runSpeed: movement.runSpeed * sprint,
      cruiseSpeed:
        movement.cruiseSpeed === undefined
          ? undefined
          : movement.cruiseSpeed * pace,
      stamina: stamina && { ...stamina, easy: stamina.easy * pace },
      turnRate: movement.turnRate * times,
      acceleration: movement.acceleration * times * pace,
    };
  }

  private createMovement(world: CreatureWorld): MovementSystem {
    const { movement, habitat, attack } = this.preset;
    const radius = this.buildObjectFromProperties()?.radius;
    const modes: IMovementMode[] = [];
    if (movement.modes.hunt) {
      if (!attack) throw new Error(`The hunt mode needs the preset's attack.`);
      modes.push(new Hunt(movement.modes.hunt, attack, this.source));
    }
    if (movement.modes.evade)
      modes.push(new Seek('evade', movement.modes.evade, true));
    if (movement.modes.seek)
      modes.push(new Seek('seek', movement.modes.seek, false));
    if (movement.modes.inspect)
      modes.push(new Inspect(movement.modes.inspect, this.youth()));
    if (movement.modes.play)
      modes.push(new Play(movement.modes.play, this.source));
    if (movement.modes.filter)
      modes.push(new Filter(movement.modes.filter, this.source));
    if (movement.modes.tow) modes.push(new Tow(movement.modes.tow));
    if (movement.modes.roam) modes.push(new Roam(movement.modes.roam));
    if (movement.modes.wander)
      modes.push(
        new Wander(
          movement.modes.wander,
          typeof radius === 'number' ? radius : undefined
        )
      );

    return new MovementSystem(
      this.sizedMovement(),
      createHabitat(habitat, world),
      world,
      modes,
      this.animator
    );
  }
}
