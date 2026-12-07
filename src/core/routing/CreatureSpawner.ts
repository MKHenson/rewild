import { IResource } from 'models';
import { Vector3 } from 'rewild-common';
import { createWaterQuerySample, resolveClimatePreset } from 'rewild-renderer';
import { BiomeProbe } from 'rewild-renderer/lib/renderers/terrain/BiomeProbe';
import { MetricOptions } from 'rewild-renderer/lib/metrics/MetricsRegistry';
import { Container, IAsset } from 'rewild-routing';
import { getCreaturePreset } from '../creatures/CreaturePresets';
import { getSchoolFishPreset } from '../creatures/SchoolFishPresets';
import {
  CreatureWorld,
  Habitat,
  SpawnRange,
  createHabitat,
  spawnRange,
} from '../creatures/Habitat';
import { CreatureGroup } from '../creatures/CreatureGroup';
import { HerdHome } from '../creatures/HerdHome';
import { packCentre } from '../creatures/modes/Hunt';
import {
  GroupRecord,
  HomeDrift,
  Population,
  PopulationSite,
  createHome,
} from '../creatures/Population';
import {
  DEFAULT_SPREAD,
  PlannedCreature,
  SPAWN_ID_PREFIX,
  SpawnBiome,
  hashString,
  mix,
} from '../creatures/SpawnPlanner';
import { TemplateLoader } from '../TemplateLoader';
import { Creature, createCreatureWorld } from './Creature';
import {
  SchoolAsset,
  takeSchoolSteerTime,
  takeSchoolSteered,
} from './SchoolAsset';
import { StateMachineData } from './Types';

/** Seconds between spawn checks. */
const CHECK_INTERVAL = 0.5;
/** School members live or loading at once, at most, apart from lone creatures. */
export const SCHOOL_BUDGET = 1000;
/** Metres within which placed creatures of one template share a home. */
export const PLACED_GROUP_RADIUS = 15;

const UP = new Vector3(0, 1, 0);
/** Salts a creature's id for the size it is drawn at. */
const SIZE_SALT = 0x5112e;
const SCHOOLS_METRIC: MetricOptions = {
  label: 'schools',
  group: 'counts',
  kind: 'count',
  order: 9,
};
const SCHOOL_MEMBERS_METRIC: MetricOptions = {
  label: 'school members',
  group: 'counts',
  kind: 'count',
  order: 10,
};
const SCHOOL_STEERED_METRIC: MetricOptions = {
  label: 'school members steered',
  group: 'counts',
  kind: 'count',
  order: 11,
};
const SCHOOL_STEER_METRIC: MetricOptions = {
  label: 'school steering',
  group: 'game',
  order: 0,
};
const _water = createWaterQuerySample();
const _range = { min: 0, max: 0 };
const _packCentre = new Vector3();

let active: CreatureSpawner | null = null;

/** The spawner of the running game, if one is mounted. */
export function getCreatureSpawner(): CreatureSpawner | null {
  return active;
}

/** One group, as `describe` reports it. */
export interface SpawnGroupReport {
  id: string;
  chunk: string;
  creature: string;
  /** Members alive. */
  members: number;
  state: string;
  distance: number;
  /** Metres inside which it spawns and past which it despawns. */
  spawnRadius: number;
  despawnRadius: number;
  /** m/s the home drifts. */
  drift: number;
  /** The home is resting in its settle and travel cycle. */
  resting: boolean;
  /** Metres the home has drifted from where the group spawned. */
  drifted: number;
}

/** One live creature, as `describe` reports it. */
export interface SpawnedCreatureReport {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  /** Ground height under it, or null where none is loaded. */
  ground: number | null;
  distance: number;
  visible: boolean;
  mode: string | null;
}

/** One live school, as `describe` reports it. */
export interface SpawnedSchoolReport {
  id: string;
  preset: string;
  members: number;
  state: string;
  /** Members that felt the player in the last steering step. */
  threatened: number;
  /** near steers every frame, far ten times a second, point moves as one. */
  lod: 'near' | 'far' | 'point';
  x: number;
  y: number;
  z: number;
  distance: number;
}

