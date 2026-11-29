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
  DESPAWN_RADIUS,
  Habitat,
  SpawnRange,
  createHabitat,
  spawnRange,
} from '../creatures/Habitat';
import { CreatureGroup } from '../creatures/CreatureGroup';
import { DEFAULT_ROAM, HerdHome, HomeCycle } from '../creatures/HerdHome';
import {
  DEFAULT_SPREAD,
  PlannedCreature,
  PlannedGroup,
  SpawnBiome,
  SpawnSite,
  planChunkSpawns,
} from '../creatures/SpawnPlanner';
import { TemplateLoader } from '../TemplateLoader';
import { Creature, createCreatureWorld } from './Creature';
import { SchoolAsset, takeSchoolSteerTime } from './SchoolAsset';
import { StateMachineData } from './Types';

/** Seconds between spawn checks. */
const CHECK_INTERVAL = 0.5;
/** School members live or loading at once, at most, apart from lone creatures. */
export const SCHOOL_BUDGET = 1000;
/** Chunk coordinates are packed into one number in this range either side of 0. */
const CHUNK_KEY_RANGE = 32768;

const UP = new Vector3(0, 1, 0);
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
const SCHOOL_STEER_METRIC: MetricOptions = {
  label: 'school steering',
  group: 'cpu',
  order: 8,
};
const _water = createWaterQuerySample();

let active: CreatureSpawner | null = null;

/** The spawner of the running game, if one is mounted. */
export function getCreatureSpawner(): CreatureSpawner | null {
  return active;
}

/** One planned group, as `describe` reports it. */
export interface SpawnGroupReport {
  chunk: string;
  creature: string;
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
  groups: SpawnGroupReport[];
  creatures: SpawnedCreatureReport[];
  /** Every live school in game, spawned or placed, nearest first. */
  schools: SpawnedSchoolReport[];
}

type GroupState = 'idle' | 'loading' | 'live' | 'failed';

interface HomeDrift {
  drift: number;
  roam: number;
  cycle?: HomeCycle;
}

class SpawnGroup {
  state: GroupState = 'idle';
  creatures: Creature[] = [];
  /** Its creatures, as they steer by each other. */
  readonly flock = new CreatureGroup();
  school: SchoolAsset | null = null;
  /** Bumped on each spawn and despawn, so a late load can tell it is stale. */
  generation = 0;
  readonly home: HerdHome;

  /** A school preset's drift, roam and cycle stand in for those the rule
   *  leaves out. */
  constructor(
    readonly plan: PlannedGroup,
    habitat: Habitat,
    readonly range: SpawnRange,
    defaults: HomeDrift | undefined
  ) {
    const { rule } = plan;
    this.home = new HerdHome(
      plan.homeX,
      plan.homeZ,
      plan.heading,
      rule.drift ?? defaults?.drift ?? 0,
      rule.roam ?? defaults?.roam ?? DEFAULT_ROAM,
      habitat
    );
    this.home.cycle =
      rule.settle && rule.travel
        ? { settle: rule.settle, travel: rule.travel }
        : defaults?.cycle ?? null;
    this.flock.level = 0.3 + Math.random() * 0.4;
  }
}

function chunkKey(cx: number, cy: number): number {
  return (cx + CHUNK_KEY_RANGE) * CHUNK_KEY_RANGE * 2 + (cy + CHUNK_KEY_RANGE);
}

/**
 * Spawns the creatures the biomes' rules plan near the player, and despawns
 * them when the player leaves. Each chunk plans its groups once, when its
 * heights load, so it gives the same creatures each time. A group's animals
 * share its home, which drifts when the rule says so.
 */
export class CreatureSpawner extends Container implements SpawnSite {
  private data: StateMachineData | null = null;
  private world: CreatureWorld | null = null;
  private biomes: readonly SpawnBiome[] = [];
  private seaBiomes = new Set<string>();
  private readonly chunks = new Map<number, SpawnGroup[]>();
  private readonly live: SpawnGroup[] = [];
  private readonly habitats = new Map<string, Habitat | null>();
  private readonly ranges = new Map<string, SpawnRange>();
  private readonly drifts = new Map<string, HomeDrift>();
  /** Metres from the player chunks are planned to: the furthest despawn
   *  radius of any habitat seen. */
  private reach = DESPAWN_RADIUS;
  private readonly probe = new BiomeProbe();
  private readonly player = new Vector3();
  private timer = 0;
  /** Creatures live or loading. */
  private count = 0;
  /** Spawned school members live or loading. */
  private schoolMembers = 0;
  private nearX0 = 0;
  private nearX1 = 0;
  private nearZ0 = 0;
  private nearZ1 = 0;
  private span = 0;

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
        this.drifts.set(creature, {
          drift: school.drift,
          roam: school.roam,
          cycle: school.cycle,
        });
      habitat = createHabitat(settings, this.world);
      const range = spawnRange(settings[0]);
      this.ranges.set(creature, range);
      this.reach = Math.max(this.reach, range.despawn);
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
      chunks: this.chunks.size,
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

