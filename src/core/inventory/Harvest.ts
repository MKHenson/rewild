import type {
  ScatterKillSet,
  ScatterKillSetProvider,
} from 'rewild-renderer/lib/renderers/terrain/ScatterKillSet';
import type { TerrainRenderer } from 'rewild-renderer/lib/renderers/terrain/TerrainRenderer';
import { ItemStack } from './Inventory';

/** What the player gets from a scatter instance or a body, and the word for taking it. */
export interface Harvest {
  /** The item's id. */
  item: string;
  count: number;
  /** The prompt's verb, such as `Pick`. */
  verb: string;
}

/**
 * The scatter the player takes whole, by scatter layer: plants now, and
 * rocks and other things later. Taking one removes it.
 */
export const SCATTER_HARVESTS: ReadonlyMap<string, Harvest> = new Map([
  ['cardinal_flower_01', { item: 'cardinal_flower', count: 1, verb: 'Pick' }],
]);

/** The creatures the player takes whole once dead, by template name. */
export const BODY_HARVESTS: ReadonlyMap<string, Harvest> = new Map([
  ['trout', { item: 'trout', count: 1, verb: 'Take' }],
  ['sardine-school', { item: 'sardine', count: 1, verb: 'Take' }],
  ['sardine-shoal', { item: 'sardine', count: 1, verb: 'Take' }],
  ['mackerel-school', { item: 'mackerel', count: 1, verb: 'Take' }],
  ['minnow-school', { item: 'minnow', count: 1, verb: 'Take' }],
  ['crab', { item: 'crab', count: 1, verb: 'Take' }],
]);

/** The scatter layers the player can take from. */
export const SCATTER_LAYERS: ReadonlySet<string> = new Set(
  SCATTER_HARVESTS.keys()
);

/** The stack a harvest gives. */
export function harvestStack(harvest: Harvest): ItemStack {
  return { id: harvest.item, count: harvest.count };
}

/**
 * The scatter the player has taken this play session. A taken instance does
 * not come back. The terrain forgets a chunk's removed instances when the chunk
 * streams out, so this list outlives the chunks and adds its picks back as a
 * chunk reads its saved ones. It never writes the level's saved picks.
 */
export class ScatterPicks {
  private readonly picks = new Map<string, Set<number>>();
  private terrain: TerrainRenderer | null = null;
  private wrapper: ScatterKillSetProvider | null = null;

  /**
   * Adds the session's picks to each chunk the terrain reads from now on.
   * A level load sets the terrain's own reader again, so call it before each
   * pick, and it wraps the new reader.
   */
  attach(terrain: TerrainRenderer): void {
    this.terrain = terrain;
    if (this.wrapper && terrain.scatterKillProvider === this.wrapper) return;
    const saved = terrain.scatterKillProvider;
    this.wrapper = async (cx, cy) => {
      const kills = saved ? await saved(cx, cy) : null;
      const picked = this.picks.get(`${cx},${cy}`);
      if (!picked?.size) return kills;
      const merged: ScatterKillSet = new Set(kills ?? []);
      for (const key of picked) merged.add(key);
      return merged;
    };
    terrain.scatterKillProvider = this.wrapper;
  }

  /**
   * Removes the scatter instance from the world. False when its chunk is not ready,
   * so the player gets nothing and can try again.
   */
  pick(cx: number, cy: number, key: number): boolean {
    if (!this.terrain?.pluckScatter(cx, cy, key)) return false;
    const chunk = `${cx},${cy}`;
    let set = this.picks.get(chunk);
    if (!set) this.picks.set(chunk, (set = new Set()));
    set.add(key);
    return true;
  }

  /** Puts every taken instance back, as a new game starts. */
  clear(): void {
    const terrain = this.terrain;
    for (const [chunk, keys] of this.picks) {
      const [cx, cy] = chunk.split(',').map(Number);
      for (const key of keys) terrain?.restoreScatter(cx, cy, key);
    }
    this.picks.clear();
  }
}