/** What a spawner is doing, for the debug console. */
export interface SpawnerReport {
  climate: string;
  player: [number, number, number] | null;
  playerChunk: string | null;
  heightsLoaded: boolean;
  biomes: Record<string, number>;
  /** The sea biomes over the water at the player; empty when dry. */
  seaBiomes: Record<string, number>;
  /** The water at the player, as the sea biomes read it. Null when dry. */
  water: { depth: number; shore: number; coverage: number } | null;
  live: number;
  /** Spawned school members live or loading, against SCHOOL_BUDGET. */
  schoolMembers: number;
  chunks: number;
  /** Slots whose group died, waiting to refill. */
  emptySlots: number;
  groups: SpawnGroupReport[];
  creatures: SpawnedCreatureReport[];
  /** Every live school in game, spawned or placed, nearest first. */
  schools: SpawnedSchoolReport[];
}

type GroupState = 'loading' | 'live' | 'failed';

/** The actors of one group while it is near the player. */
class SpawnGroup {
  state: GroupState = 'loading';
  creatures: Creature[] = [];
  /** Its creatures, as they steer by each other. */
  readonly flock = new CreatureGroup();
  school: SchoolAsset | null = null;
  /** Members it holds a place in the budget for. */
  readonly reserved: number;
  /** Set on despawn, so a late load can tell it is stale. */
  stale = false;
  /** A member was evading at the last home step. */
  spooked = false;

  constructor(readonly record: GroupRecord) {
    this.flock.level = 0.3 + Math.random() * 0.4;
    this.reserved = record.alive;
  }
}

/** Creatures placed in the level that share a home, moving as a spawned
 *  group of their template would. */
class PlacedGroup {
  readonly creatures: Creature[] = [];
  readonly flock = new CreatureGroup();
  /** A member was evading at the last home step. */
  spooked = false;

  constructor(readonly template: string, readonly home: HerdHome) {
    this.flock.level = 0.3 + Math.random() * 0.4;
  }
}

/**
 * Spawns the creatures of the population's groups near the player, and
 * despawns them when the player leaves. The group outlives its creatures:
 * its home keeps moving, and the members that died stay dead.
 */
export class CreatureSpawner extends Container implements PopulationSite {
  private data: StateMachineData | null = null;
  private world: CreatureWorld | null = null;
  private biomes: readonly SpawnBiome[] = [];
  private seaBiomes = new Set<string>();
  private population: Population | null = null;
  private readonly views = new Map<GroupRecord, SpawnGroup>();
  private readonly live: SpawnGroup[] = [];
  private readonly placed: PlacedGroup[] = [];
  private readonly adopted = new Set<Creature>();
  private readonly habitats = new Map<string, Habitat | null>();
  private readonly ranges = new Map<string, SpawnRange>();
  private readonly drifts = new Map<string, HomeDrift>();
  private readonly probe = new BiomeProbe();
  private readonly player = new Vector3();
  private timer = 0;
  /** Creatures live or loading. */
  private count = 0;
  /** Spawned school members live or loading. */
  private schoolMembers = 0;

  constructor(
    private readonly templateLoader: TemplateLoader,
    parentObject3D: IAsset
  ) {
    super('Spawned creatures', true, parentObject3D);
  }

  mount(): void {
    super.mount();
    const data = this.stateMachine?.data as StateMachineData | undefined;
    if (!data?.gameManager) return;
    this.data = data;
    this.world = createCreatureWorld(data);
    const climate = resolveClimatePreset(
      data.renderer.terrainRenderer.climatePreset
    );
    const sea = climate.sea?.biomes ?? [];
    this.biomes = [...climate.biomes, ...sea];
    this.seaBiomes = new Set(sea.map((b) => b.name));
    this.population = null;
    this.timer = 0;
    active = this;
  }

  unMount(): void {
    if (active === this) active = null;
    this.clear();
    this.data = null;
    this.world = null;
    super.unMount();
  }

  dispose(): void {
    if (active === this) active = null;
    this.clear();
    super.dispose();
  }

