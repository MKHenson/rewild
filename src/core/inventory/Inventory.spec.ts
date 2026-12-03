import {
  BASE_CARRY,
  Inventory,
  QUICK_SLOTS,
  STARTING_ITEMS,
} from './Inventory';
import { ItemUser } from './Items';
import { gridSlots, PackDef, SMALL_PACK } from './Packs';

const apples = (count: number) => ({ id: 'apple', count });
const sandwiches = (count: number) => ({ id: 'sandwich', count });

function user(hunger = 50): ItemUser & { healed: number } {
  return {
    hunger,
    healed: 0,
    heal(amount) {
      this.healed += amount;
    },
  };
}

const TINY_PACK: PackDef = {
  ...SMALL_PACK,
  id: 'tiny',
  slots: gridSlots(2, 1, 64, 10, 200, 100),
  carry: 5,
};

describe('Inventory', () => {
  it('has one empty slot per pack slot, then the quick slots', () => {
    const inventory = new Inventory(SMALL_PACK);
    expect(inventory.packSize).toBe(6);
    expect(inventory.quickSize).toBe(QUICK_SLOTS);
    expect(inventory.slots).toEqual(new Array(6 + QUICK_SLOTS).fill(null));
  });

  it('carries the base plus what the pack adds', () => {
    const inventory = new Inventory(SMALL_PACK);
    expect(inventory.capacity).toBe(BASE_CARRY + SMALL_PACK.carry);
    inventory.baseCarry = 0;
    expect(inventory.capacity).toBe(SMALL_PACK.carry);
  });

  it('weighs each item by its count', () => {
    const inventory = new Inventory(SMALL_PACK);
    for (const stack of STARTING_ITEMS) inventory.add(stack);
    expect(inventory.weight).toBeCloseTo(2 * 0.2 + 0.3);
  });

  it('is overweight only past its capacity', () => {
    const inventory = new Inventory(SMALL_PACK);
    inventory.add(apples(5));
    inventory.baseCarry = 1 - SMALL_PACK.carry;
    expect(inventory.overweight).toBe(false);
    inventory.add(apples(1));
    expect(inventory.overweight).toBe(true);
  });

  it('counts the quick slots in the weight', () => {
    const inventory = new Inventory(SMALL_PACK);
    inventory.put(inventory.quickIndex(0), apples(5));
    expect(inventory.weight).toBeCloseTo(1);
    expect(inventory.count('apple')).toBe(5);
  });

  describe('stackOnto', () => {
    it('merges into stacks of the same item, the quick slots too', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(inventory.quickIndex(1), apples(9));
      inventory.put(3, apples(9));
      expect(inventory.stackOnto(apples(2))).toBeNull();
      expect(inventory.slots[3]).toEqual(apples(10));
      expect(inventory.quick(1)).toEqual(apples(10));
    });

    it('fills no empty slot, and gives what is left', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(9));
      expect(inventory.stackOnto(apples(3))).toEqual(apples(2));
      expect(inventory.slots[1]).toBeNull();
    });
  });

  describe('move', () => {
    it('moves a stack to an empty quick slot', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(3));
      inventory.move(0, inventory.quickIndex(0));
      expect(inventory.slots[0]).toBeNull();
      expect(inventory.quick(0)).toEqual(apples(3));
    });

    it('swaps with another item', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(3));
      inventory.put(inventory.quickIndex(0), sandwiches(1));
      inventory.move(0, inventory.quickIndex(0));
      expect(inventory.slots[0]).toEqual(sandwiches(1));
      expect(inventory.quick(0)).toEqual(apples(3));
    });

    it('leaves what does not fit', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(5));
      inventory.put(inventory.quickIndex(0), apples(8));
      inventory.move(0, inventory.quickIndex(0));
      expect(inventory.quick(0)).toEqual(apples(10));
      expect(inventory.slots[0]).toEqual(apples(3));
    });
  });

  describe('add', () => {
    it('merges into stacks of the same item, then fills empty slots', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(1, apples(8));
      expect(inventory.add(apples(5))).toBeNull();
      expect(inventory.slots.slice(0, 6)).toEqual([
        apples(3),
        apples(10),
        null,
        null,
        null,
        null,
      ]);
    });

    it('fills only the pack, not the quick slots', () => {
      const inventory = new Inventory(TINY_PACK);
      expect(inventory.add(apples(25))).toEqual(apples(5));
      for (let j = 0; j < inventory.quickSize; j++)
        expect(inventory.quick(j)).toBeNull();
    });

    it('can prefer a quick slot', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.add(apples(2), inventory.quickIndex(1));
      expect(inventory.quick(1)).toEqual(apples(2));
    });

    it('tries the preferred slot first', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.add(sandwiches(1), 4);
      expect(inventory.slots[4]).toEqual(sandwiches(1));
    });

    it('gives back what does not fit', () => {
      const inventory = new Inventory(TINY_PACK);
      expect(inventory.add(apples(25))).toEqual(apples(5));
      expect(inventory.count('apple')).toBe(20);
    });
  });

  describe('take and put', () => {
    it('takes all, or half rounded up', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(5));
      expect(inventory.take(0, 'half')).toEqual(apples(3));
      expect(inventory.slots[0]).toEqual(apples(2));
      expect(inventory.take(0)).toEqual(apples(2));
      expect(inventory.slots[0]).toBeNull();
      expect(inventory.take(0)).toBeNull();
    });

    it('takes one', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(2));
      expect(inventory.takeOne(0)).toBe(true);
      expect(inventory.slots[0]).toEqual(apples(1));
      expect(inventory.takeOne(0)).toBe(true);
      expect(inventory.slots[0]).toBeNull();
      expect(inventory.takeOne(0)).toBe(false);
    });

    it('merges a stack up to the stack size, and gives the rest', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, sandwiches(3));
      expect(inventory.put(0, sandwiches(4))).toEqual(sandwiches(2));
      expect(inventory.slots[0]).toEqual(sandwiches(5));
    });

    it('puts one of a stack', () => {
      const inventory = new Inventory(SMALL_PACK);
      expect(inventory.put(0, apples(4), 'one')).toEqual(apples(3));
      expect(inventory.slots[0]).toEqual(apples(1));
    });

    it('swaps another item, and refuses one of it', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(2));
      expect(inventory.put(0, sandwiches(1), 'one')).toEqual(sandwiches(1));
      expect(inventory.put(0, sandwiches(1))).toEqual(apples(2));
      expect(inventory.slots[0]).toEqual(sandwiches(1));
    });

    it('calls onChange after a change', () => {
      const inventory = new Inventory(SMALL_PACK);
      const changed = jest.fn();
      inventory.onChange = changed;
      inventory.put(0, apples(1));
      inventory.take(0);
      expect(changed).toHaveBeenCalledTimes(2);
    });
  });

  describe('use', () => {
    it('applies the effect and takes one from the stack', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.add(apples(2));
      const eater = user(50);
      expect(inventory.use(0, eater)).toBe(true);
      expect(eater.hunger).toBe(60);
      expect(inventory.slots[0]).toEqual(apples(1));
      expect(inventory.use(0, eater)).toBe(true);
      expect(inventory.slots[0]).toBeNull();
    });

    it('does nothing on an empty slot', () => {
      const inventory = new Inventory(SMALL_PACK);
      expect(inventory.use(0, user())).toBe(false);
    });

    it('fills hunger more from a sandwich than an apple', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.add(apples(1));
      inventory.add(sandwiches(1));
      const a = user(0);
      const b = user(0);
      inventory.use(0, a);
      inventory.use(1, b);
      expect(b.hunger).toBeGreaterThan(a.hunger);
    });
  });

  describe('setPack', () => {
    it('keeps stacks in the slots both packs have, and moves the rest', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(3));
      inventory.put(4, apples(2));
      expect(inventory.setPack(TINY_PACK)).toEqual([]);
      expect(inventory.slots.slice(0, 2)).toEqual([apples(5), null]);
    });

    it('keeps the quick slots', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(inventory.quickIndex(2), sandwiches(1));
      inventory.setPack(TINY_PACK);
      expect(inventory.quick(2)).toEqual(sandwiches(1));
      expect(inventory.slots).toHaveLength(2 + QUICK_SLOTS);
    });

    it('gives the stacks that do not fit', () => {
      const inventory = new Inventory(SMALL_PACK);
      inventory.put(0, apples(1));
      inventory.put(1, sandwiches(1));
      inventory.put(2, apples(10));
      expect(inventory.setPack(TINY_PACK)).toEqual([apples(1)]);
      expect(inventory.capacity).toBe(BASE_CARRY + TINY_PACK.carry);
    });
  });
});

describe('gridSlots', () => {
  it('centres the grid on the image', () => {
    const slots = gridSlots(3, 2, 64, 10, 360, 280);
    expect(slots).toHaveLength(6);
    expect(slots[0]).toEqual({ x: 74, y: 71 });
    expect(slots[5]).toEqual({ x: 74 + 2 * 74, y: 71 + 74 });
  });
});
