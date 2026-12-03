import { applyEffect, itemDef, ItemUser } from './Items';
import { PackDef } from './Packs';

/** Kilograms the player carries with no pack. */
export const BASE_CARRY = 20;
/** Quick slots the player has before clothes add more. */
export const QUICK_SLOTS = 4;

/** Some of one item. */
export interface ItemStack {
  id: string;
  count: number;
}

/**
 * The player's inventory as plain data: the pack worn, and the stack in each
 * slot. The pack's slots come first, then the quick slots, which the player
 * uses without opening the pack. It knows nothing of how it is drawn. Weight
 * past the capacity is allowed. The player then moves slower.
 */
export class Inventory {
  /** Kilograms the player carries before the pack adds to it. */
  baseCarry = BASE_CARRY;
  /** Called after any slot changes. */
  onChange: (() => void) | null = null;
  private _pack: PackDef;
  private _slots: (ItemStack | null)[];

  constructor(pack: PackDef, quickSlots = QUICK_SLOTS) {
    this._pack = pack;
    this._slots = new Array(pack.slots.length + quickSlots).fill(null);
  }

  get pack(): PackDef {
    return this._pack;
  }

  /** The pack's slots, then the quick slots. */
  get slots(): readonly (ItemStack | null)[] {
    return this._slots;
  }

  /** How many slots the pack has. */
  get packSize(): number {
    return this._pack.slots.length;
  }

  /** How many quick slots there are. */
  get quickSize(): number {
    return this._slots.length - this.packSize;
  }

  /** The slot index of quick slot `j`. */
  quickIndex(j: number): number {
    return this.packSize + j;
  }

  /** The stack in quick slot `j`, or null. */
  quick(j: number): ItemStack | null {
    return this._slots[this.quickIndex(j)] ?? null;
  }

  /** Kilograms the player can carry at full speed. */
  get capacity(): number {
    return this.baseCarry + this._pack.carry;
  }

  /** Kilograms carried. */
  get weight(): number {
    let kg = 0;
    for (const stack of this._slots)
      if (stack) kg += itemDef(stack.id).weight * stack.count;
    return kg;
  }

  get overweight(): boolean {
    return this.weight > this.capacity + 1e-6;
  }

  /** How many of the item the slots hold. */
  count(id: string): number {
    let n = 0;
    for (const stack of this._slots) if (stack?.id === id) n += stack.count;
    return n;
  }

  /**
   * Puts on another pack. The quick slots keep their stacks. Gives the stacks
   * that the new pack's fewer slots cannot hold.
   */
  setPack(pack: PackDef): ItemStack[] {
    const old = this._slots;
    const oldSize = this.packSize;
    const quick = old.slice(oldSize);
    this._pack = pack;
    this._slots = [
      ...pack.slots.map((_, i) => (i < oldSize ? old[i] : null)),
      ...quick,
    ];
    const spilled: ItemStack[] = [];
    for (let i = pack.slots.length; i < oldSize; i++) {
      const stack = old[i];
      if (!stack) continue;
      const rest = this.add(stack);
      if (rest) spilled.push(rest);
    }
    this.changed();
    return spilled;
  }

  /** Empties every slot. */
  clear(): void {
    this._slots.fill(null);
    this.changed();
  }

  /** Takes all of slot `i`, or half of its stack rounded up. */
  take(i: number, amount: 'all' | 'half' = 'all'): ItemStack | null {
    const stack = this._slots[i];
    if (!stack) return null;
    const count = amount === 'half' ? Math.ceil(stack.count / 2) : stack.count;
    const left = stack.count - count;
    this._slots[i] = left ? { id: stack.id, count: left } : null;
    this.changed();
    return { id: stack.id, count };
  }

  /** Takes one of slot `i`'s stack. False when it is empty. */
  takeOne(i: number): boolean {
    const stack = this._slots[i];
    if (!stack) return false;
    this._slots[i] =
      stack.count > 1 ? { id: stack.id, count: stack.count - 1 } : null;
    this.changed();
    return true;
  }

  /**
   * Puts the stack, or one of it, in slot `i`. A stack of the same item
   * merges up to the item's stack size. Another item swaps with it, unless
   * only one is put. Gives what stays carried, or null.
   */
  put(
    i: number,
    stack: ItemStack,
    amount: 'all' | 'one' = 'all'
  ): ItemStack | null {
    const there = this._slots[i];
    if (there && there.id !== stack.id) {
      if (amount === 'one') return stack;
      this._slots[i] = stack;
      this.changed();
      return there;
    }
    const room = itemDef(stack.id).stack - (there?.count ?? 0);
    const moved = Math.min(room, amount === 'one' ? 1 : stack.count);
    if (moved <= 0) return stack;
    this._slots[i] = { id: stack.id, count: (there?.count ?? 0) + moved };
    this.changed();
    const rest = stack.count - moved;
    return rest ? { id: stack.id, count: rest } : null;
  }

  /**
   * Moves all of slot `from` to slot `to`. It merges with the same item, or
   * swaps with another. What does not fit stays in `from`.
   */
  move(from: number, to: number): void {
    if (from === to) return;
    const stack = this.take(from);
    if (!stack) return;
    const rest = this.put(to, stack);
    if (rest) this.put(from, rest);
  }

  /**
   * Merges the stack into stacks of the same item, in the pack and the quick
   * slots. It fills no empty slot. Gives what is left, or null.
   */
  stackOnto(stack: ItemStack): ItemStack | null {
    let rest: ItemStack | null = { ...stack };
    for (let i = 0; rest && i < this._slots.length; i++)
      if (this._slots[i]?.id === rest.id) rest = this.fill(i, rest);
    return rest;
  }

  /**
   * Adds the stack: first to slot `prefer` when given, which can be a quick
   * slot, then to stacks of the same item in the pack, then to its empty
   * slots. Gives what does not fit, or null.
   */
  add(stack: ItemStack, prefer?: number): ItemStack | null {
    let rest: ItemStack | null = { ...stack };
    const size = this.packSize;
    if (prefer !== undefined && prefer < this._slots.length)
      rest = this.fill(prefer, rest);
    for (let i = 0; rest && i < size; i++)
      if (this._slots[i]?.id === rest.id) rest = this.fill(i, rest);
    for (let i = 0; rest && i < size; i++)
      if (!this._slots[i]) rest = this.fill(i, rest);
    return rest;
  }

  /** Uses one of the item in slot `i`. False when it is empty or cannot be used. */
  use(i: number, user: ItemUser): boolean {
    const stack = this._slots[i];
    if (!stack) return false;
    const use = itemDef(stack.id).use;
    if (!use) return false;
    applyEffect(use.effect, user);
    this._slots[i] =
      stack.count > 1 ? { id: stack.id, count: stack.count - 1 } : null;
    this.changed();
    return true;
  }

  // Merges into slot `i` when it is empty or holds the same item.
  private fill(i: number, stack: ItemStack): ItemStack | null {
    const there = this._slots[i];
    if (there && there.id !== stack.id) return stack;
    return this.put(i, stack);
  }

  private changed(): void {
    this.onChange?.();
  }
}

/** The items a new game starts with. */
export const STARTING_ITEMS: readonly ItemStack[] = [
  { id: 'apple', count: 2 },
  { id: 'sandwich', count: 1 },
];

/** The quick slots a new game starts with, in order. */
export const STARTING_QUICK: readonly ItemStack[] = [{ id: 'spear', count: 2 }];