  onUpdate(delta: f32, total: u32): void {
    if (this.world) {
      this.timer -= delta;
      if (this.timer <= 0) {
        this.timer = CHECK_INTERVAL;
        this.removeGone();
        this.refresh();
      }
      this.driftHomes(delta);
      this.recordMetrics();
    }
    super.onUpdate(delta, total);
  }

  biomeWeight(name: string, x: number, z: number): number {
    const { data, world } = this;
    if (!data || !world) return 0;
    const terrain = data.renderer.terrainRenderer;
    if (this.seaBiomes.has(name)) {
      if (!world.sampleWater(x, z, _water)) return 0;
      // The share fades the bed from land to water through the handover. A
      // creature's habitat decides how shallow it lives, so only the split
      // between water biomes counts here.
      const share = this.probe.probeSea(terrain, x, z, _water);
      return share > 0 ? this.probe.seaWeightOf(name) / share : 0;
    }
    this.probe.probe(terrain, x, z);
    return this.probe.weightOf(name);
  }

  spawnRange(creature: string): SpawnRange {
    return this.ranges.get(creature) ?? spawnRange({ type: 'land' });
  }

  homeDrift(creature: string): HomeDrift | undefined {
    return this.drifts.get(creature);
  }

  /** Every group in the world, once the terrain is ready. */
  get groups(): Population | null {
    return this.population;
  }

  habitat(creature: string): Habitat | null {
    let habitat = this.habitats.get(creature);
    if (habitat !== undefined) return habitat;
    if (!this.world) return null;

    const template = this.templateLoader.templateLibrary.assets.find(
      (asset) => asset.name === creature
    );
    habitat = null;
    if (!template?.preset && !template?.school)
      console.warn(`Spawn rule creature '${creature}' is not a creature.`);
    else {
      const school = template.school
        ? getSchoolFishPreset(template.school)
        : null;
      const settings = school
        ? [school.habitat]
        : getCreaturePreset(template.preset!).habitat;
      if (school)
        this.drifts.set(creature, { drift: school.drift, cycle: school.cycle });
      habitat = createHabitat(settings, this.world);
      this.ranges.set(creature, spawnRange(settings[0]));
    }
    this.habitats.set(creature, habitat);
    return habitat;
  }

  describe(): SpawnerReport {
    const { world, data, player } = this;
    const terrain = data?.renderer.terrainRenderer ?? null;
    const report: SpawnerReport = {
      climate: terrain?.climatePreset ?? '',
      player: null,
      playerChunk: null,
      heightsLoaded: false,
      biomes: {},
      seaBiomes: {},
      water: null,
      live: this.count,
      schoolMembers: this.schoolMembers,
      chunks: 0,
      emptySlots: 0,
      groups: [],
      creatures: [],
      schools: [],
    };
    if (!world || !terrain || !world.playerPosition(player)) return report;

    report.player = [player.x, player.y, player.z];
    report.playerChunk = terrain.chunkIdAt(player.x, player.z);
    report.heightsLoaded = world.sampleHeight(player.x, player.z) !== null;
    const count = this.probe.probe(terrain, player.x, player.z);
    const climate = this.probe.climate!;
    for (let i = 0; i < count; i++)
      report.biomes[climate.biomes[this.probe.biomes![i]].name] =
        this.probe.weights![i];
    if (world.sampleWater(player.x, player.z, _water) && _water.wet) {
      report.water = {
        depth: Math.round(_water.depth * 10) / 10,
        shore: Math.round(_water.shore),
        coverage: Math.round(_water.coverage * 100) / 100,
      };
      this.probe.probeSea(terrain, player.x, player.z, _water);
      const seaBiomes = climate.sea?.biomes ?? [];
      for (let i = 0; i < seaBiomes.length; i++) {
        const weight = this.probe.seaWeights![i];
        if (weight > 0) report.seaBiomes[seaBiomes[i].name] = weight;
      }
    }

    const { population } = this;
    if (population) {
      report.chunks = population.chunks;
      for (const slot of population.slots) if (!slot.group) report.emptySlots++;
      for (const record of population.records) {
        const { home, slot } = record;
        const range = this.spawnRange(record.creature);
        report.groups.push({
          id: record.id,
          chunk: `${slot.cx},${slot.cy}`,
          creature: record.creature,
          members: record.alive,
          state: this.views.get(record)?.state ?? 'idle',
          distance: Math.round(
            Math.hypot(home.x - player.x, home.z - player.z)
          ),
          spawnRadius: range.spawn,
          despawnRadius: range.despawn,
          drift: home.speed,
          resting: home.resting,
          drifted:
            Math.round(
              Math.hypot(home.x - home.originX, home.z - home.originZ) * 10
            ) / 10,
        });
      }
    }
    report.groups.sort((a, b) => a.distance - b.distance);

    for (const creature of this.liveCreatures()) {
      const { position } = creature.transform;
      report.creatures.push({
        id: creature.id,
        name: creature.name,
        x: Math.round(position.x * 10) / 10,
        y: Math.round(position.y * 10) / 10,
        z: Math.round(position.z * 10) / 10,
        ground: world.sampleHeight(position.x, position.z),
        distance: Math.round(position.distanceTo(player)),
        visible: creature.skinned.visible,
        mode: creature.movement?.activeMode ?? null,
      });
    }

    for (const asset of this.liveSchools()) {
      const school = asset.school!;
      const { x, z } = school.home;
      report.schools.push({
        id: asset.id,
        preset: asset.presetName,
        members: school.count,
        state: school.state,
        threatened: school.threatened,
        lod: school.asPoint ? 'point' : school.far ? 'far' : 'near',
        x: Math.round(x * 10) / 10,
        y: Math.round(school.homeY * 10) / 10,
        z: Math.round(z * 10) / 10,
        distance: Math.round(Math.hypot(x - player.x, z - player.z)),
      });
    }
    return report;
  }

