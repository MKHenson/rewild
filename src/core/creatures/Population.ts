import { BiomeCreatures } from 'rewild-renderer';
import { CreatureWorld, Habitat, SpawnRange } from './Habitat';
import { HerdHome, HomeCycle } from './HerdHome';
import {
  PlannedCreature,
  PlannedGroup,
  SpawnBiome,
  SpawnSite,
  hashString,
  mix,
  placeGroup,
  planChunkSpawns,
  spawnRandom,
} from './SpawnPlanner';

/** Metres from the player inside which chunks plan, homes move and slots refill. */
export const SIM_RADIUS = 400;
/** Seconds an empty slot waits before it refills, least and most. */
export const REFILL_DELAY: [number, number] = [120, 300];
/** Places tried in its chunk each time a slot refills. */
export const REFILL_ATTEMPTS = 8;
/** Seconds a school that has lost members takes to grow back from one to its
 *  planned size, while the player is past its despawn radius. */
export const SCHOOL_REGROW_TIME = 600;
/** Chunk coordinates are packed into one number in this range either side of 0. */
const CHUNK_KEY_RANGE = 32768;
const HOME_SALT = 0x484f4d45;

/** How a creature's home moves when its rule leaves it out. */
export interface HomeDrift {
  drift: number;
  cycle?: HomeCycle;
}

/** What the population reads the world through, beside `CreatureWorld`. */
export interface PopulationSite extends SpawnSite {
  /** Where the creature's actors spawn and despawn. Read after `habitat`. */
  spawnRange(creature: string): SpawnRange;
  /** The creature's own home drift, for rules that leave it out. */
  homeDrift(creature: string): HomeDrift | undefined;
}

/**
 * A home that moves as the rule says, or as the creature's own drift says
 * where the rule leaves it out, joined at a random point of its cycle.
 */
export function createHome(
  rule: BiomeCreatures | null,
  drift: HomeDrift | undefined,
  x: number,
  z: number,
  heading: number,
  habitat: Habitat,
  random: () => number = Math.random
): HerdHome {
  const home = new HerdHome(
    x,
    z,
    heading,
    rule?.drift ?? drift?.drift ?? 0,
    habitat,
    random
  );
  home.cycle =
    rule?.settle && rule.travel
      ? { settle: rule.settle, travel: rule.travel }
      : drift?.cycle ?? null;
  home.joinCycle();
  return home;
}

export function chunkKey(cx: number, cy: number): number {
  return (cx + CHUNK_KEY_RANGE) * CHUNK_KEY_RANGE * 2 + (cy + CHUNK_KEY_RANGE);
}

/** A place in a chunk one group of a rule lives in. Refills when it dies. */
export class SpawnSlot {
  group: GroupRecord | null = null;
  /** Groups planned in it so far. */
  generation = 0;
  /** Seconds until it refills, while empty. */
  wait = 0;

  constructor(
    readonly id: string,
    readonly cx: number,
    readonly cy: number,
    readonly biome: string,
    readonly rule: BiomeCreatures
  ) {}
}

/** One group: its rule, its home, and the members still alive. */
export class GroupRecord {
  /** Lone members alive, where they were planned. Empty for a school. */
  readonly members: PlannedCreature[];
  /** School members alive. */
  size: number;
  /** Part of a member a school has grown back toward its next. */
  regrown = 0;
  /** Its actors move the home, so the population leaves it be. */
  shown = false;

  constructor(
    readonly id: string,
    readonly slot: SpawnSlot,
    readonly plan: PlannedGroup,
    readonly home: HerdHome
  ) {
    this.members = plan.members.slice();
    this.size = plan.school?.size ?? 0;
  }

  get creature(): string {
    return this.plan.rule.creature;
  }

  /** Members alive. */
  get alive(): number {
    return this.plan.school ? this.size : this.members.length;
  }
}

/**
 * Every group in the world, whether its creatures are spawned or not. A chunk
 * plans its groups from the seed once, as the player nears it. A group lives
 * until its last member dies, and its home keeps moving within SIM_RADIUS of
 * the player. Each planned group holds a slot, which refills after a delay
 * once its group is gone. Every change to a group goes through here.
 */
export class Population {
  readonly records: GroupRecord[] = [];
  readonly slots: SpawnSlot[] = [];
  private readonly planned = new Set<number>();

  constructor(
    private readonly seed: number,
    private readonly span: number,
    private readonly biomes: readonly SpawnBiome[],
    private readonly site: PopulationSite,
    private readonly world: CreatureWorld,
    private readonly random: () => number = Math.random
  ) {}

  /** Chunks planned so far. */
  get chunks(): number {
    return this.planned.size;
  }

