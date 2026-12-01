import { Vector3 } from 'rewild-common';
import type { Renderer } from 'rewild-renderer';
import { harvestStack, ScatterPicks } from '../../inventory/Harvest';
import {
  Inventory,
  ItemStack,
  STARTING_ITEMS,
} from '../../inventory/Inventory';
import { loadInventoryArt } from '../../inventory/InventoryArt';
import { InventoryView } from '../../inventory/InventoryView';
import { itemDef } from '../../inventory/Items';
import { SMALL_PACK } from '../../inventory/Packs';
import { QuickBar } from '../../inventory/QuickBar';
import { WorldItem, WorldItems } from '../../inventory/WorldItems';
import { StateMachineData } from '../Types';
import type { Player } from './Player';
import { PlayerTargets, Target } from './PlayerTargets';

const _dropAt = new Vector3();

/**
 * What the player carries, and what they take and put down: the backpack's
 * view, the quick bar, the dropped items in the world, the scatter taken,
 * and the prompt for what the player aims at.
 *
 * Whatever the player takes goes onto stacks of the same item first, with no
 * view. What does not fit opens the backpack with it carried, so the player
 * places it.
 */
export class PlayerItems {
  /** What the player carries. It lasts for one play session. */
  readonly inventory = new Inventory(SMALL_PACK);
  private _view: InventoryView | null = null;
  private _world: WorldItems | null = null;
  private _aimed: Target | null = null;
  private _prompt: string | null = null;
  private _bar: QuickBar | null = null;
  private readonly _scatterPicks = new ScatterPicks();
  private readonly _targets: PlayerTargets;

  constructor(private readonly player: Player) {
    this._targets = new PlayerTargets(player);
  }

  /** True while the backpack is open. */
  get isOpen(): boolean {
    return !!this._view?.isOpen;
  }

  /** Makes the backpack's view and the dropped items, and starts a new game's inventory. */
  mount(renderer: Renderer): void {
    loadInventoryArt(renderer.ui.images);
    this._view ??= new InventoryView(renderer.ui, this.inventory, {
      use: (i) => this.use(i),
      drop: (stack) => this.drop(stack),
      // The view is closed already, so only the lock is left to do.
      onClose: (relock) => {
        if (relock) this.player.requestLock();
      },
    });
    if (!this._bar) {
      this._bar = new QuickBar(this.inventory);
      this.player.hud?.showAboveBars(this._bar.node);
    }
    this.inventory.onChange = () => {
      this._view?.refresh();
      this._bar?.refresh();
    };
    this.reset();
    this._world ??= new WorldItems(renderer);
    this._world.clear();
    this._scatterPicks.attach(renderer.terrainRenderer);
    this._scatterPicks.clear();
    this.aimAt(null);
  }

  unMount(): void {
    this._view?.close();
    this._world?.clear();
    this.aimAt(null);
  }

  dispose(): void {
    this._world?.dispose();
    this._world = null;
  }