  /** Every live school in game, spawned or placed, nearest the player first. */
  liveSchools(): SchoolAsset[] {
    const schools: SchoolAsset[] = [];
    for (const asset of SchoolAsset.live) if (asset.school) schools.push(asset);
    if (this.world?.playerPosition(this.player)) {
      const { x, z } = this.player;
      const away = (asset: SchoolAsset) =>
        Math.hypot(asset.school!.home.x - x, asset.school!.home.z - z);
      schools.sort((a, b) => away(a) - away(b));
    }
    return schools;
  }

  /** Every live creature, nearest the player first. */
  liveCreatures(): Creature[] {
    const creatures: Creature[] = [];
    for (const group of this.live) creatures.push(...group.creatures);
    if (this.world?.playerPosition(this.player))
      creatures.sort(
        (a, b) =>
          a.transform.position.distanceTo(this.player) -
          b.transform.position.distanceTo(this.player)
      );
    return creatures;
  }

  /** The game data the spawner reads, while mounted. */
  get gameData(): StateMachineData | null {
    return this.data;
  }

  private refresh(): void {
    const { world, data, player } = this;
    if (!world || !data || !world.playerPosition(player)) return;
    const terrain = data.renderer.terrainRenderer;
    if (!terrain.chunkSize) return;

    const population = (this.population ??= new Population(
      terrain.seed,
      terrain.chunkSize,
      this.biomes,
      this,
      world
    ));
    this.adoptPlaced();
    population.planAround(player.x, player.z);
    population.update(CHECK_INTERVAL, player.x, player.z);

    const { records } = population;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const { home } = record;
      const range = this.spawnRange(record.creature);
      const distance = Math.hypot(home.x - player.x, home.z - player.z);
      const view = this.views.get(record);
      if (!view) {
        if (distance < range.spawn) this.spawn(record);
      } else if (
        view.state !== 'failed' &&
        distance > range.despawn &&
        this.nearestMember(view) > range.despawn
      )
        this.despawn(view);
    }
  }

  private spawn(record: GroupRecord): void {
    if (record.plan.school) {
      this.spawnSchool(record);
      return;
    }
    const group = new SpawnGroup(record);
    this.views.set(record, group);
    record.shown = true;
    this.count += group.reserved;

    const { home, plan, members } = record;
    const dx = home.x - plan.homeX;
    const dz = home.z - plan.homeZ;
    Promise.all(members.map((m) => this.createCreature(record, m, dx, dz)))
      .then((creatures) => {
        if (group.stale || !this.world) {
          for (const creature of creatures) creature.dispose();
          return;
        }
        group.creatures = creatures;
        group.state = 'live';
        this.live.push(group);
        const { flock } = group;
        flock.homeX = home.x;
        flock.homeZ = home.z;
        flock.speed = home.moving ? home.speed : 0;
        for (const creature of creatures) {
          this.addAsset(creature);
          this.parentObject3D.add(creature);
          creature.load();
          creature.mount();
          if (creature.movement) {
            creature.movement.homeX = home.x;
            creature.movement.homeZ = home.z;
            flock.join(creature.movement);
          }
        }
      })
      .catch((err) => this.failed(group, err));
  }

  /** Metres from the player to the group's nearest creature. */
  private nearestMember(group: SpawnGroup): number {
    const { creatures } = group;
    let nearest = Infinity;
    for (let i = 0; i < creatures.length; i++) {
      const p = creatures[i].transform.position;
      nearest = Math.min(
        nearest,
        Math.hypot(p.x - this.player.x, p.z - this.player.z)
      );
    }
    return nearest;
  }

  private failed(group: SpawnGroup, err: unknown): void {
    console.error(err);
    if (group.stale) return;
    group.state = 'failed';
    group.record.shown = false;
    if (group.record.plan.school) this.schoolMembers -= group.reserved;
    else this.count -= group.reserved;
  }

  /** Waits while the school would go over SCHOOL_BUDGET. */
  private spawnSchool(record: GroupRecord): void {
    if (this.schoolMembers + record.size > SCHOOL_BUDGET) return;
    const group = new SpawnGroup(record);
    this.views.set(record, group);
    record.shown = true;
    this.schoolMembers += group.reserved;

    this.createSchool(record)
      .then((asset) => {
        if (group.stale || !this.world) {
          asset.dispose();
          return;
        }
        group.school = asset;
        group.state = 'live';
        this.live.push(group);
        this.addAsset(asset);
        this.parentObject3D.add(asset);
        asset.load();
        asset.mount();
      })
      .catch((err) => this.failed(group, err));
  }

  /** Removes the group's actors. Members whose bodies are dead leave the
   *  group, and a school keeps the members it has left. */
  private despawn(group: SpawnGroup): void {
    const { record } = group;
    this.views.delete(record);
    record.shown = false;
    if (group.state === 'failed') return;
    group.stale = true;
    if (record.plan.school) this.schoolMembers -= group.reserved;
    else this.count -= group.reserved;

    const population = this.population;
    const { school } = group;
    if (school) {
      const members = school.school;
      if (population && members && members.state !== 'waiting')
        population.setSize(record, members.count);
      this.parentObject3D.remove(school);
      this.removeAsset(school);
      school.dispose();
      group.school = null;
    }

    if (group.state === 'live') {
      const { creatures } = group;
      for (let i = 0; i < creatures.length; i++) {
        const creature = creatures[i];
        if (creature.vitals?.dead) population?.loseMember(record, creature.id);
        this.parentObject3D.remove(creature);
        this.removeAsset(creature);
        creature.dispose();
      }
      creatures.length = 0;
      group.flock.clear();
      const index = this.live.indexOf(group);
      if (index > -1) {
        this.live[index] = this.live[this.live.length - 1];
        this.live.pop();
      }
    }
  }

  /** Removes bodies that are gone, and their members from the group, and
   *  hands each school's members alive to its group. A group with none left
   *  despawns. Members keep their place in the budget until it does. */
  private removeGone(): void {
    const { live, population } = this;
    for (let i = live.length - 1; i >= 0; i--) {
      const group = live[i];
      const { creatures, record } = group;
      const members = group.school?.school;
      if (population && members && members.state !== 'waiting')
        population.setSize(record, members.count);
      for (let c = creatures.length - 1; c >= 0; c--) {
        const creature = creatures[c];
        if (!creature.vitals?.gone) continue;
        population?.loseMember(record, creature.id);
        this.parentObject3D.remove(creature);
        this.removeAsset(creature);
        creature.dispose();
        creatures.splice(c, 1);
      }
      if (population && !population.has(record) && !creatures.length)
        this.despawn(group);
    }
  }

  private driftHomes(dt: number): void {
    const { live, placed } = this;
    for (let i = 0; i < live.length; i++) {
      const group = live[i];
      // A school moves its own home.
      if (!group.school) this.moveHome(group.record.home, group, dt);
    }
    for (let i = 0; i < placed.length; i++)
      this.moveHome(placed[i].home, placed[i], dt);
  }

  /** Steps the home and hands it to the members. As a member starts to
   *  evade, the home moves on away from what spooked it, unless its evade
   *  settings say not to. While the group hunts as a pack, the home follows
   *  its hunters. */
  private moveHome(
    home: HerdHome,
    group: SpawnGroup | PlacedGroup,
    dt: number
  ): void {
    if (home.speed <= 0) return;
    const { creatures, flock } = group;
    let spooked: Creature | null = null;
    for (let c = 0; c < creatures.length; c++) {
      const creature = creatures[c];
      if (
        creature.movement?.activeMode === 'evade' &&
        creature.preset.movement.modes.evade?.spookGroup !== false
      ) {
        spooked = creature;
        break;
      }
    }
    if (spooked && !group.spooked) {
      const movement = spooked.movement!;
      const { modes } = spooked.preset.movement;
      // Clear of where it stops fleeing, with room to wander round home.
      const clear = (modes.evade?.release ?? 0) + (modes.wander?.radius ?? 0);
      if (movement.alarmTime > 0)
        home.disturb(movement.alarmX, movement.alarmZ, clear);
      else if (this.world?.playerPosition(this.player))
        home.disturb(this.player.x, this.player.z, clear);
    }
    group.spooked = !!spooked;
    if (packCentre(flock, _packCentre))
      home.follow(_packCentre.x, _packCentre.z, dt);
    else home.update(dt);
    flock.homeX = home.x;
    flock.homeZ = home.z;
    flock.speed = home.moving ? home.speed : 0;
    for (let c = 0; c < creatures.length; c++) {
      const movement = creatures[c].movement;
      if (!movement) continue;
      movement.homeX = home.x;
      movement.homeZ = home.z;
    }
  }

  /**
   * Gives each creature placed in the level a home that moves as its
   * template's spawn rule says. One within PLACED_GROUP_RADIUS of a placed
   * home of its template shares it. Lets go of creatures that are gone.
   */
  private adoptPlaced(): void {
    const { placed, adopted } = this;
    for (let g = placed.length - 1; g >= 0; g--) {
      const { creatures, flock } = placed[g];
      for (let c = creatures.length - 1; c >= 0; c--) {
        const creature = creatures[c];
        if (Creature.live.has(creature)) continue;
        if (creature.movement) flock.leave(creature.movement);
        adopted.delete(creature);
        creatures.splice(c, 1);
      }
      if (!creatures.length) {
        placed[g] = placed[placed.length - 1];
        placed.pop();
      }
    }

    for (const creature of Creature.live) {
      if (adopted.has(creature) || creature.id.startsWith(SPAWN_ID_PREFIX))
        continue;
      adopted.add(creature);
      const { movement } = creature;
      const template = creature.data?.templateId;
      const habitat = template ? this.habitat(template) : null;
      if (!movement || !template || !habitat) continue;

      const { x, z } = creature.transform.position;
      let group: PlacedGroup | null = null;
      for (const candidate of placed) {
        if (candidate.template !== template) continue;
        const { home } = candidate;
        if (Math.hypot(home.x - x, home.z - z) <= PLACED_GROUP_RADIUS) {
          group = candidate;
          break;
        }
      }
      if (!group) {
        const home = createHome(
          this.ruleFor(template),
          this.drifts.get(template),
          x,
          z,
          Math.random() * Math.PI * 2,
          habitat
        );
        group = new PlacedGroup(template, home);
        placed.push(group);
      }

      const { home, flock } = group;
      group.creatures.push(creature);
      movement.homeX = flock.homeX = home.x;
      movement.homeZ = flock.homeZ = home.z;
      flock.speed = home.moving ? home.speed : 0;
      flock.join(movement);
    }
  }

  /** The first spawn rule of the climate for the template, if any. */
  private ruleFor(template: string) {
    for (const biome of this.biomes)
      for (const rule of biome.creatures ?? [])
        if (rule.creature === template) return rule;
    return null;
  }

  private recordMetrics(): void {
    const metrics = this.data?.renderer.metrics;
    if (!metrics?.enabled) {
      takeSchoolSteerTime();
      takeSchoolSteered();
      return;
    }
    let schools = 0;
    let members = 0;
    for (const asset of SchoolAsset.live) {
      if (!asset.school) continue;
      schools++;
      members += asset.school.count;
    }
    metrics.record('counts.schools', schools, SCHOOLS_METRIC);
    metrics.record('counts.schoolMembers', members, SCHOOL_MEMBERS_METRIC);
    metrics.record(
      'counts.schoolSteered',
      takeSchoolSteered(),
      SCHOOL_STEERED_METRIC
    );
    metrics.record('game.schools', takeSchoolSteerTime(), SCHOOL_STEER_METRIC);
  }

  private async createSchool(record: GroupRecord): Promise<SchoolAsset> {
    const { data } = this;
    if (!data) throw new Error('The spawner is not mounted.');
    const { rule } = record.plan;
    const { home } = record;
    const resource: IResource = {
      id: record.id,
      name: rule.creature,
      type: 'actor',
      templateId: rule.creature,
      properties: [
        { type: 'count', value: record.size },
        { type: 'spread', value: rule.spread ?? DEFAULT_SPREAD },
      ],
    };
    const asset = await this.templateLoader.createResource(
      resource,
      data.renderer,
      data.gameManager
    );
    if (!(asset instanceof SchoolAsset)) {
      (asset as IAsset).dispose?.();
      throw new Error(`Spawn rule creature '${rule.creature}' is not a school.`);
    }
    asset.home = home;
    const ground = data.renderer.terrainRenderer.sampleHeight(home.x, home.z);
    asset.initialPosition.set(home.x, ground ?? 0, home.z);
    asset.initialRotation.setFromAxisAngle(UP, home.heading);
    return asset;
  }

  /** Spawns a planned creature moved by (dx, dz), as far as its home has
   *  travelled. Where that is outside the habitat, it spawns at the home. */
  private async createCreature(
    record: GroupRecord,
    planned: PlannedCreature,
    dx: number,
    dz: number
  ): Promise<Creature> {
    const { data, world } = this;
    if (!data || !world) throw new Error('The spawner is not mounted.');
    const template = record.creature;
    const habitat = this.habitat(template);
    let x = planned.x + dx;
    let z = planned.z + dz;
    if (habitat && !habitat.canBe(x, z)) {
      x = record.home.x;
      z = record.home.z;
    }
    let y = world.sampleHeight(x, z) ?? planned.y;
    if (habitat?.heightRange?.(x, z, _range))
      y = Math.max(_range.min, Math.min(_range.max, planned.y));
    const resource: IResource = {
      id: planned.id,
      name: template,
      type: 'actor',
      templateId: template,
    };
    const asset = await this.templateLoader.createResource(
      resource,
      data.renderer,
      data.gameManager
    );
    if (!(asset instanceof Creature)) {
      (asset as IAsset).dispose?.();
      throw new Error(`Spawn rule creature '${template}' is not a creature.`);
    }
    asset.initialPosition.set(x, y, z);
    asset.initialRotation.setFromAxisAngle(UP, planned.heading);
    const size = asset.preset.size;
    if (size) {
      const unit = (mix(hashString(planned.id), SIZE_SALT) >>> 0) / 4294967296;
      asset.transform.scale.setScalar(size[0] + unit * (size[1] - size[0]));
    }
    return asset;
  }

  private clear(): void {
    for (const group of [...this.views.values()]) this.despawn(group);
    for (const group of this.placed) group.flock.clear();
    this.placed.length = 0;
    this.adopted.clear();
    this.population = null;
    this.habitats.clear();
    this.ranges.clear();
    this.drifts.clear();
  }
}