  /** Plans each chunk within SIM_RADIUS of (x, z) once its heights load. */
  planAround(x: number, z: number): void {
    const { span } = this;
    const x0 = Math.round((x - SIM_RADIUS) / span);
    const x1 = Math.round((x + SIM_RADIUS) / span);
    const z0 = Math.round((z - SIM_RADIUS) / span);
    const z1 = Math.round((z + SIM_RADIUS) / span);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = z0; cy <= z1; cy++) this.planChunk(cx, cy);
  }

  /** Moves the homes no actors move, grows back schools that have lost
   *  members, and refills empty slots, near (x, z). */
  update(dt: number, x: number, z: number): void {
    const { records, slots, world } = this;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const { home, shown } = record;
      if (shown) continue;
      const away = Math.hypot(home.x - x, home.z - z);
      if (away > SIM_RADIUS) continue;
      if (world.sampleHeight(home.x, home.z) === null) continue;
      home.update(dt);
      if (away > this.site.spawnRange(record.creature).despawn)
        this.regrow(record, dt);
    }

    const { span } = this;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.group) continue;
      const away = Math.hypot(slot.cx * span - x, slot.cy * span - z);
      if (away > SIM_RADIUS) continue;
      slot.wait -= dt;
      if (slot.wait <= 0) this.refill(slot, x, z);
    }
  }

  /** Takes a dead lone member out of its group, and the group once empty. */
  loseMember(record: GroupRecord, id: string): void {
    const index = record.members.findIndex((m) => m.id === id);
    if (index < 0) return;
    record.members.splice(index, 1);
    if (!record.members.length) this.remove(record);
  }

  /** Sets a school's members alive, and removes it at none. */
  setSize(record: GroupRecord, size: number): void {
    record.size = Math.max(0, size);
    if (!record.size) this.remove(record);
  }

  /** Adds back a school's lost members, a little at a time. */
  private regrow(record: GroupRecord, dt: number): void {
    const full = record.plan.school?.size ?? 0;
    if (record.size >= full) {
      record.regrown = 0;
      return;
    }
    record.regrown += (dt * full) / SCHOOL_REGROW_TIME;
    const grown = Math.floor(record.regrown);
    if (grown <= 0) return;
    record.regrown -= grown;
    record.size = Math.min(full, record.size + grown);
  }

  /** Removes the group for good. Its slot refills after a delay. */
  remove(record: GroupRecord): void {
    const index = this.records.indexOf(record);
    if (index < 0) return;
    this.records[index] = this.records[this.records.length - 1];
    this.records.pop();
    const { slot } = record;
    if (slot.group === record) {
      slot.group = null;
      const [least, most] = REFILL_DELAY;
      slot.wait = least + this.random() * (most - least);
    }
  }

  /** Whether the group is still in the world. */
  has(record: GroupRecord): boolean {
    return record.slot.group === record;
  }

  /** The nearest group of the creature to (x, z), spawned or not. */
  nearest(creature: string, x: number, z: number): GroupRecord | null {
    let best: GroupRecord | null = null;
    let bestDistance = Infinity;
    for (const record of this.records) {
      if (record.creature !== creature) continue;
      const distance = Math.hypot(record.home.x - x, record.home.z - z);
      if (distance < bestDistance) {
        best = record;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Empties every slot's wait, so each refills at the next update. */
  hurryRefills(): void {
    for (const slot of this.slots) if (!slot.group) slot.wait = 0;
  }

  private planChunk(cx: number, cy: number): void {
    const key = chunkKey(cx, cy);
    if (this.planned.has(key)) return;
    const { span, world } = this;
    if (world.sampleHeight(cx * span, cy * span) === null) return;
    this.planned.add(key);

    const plans = planChunkSpawns(
      this.seed,
      cx,
      cy,
      span,
      this.biomes,
      this.site,
      world
    );
    for (const plan of plans) {
      if (this.crowded(plan)) continue;
      const id = plan.school?.id ?? plan.members[0].id;
      const slot = new SpawnSlot(id, cx, cy, plan.biome, plan.rule);
      this.slots.push(slot);
      this.add(slot, id, plan);
    }
  }

  /** Plans a new group in the slot's chunk, out of the player's sight. */
  private refill(slot: SpawnSlot, x: number, z: number): void {
    const { rule } = slot;
    const habitat = this.site.habitat(rule.creature);
    if (!habitat) return;

    const generation = slot.generation;
    const id = `${slot.id}~${generation}`;
    const random = spawnRandom(
      this.seed,
      slot.cx,
      slot.cy,
      mix(hashString(slot.id), generation)
    );
    const { spawn } = this.site.spawnRange(rule.creature);
    const { span } = this;
    let member = 0;
    const nextId = () => `${id}:${member++}`;

    for (let attempt = 0; attempt < REFILL_ATTEMPTS; attempt++) {
      const plan = placeGroup(
        rule,
        slot.biome,
        habitat,
        random,
        (slot.cx - 0.5) * span,
        (slot.cy - 0.5) * span,
        span,
        this.site,
        this.world,
        nextId
      );
      if (!plan || Math.hypot(plan.homeX - x, plan.homeZ - z) < spawn)
        continue;
      if (this.crowded(plan)) continue;
      if (plan.school) plan.school.id = id;
      this.add(slot, id, plan);
      return;
    }
  }

  /** Whether the plan's home is within its kind's spacing of another group
   *  of its kind. */
  private crowded(plan: PlannedGroup): boolean {
    const { creature } = plan.rule;
    const { spacing } = this.site.spawnRange(creature);
    if (spacing <= 0) return false;
    for (const record of this.records) {
      if (record.creature !== creature) continue;
      const { home } = record;
      if (Math.hypot(home.x - plan.homeX, home.z - plan.homeZ) < spacing)
        return true;
    }
    return false;
  }

  private add(slot: SpawnSlot, id: string, plan: PlannedGroup): void {
    const { rule } = plan;
    const home = createHome(
      rule,
      this.site.homeDrift(rule.creature),
      plan.homeX,
      plan.homeZ,
      plan.heading,
      this.site.habitat(rule.creature)!,
      spawnRandom(this.seed, slot.cx, slot.cy, mix(hashString(id), HOME_SALT))
    );

    const record = new GroupRecord(id, slot, plan, home);
    slot.group = record;
    slot.generation++;
    this.records.push(record);
  }
}
