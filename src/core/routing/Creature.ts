import { Vector3 } from 'rewild-common';
import { ICreatureAnimation } from 'models';
import {
  SkinnedInstance,
  WaterQuerySample,
  getWaterTypeIndex,
  resolveClimatePreset,
} from 'rewild-renderer';
import { StateMachine } from 'rewild-routing';
import { CreaturePreset } from '../creatures/CreaturePresets';
import { FootPlant } from '../creatures/FootPlant';
import { CreatureWorld, createHabitat } from '../creatures/Habitat';
import { HeadLook } from '../creatures/HeadLook';
import { Damageable, DamageSource } from '../creatures/Health';
import { Prey, gamePrey } from '../creatures/Prey';
import { Sting } from '../creatures/Sting';
import { SurfaceSplash, splashRate } from '../creatures/SurfaceSplash';
import { Threat, gameThreats } from '../creatures/Threats';
import { IMovementMode, MovementSystem } from '../creatures/MovementSystem';
import { Hunt } from '../creatures/modes/Hunt';
import { Seek } from '../creatures/modes/Seek';
import { Shoal } from '../creatures/modes/Shoal';
import { Wander } from '../creatures/modes/Wander';
import { SwimDriver } from '../creatures/SwimDriver';
import { Vitals } from '../creatures/Vitals';
import { SkinnedAsset } from './SkinnedAsset';
import { StateMachineData } from './Types';

/** Splashes a second a lone fish at the surface makes, at full speed. */
export const LONE_SPLASH_RATE = 0.05;
/** Seconds between a lone fish's splashes, at least. */
const LONE_SPLASH_GAP = 1.5;

/** The world as creatures read it in game. */
export function createCreatureWorld(data: StateMachineData): CreatureWorld {
  const terrain = data.renderer.terrainRenderer;
  const player = data.player;
  return {
    sampleHeight: (x, z) => terrain.sampleHeight(x, z),
    sampleWater: (x, z, out: WaterQuerySample) =>
      terrain.waterQuery.sample(x, z, out),
    waterTypeIndex: (name) =>
      getWaterTypeIndex(resolveClimatePreset(terrain.climatePreset), name),
    playerPosition: (out: Vector3) => {
      if (!player?.asset) return false;
      out.copy(player.asset.transform.position);
      return true;
    },
    nearestThreat: (x, y, z, reach, out, ignore, kind) =>
      gameThreats.nearest(x, y, z, reach, out, ignore, kind),
    nearestPrey: (x, y, z, appetite, reach, out, range) =>
      gamePrey.nearest(x, y, z, appetite, reach, out, range),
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
  /** When it breaks the surface, if it swims. */
  splash: SurfaceSplash | null = null;
  /** Its template's name, which predators hunt it by. */
  kind = '';
  /** It as the dealer of a blow. */
  readonly source: DamageSource = {
    kind: 'creature',
    position: (out) => {
      out.copy(this.transform.position);
      return true;
    },
  };
  /** How others fear it, while alive in game, if its preset says they do. */
  readonly threat: Threat | null;
  /** It as something predators hunt. */
  readonly prey: Prey;

  private readonly hasLookChain: boolean;
  private readonly hasLegs: boolean;
  private lastMode: string | null = null;

  constructor(
    skinned: SkinnedInstance,
    animation: ICreatureAnimation,
    preset: CreaturePreset
  ) {
    super(skinned, animation);
    this.preset = preset;
    const huntable = (): boolean => Creature.live.has(this) && !this.dead;
    const { position } = this.transform;
    const hunts = preset.movement.modes.hunt?.prey;
    this.threat = preset.fright
      ? {
          fright: preset.fright,
          frightens: hunts ? (kind) => !!hunts[kind] : undefined,
          position: (out) => {
            if (!huntable()) return false;
            out.copy(position);
            return true;
          },
        }
      : null;
    const self = this;
    this.prey = {
      get kind() {
        return self.kind;
      },
      get count() {
        return huntable() ? 1 : 0;
      },
      position: (_i, out) => {
        if (!huntable()) return false;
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
      this.movement.threat = this.threat;
      this.movement.sounds = data.gameManager.creatureSounds;
      this.movement.length = this.skinned.chainLength * this.transform.scale.x;
      if (this.preset.driver === 'swim')
        this.splash = new SurfaceSplash(
          world,
          this.movement.length,
          LONE_SPLASH_GAP
        );
    }
    this.lastMode = null;
    this.movement.placeAt(this.initialPosition, this.initialRotation);
    this.swim?.reset(this.movement.heading, this.movement.pitch);
    this.vitals?.reset();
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

  /** Does nothing in the editor. */
  damage(amount: number, source: DamageSource): void {
    this.vitals?.damage(amount, source);
  }

  dispose(): void {
    Creature.live.delete(this);
    gamePrey.remove(this.prey);
    if (this.threat) gameThreats.remove(this.threat);
    super.dispose();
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
    if (movement.modes.shoal) modes.push(new Shoal(movement.modes.shoal));
    if (movement.modes.wander)
      modes.push(
        new Wander(
          movement.modes.wander,
          typeof radius === 'number' ? radius : undefined
        )
      );

    return new MovementSystem(
      movement,
      createHabitat(habitat, world),
      world,
      modes,
      this.animator
    );
  }
}