  /** Opens the backpack and frees the mouse. */
  open(): void {
    const view = this._view;
    const player = this.player;
    if (!view || view.isOpen || player.dead) return;
    player.closeAssistant(false);
    player.input.release();
    view.open();
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Closes the backpack. With `relock`, it locks the mouse again. */
  close(relock = true): void {
    const view = this._view;
    if (!view?.isOpen) return;
    view.close();
    if (relock) this.player.requestLock();
  }

  /** Takes the dropped item out of the world, and keeps its stack. */
  pickUp(item: WorldItem): void {
    if (!this._view || !this._world || this.player.dead) return;
    this.keep(this._world.take(item));
    this.aimAt(null);
  }

  /** Takes what the player aims at: a dropped item, a scatter instance or a body. */
  takeAimed(): void {
    const target = this._aimed;
    if (!target || !this._view || this.player.dead) return;
    if (target.kind === 'item') {
      this.pickUp(target.item);
      return;
    }
    if (target.kind === 'scatter') {
      const terrain = this.data?.renderer?.terrainRenderer;
      if (terrain) this._scatterPicks.attach(terrain);
      if (!this._scatterPicks.pick(target.cx, target.cy, target.key)) return;
      this._targets.forget();
    } else if (!target.creature.takeBody()) return;
    this.keep(harvestStack(target.harvest));
    this.aimAt(null);
  }

  /**
   * Keeps a stack the player took: onto stacks of the same item, with a note
   * on the HUD. What is left opens the backpack with it carried.
   */
  keep(stack: ItemStack): void {
    const rest = this.inventory.stackOnto(stack);
    const kept = stack.count - (rest?.count ?? 0);
    if (kept > 0) this.player.hud?.notify(`+${kept} ${itemDef(stack.id).name}`);
    if (!rest) return;
    this.open();
    this._view?.hold(rest);
  }

  /**
   * Puts the stack on the ground in front of the player, at a random turn.
   * False when its item has no model.
   */
  drop(stack: ItemStack): boolean {
    const world = this._world;
    if (!world || !this.player.movement.dropSpot(_dropAt)) return false;
    return world.drop(stack, _dropAt, Math.random() * Math.PI * 2);
  }

  /** Uses one of the item in slot `i` of the inventory. */
  use(i: number): boolean {
    if (this.player.dead) return false;
    return this.inventory.use(i, this.player.vitals);
  }

  /** Selects quick slot `j` and uses it, as its number key does. */
  useQuick(j: number): boolean {
    const bar = this._bar;
    const inventory = this.inventory;
    if (!bar || j >= inventory.quickSize || !inventory.quick(j)) return false;
    bar.select(j);
    const used = this.use(inventory.quickIndex(j));
    if (used) bar.flash(j);
    return used;
  }

  /** Uses the selected quick slot, as the gamepad's D-pad up does. */
  useSelectedQuick(): boolean {
    return this._bar ? this.useQuick(this._bar.selected) : false;
  }

  /** Moves the quick slot selection to the next filled slot, left or right. */
  moveQuick(step: -1 | 1): void {
    this._bar?.move(step);
  }

  /** Fades the quick bar's flashes, and labels it for the device in use. Call it each frame. */
  update(seconds: number): void {
    const bar = this._bar;
    if (!bar) return;
    bar.padLabels = this.player.input.usingPad;
    bar.update(seconds);
  }

  /** Empties the inventory, puts on the small pack and gives the starting items. */
  reset(): void {
    this.inventory.clear();
    this.inventory.setPack(SMALL_PACK);
    for (const stack of STARTING_ITEMS) this.inventory.add(stack);
    this._view?.build();
  }

  /** Finds what the player aims at, and names it on the HUD. */
  aim(seconds: number): void {
    const player = this.player;
    const input = player.input;
    const free = input.locked && !player.dead && !input.look?.target;
    const terrain = this.data?.renderer?.terrainRenderer;
    this.aimAt(
      free
        ? this._targets.aim(
            this._world,
            terrain?.enabled ? terrain : null,
            seconds
          )
        : null
    );
  }

  private get data(): StateMachineData | undefined {
    return this.player.stateMachine?.data as StateMachineData | undefined;
  }

  // Aims at the target and prompts for it, or clears the prompt.
  private aimAt(target: Target | null): void {
    this._aimed = target;
    const prompt = target ? this.promptFor(target) : null;
    if (prompt === this._prompt) return;
    this._prompt = prompt;
    this.player.hud?.setPrompt(prompt);
  }

  private promptFor(target: Target): string {
    const key = this.player.input.usingPad ? 'X' : 'E';
    if (target.kind === 'item') {
      const { id, count } = target.item.stack;
      const name = itemDef(id).name;
      return `${key}  Pick up ${count > 1 ? `${count} × ${name}` : name}`;
    }
    const { item, verb } = target.harvest;
    return `${key}  ${verb} ${itemDef(item).name}`;
  }
}