    this.chunks.forEach((groups, key) => {
      const cx = Math.floor(key / (CHUNK_KEY_RANGE * 2)) - CHUNK_KEY_RANGE;
      const cy = (key % (CHUNK_KEY_RANGE * 2)) - CHUNK_KEY_RANGE;
      for (const group of groups)
        report.groups.push({
          chunk: `${cx},${cy}`,
          creature: group.plan.rule.creature,
          members: group.plan.school?.size ?? group.plan.members.length,
          state: group.state,
          distance: Math.round(
            Math.hypot(group.home.x - player.x, group.home.z - player.z)
          ),
          spawnRadius: group.range.spawn,
          despawnRadius: group.range.despawn,
          drift: group.home.speed,
          resting: group.home.resting,
          drifted:
            Math.round(
              Math.hypot(
                group.home.x - group.home.originX,
                group.home.z - group.home.originZ
              ) * 10
            ) / 10,
        });
    });
    report.groups.sort((a, b) => a.distance - b.distance);

    for (const creature of this.liveCreatures()) {
      const { position } = creature.transform;
      report.creatures.push({
        id: creature.id,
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
    const span = data.renderer.terrainRenderer.chunkSize;
    if (!span) return;

    this.span = span;
    const { reach } = this;
    this.nearX0 = Math.round((player.x - reach) / span);
    this.nearX1 = Math.round((player.x + reach) / span);
    this.nearZ0 = Math.round((player.z - reach) / span);
    this.nearZ1 = Math.round((player.z + reach) / span);
    this.chunks.forEach(this.dropIfFar);

    for (let cx = this.nearX0; cx <= this.nearX1; cx++)
      for (let cy = this.nearZ0; cy <= this.nearZ1; cy++) {
        const groups = this.chunkGroups(cx, cy);
        if (!groups) continue;
        for (let i = 0; i < groups.length; i++) this.updateGroup(groups[i]);
      }
  }

  private readonly dropIfFar = (groups: SpawnGroup[], key: number): void => {
    const cx = Math.floor(key / (CHUNK_KEY_RANGE * 2)) - CHUNK_KEY_RANGE;
    const cy = (key % (CHUNK_KEY_RANGE * 2)) - CHUNK_KEY_RANGE;
    if (
      cx >= this.nearX0 &&
      cx <= this.nearX1 &&
      cy >= this.nearZ0 &&
      cy <= this.nearZ1
    )
      return;
    // A group whose home drifted near the player outlives its chunk's range.
    let kept = false;
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      if (group.state === 'live' || group.state === 'loading')
        this.updateGroup(group);
      if (group.state === 'live' || group.state === 'loading') kept = true;
    }
    if (!kept) this.chunks.delete(key);
  };

  /** The chunk's groups, planned on first use. Null until its heights load. */
  private chunkGroups(cx: number, cy: number): SpawnGroup[] | null {
    const key = chunkKey(cx, cy);
    const cached = this.chunks.get(key);
    if (cached) return cached;

    const { world, data, span } = this;
    if (!world || !data) return null;
    if (world.sampleHeight(cx * span, cy * span) === null) return null;

    const plans = planChunkSpawns(
      data.renderer.terrainRenderer.seed,
      cx,
      cy,
      span,
      this.biomes,
      this,
      world
    );
    const groups = plans.map(
      (plan) =>
        new SpawnGroup(
          plan,
          this.habitat(plan.rule.creature)!,
          this.ranges.get(plan.rule.creature)!,
          this.drifts.get(plan.rule.creature)
        )
    );
    this.chunks.set(key, groups);
    return groups;
  }

  /** Spawns or despawns by the distance to where the home is now. */
  private updateGroup(group: SpawnGroup): void {
    const { home, range } = group;
    const distance = Math.hypot(
      home.x - this.player.x,
      home.z - this.player.z
    );
    if (group.state === 'idle') {
      if (distance < range.spawn) this.spawn(group);
    } else if (group.state !== 'failed' && distance > range.despawn)
      this.despawn(group);
  }

  private spawn(group: SpawnGroup): void {
    if (group.plan.school) {
      this.spawnSchool(group);
      return;
    }
    const { members, rule } = group.plan;
    const generation = ++group.generation;
    group.state = 'loading';
    group.home.joinCycle();
    this.count += members.length;

    const { home, plan } = group;
    const dx = home.x - plan.homeX;
    const dz = home.z - plan.homeZ;
    Promise.all(
      members.map((m) => this.createCreature(rule.creature, m, dx, dz))
    )
      .then((creatures) => {
        if (group.generation !== generation || !this.world) {
          for (const creature of creatures) creature.dispose();
          return;
        }
        group.creatures = creatures;
        group.state = 'live';
        this.live.push(group);
        const { home, flock } = group;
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
      .catch((err) => {
        console.error(err);
        if (group.generation !== generation) return;
        group.state = 'failed';
        this.count -= members.length;
      });
  }

  /** Stays idle while the school would go over SCHOOL_BUDGET. */
  private spawnSchool(group: SpawnGroup): void {
    const size = group.plan.school!.size;
    if (this.schoolMembers + size > SCHOOL_BUDGET) return;
    const generation = ++group.generation;
    group.state = 'loading';
    group.home.joinCycle();
    this.schoolMembers += size;

    this.createSchool(group)
      .then((asset) => {
        if (group.generation !== generation || !this.world) {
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
      .catch((err) => {
        console.error(err);
        if (group.generation !== generation) return;
        group.state = 'failed';
        this.schoolMembers -= size;
      });
  }

  private despawn(group: SpawnGroup): void {
    if (group.state !== 'loading' && group.state !== 'live') return;
    group.generation++;
    if (group.plan.school) this.schoolMembers -= group.plan.school.size;
    else this.count -= group.plan.members.length;

    if (group.school) {
      this.parentObject3D.remove(group.school);
      this.removeAsset(group.school);
      group.school.dispose();
      group.school = null;
    }

    if (group.state === 'live') {
      const { creatures } = group;
      for (let i = 0; i < creatures.length; i++) {
        const creature = creatures[i];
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
    group.state = 'idle';
  }

  /** Removes bodies that are gone. The group keeps their place in the
   *  budget until it despawns. */
  private removeGone(): void {
    const { live } = this;
    for (let i = 0; i < live.length; i++) {
      const { creatures } = live[i];
      for (let c = creatures.length - 1; c >= 0; c--) {
        const creature = creatures[c];
        if (!creature.vitals?.gone) continue;
        this.parentObject3D.remove(creature);
        this.removeAsset(creature);
        creature.dispose();
        creatures.splice(c, 1);
      }
    }
  }

  private driftHomes(dt: number): void {
    const { live } = this;
    for (let i = 0; i < live.length; i++) {
      const { home, creatures, school, flock } = live[i];
      // A school moves its own home.
      if (home.speed <= 0 || school) continue;
      home.update(dt);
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
  }

  private recordMetrics(): void {
    const metrics = this.data?.renderer.metrics;
    if (!metrics?.enabled) {
      takeSchoolSteerTime();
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
    metrics.record('cpu.schools', takeSchoolSteerTime(), SCHOOL_STEER_METRIC);
  }

  private async createSchool(group: SpawnGroup): Promise<SchoolAsset> {
    const { data } = this;
    if (!data) throw new Error('The spawner is not mounted.');
    const { rule, school, homeX, homeZ, heading } = group.plan;
    const resource: IResource = {
      id: school!.id,
      name: rule.creature,
      type: 'actor',
      templateId: rule.creature,
      properties: [
        { type: 'count', value: school!.size },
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
    asset.home = group.home;
    const ground = data.renderer.terrainRenderer.sampleHeight(homeX, homeZ);
    asset.initialPosition.set(homeX, ground ?? 0, homeZ);
    asset.initialRotation.setFromAxisAngle(UP, heading);
    return asset;
  }

  /** Spawns a planned creature moved by (dx, dz), as far as its home has drifted. */
  private async createCreature(
    template: string,
    planned: PlannedCreature,
    dx: number,
    dz: number
  ): Promise<Creature> {
    const { data } = this;
    if (!data) throw new Error('The spawner is not mounted.');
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
    asset.initialPosition.set(planned.x + dx, planned.y, planned.z + dz);
    asset.initialRotation.setFromAxisAngle(UP, planned.heading);
    return asset;
  }

  private clear(): void {
    this.chunks.forEach(this.despawnAll);
    this.chunks.clear();
    this.habitats.clear();
    this.ranges.clear();
    this.drifts.clear();
    this.reach = DESPAWN_RADIUS;
  }

  private readonly despawnAll = (groups: SpawnGroup[]): void => {
    for (let i = 0; i < groups.length; i++) this.despawn(groups[i]);
  };
}
