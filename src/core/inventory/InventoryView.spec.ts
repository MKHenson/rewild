import {
  UICarry,
  UIInput,
  UINode,
  UISurface,
  UISurfaceOptions,
} from 'rewild-gpu-ui';
import { Inventory, ItemStack } from './Inventory';
import { InventoryView } from './InventoryView';
import { SMALL_PACK } from './Packs';

const W = 1200;
const H = 900;

function setup(contents: ItemStack[] = []) {
  const surfaces: UISurface[] = [];
  const host = {
    surfaces,
    createSurface(o: UISurfaceOptions) {
      const surface = new UISurface(o);
      surfaces.push(surface);
      surfaces.sort((a, b) => a.order - b.order);
      return surface;
    },
  };
  const input = new UIInput(host);
  const carry = new UICarry(host, input);
  const inventory = new Inventory(SMALL_PACK);
  for (const stack of contents) inventory.add(stack);
  const used: number[] = [];
  const dropped: ItemStack[] = [];
  const closed = jest.fn();
  let canDrop = true;
  let moves = 0;
  const view = new InventoryView({ ...host, carry }, inventory, {
    use: (i) => {
      used.push(i);
      inventory.use(i, { hunger: 0, heal: () => {} });
    },
    drop: (stack) => {
      if (canDrop) dropped.push(stack);
      return canDrop;
    },
    moved: () => moves++,
    onClose: closed,
  });
  inventory.onChange = () => view.refresh();
  let now = 0;
  // Each update is a second on. A transition starts on one update and ends on the next.
  const update = () => {
    now += 1000;
    for (const surface of surfaces) surface.update(W, H, 1, now);
  };
  const key = (code: string) => {
    input.key('down', { key: code, code });
    input.key('up', { key: code, code });
    update();
  };
  const slot = (i: number): UINode => {
    const search = (node: UINode): UINode | null => {
      if (node.name === `slot ${i + 1}`) return node;
      for (const child of node.children) {
        const hit = search(child);
        if (hit) return hit;
      }
      return null;
    };
    return search(view.modal.surface.root)!;
  };
  const click = (x: number, y: number) => {
    const at = { pointerId: 1, pointerType: 'mouse' as const, button: 0, x, y };
    input.pointer('down', at);
    input.pointer('up', at);
    update();
  };
  const clickSlot = (i: number) => {
    const r = slot(i).rect;
    click(r.x + r.width / 2, r.y + r.height / 2);
  };
  update();
  return {
    view,
    inventory,
    carry,
    used,
    dropped,
    closed,
    key,
    slot,
    click,
    clickSlot,
    update,
    setCanDrop: (value: boolean) => (canDrop = value),
    moves: () => moves,
  };
}

describe('InventoryView', () => {
  it('draws one slot per pack slot, where the pack puts it', () => {
    const { slot } = setup();
    for (let i = 0; i < SMALL_PACK.slots.length; i++) {
      expect(slot(i).style.left).toBe(SMALL_PACK.slots[i].x);
      expect(slot(i).style.top).toBe(SMALL_PACK.slots[i].y);
    }
  });

  it('shows the weight against the capacity, and warns when overweight', () => {
    const { view, inventory } = setup([{ id: 'apple', count: 2 }]);
    const weight = () =>
      view.modal.panel.children[0].children[1].children[0].text;
    expect(weight()).toBe('0.4 / 30 kg');
    inventory.baseCarry = -10;
    view.refresh();
    expect(weight()).toBe('0.4 / 0 kg · Overweight');
  });

  it('uses the highlighted item on E', () => {
    const { view, used, inventory, key, update } = setup([
      { id: 'apple', count: 2 },
    ]);
    view.open();
    update();
    key('KeyE');
    expect(used).toEqual([0]);
    expect(inventory.slots[0]).toEqual({ id: 'apple', count: 1 });
  });

  it('drops the highlighted stack on Q', () => {
    const { view, dropped, inventory, key, update } = setup([
      { id: 'sandwich', count: 1 },
    ]);
    view.open();
    update();
    key('KeyQ');
    expect(dropped).toEqual([{ id: 'sandwich', count: 1 }]);
    expect(inventory.slots[0]).toBeNull();
  });

  it('keeps the stack when it cannot be dropped', () => {
    const { view, inventory, key, update, setCanDrop } = setup([
      { id: 'apple', count: 3 },
    ]);
    setCanDrop(false);
    view.open();
    update();
    key('KeyQ');
    expect(inventory.slots[0]).toEqual({ id: 'apple', count: 3 });
  });

  it('drops a carried stack put down off the slots', () => {
    const { view, dropped, inventory, clickSlot, click, update } = setup([
      { id: 'apple', count: 2 },
    ]);
    view.open();
    update();
    clickSlot(0);
    click(5, 5);
    expect(dropped).toEqual([{ id: 'apple', count: 2 }]);
    expect(inventory.count('apple')).toBe(0);
    expect(view.isOpen).toBe(true);
  });

  it('opens with a picked up stack carried, and puts it in a slot', () => {
    const { view, carry, inventory, clickSlot, update, moves } = setup();
    view.hold({ id: 'sandwich', count: 1 });
    update();
    expect(view.isOpen).toBe(true);
    expect(carry.held).toEqual({ id: 'sandwich', count: 1 });
    clickSlot(3);
    expect(inventory.slots[3]).toEqual({ id: 'sandwich', count: 1 });
    expect(carry.held).toBeNull();
    expect(moves()).toBe(1);
  });

  it('puts a carried stack in the pack when the view closes', () => {
    const { view, carry, inventory, update } = setup();
    view.hold({ id: 'apple', count: 1 });
    update();
    view.close();
    carry.update();
    expect(carry.held).toBeNull();
    expect(inventory.count('apple')).toBe(1);
  });

  it('closes on I', () => {
    const { view, closed, key, update } = setup();
    view.open();
    update();
    key('KeyI');
    expect(view.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledWith(true);
  });

  it('draws the quick slots in a row under the pack', () => {
    const { view, inventory } = setup();
    view.open();
    const names = view.modal.panel.children.map((c) => c.name);
    expect(names.indexOf('quick slots')).toBe(names.indexOf('pack') + 1);
    const row = view.modal.panel.children[names.indexOf('quick slots')];
    expect(row.children).toHaveLength(inventory.quickSize);
  });

  it('moves the highlighted stack to a quick slot on its number key', () => {
    const { view, inventory, key, update, moves } = setup([
      { id: 'apple', count: 2 },
    ]);
    view.open();
    update();
    key('Digit2');
    expect(inventory.slots[0]).toBeNull();
    expect(inventory.quick(1)).toEqual({ id: 'apple', count: 2 });
    expect(moves()).toBe(1);
  });

  it('closes on a backdrop click, and locks the mouse again', () => {
    const { view, closed, click, update } = setup();
    view.open();
    update();
    click(5, 5);
    expect(view.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledWith(true);
  });

  it('closes on the close button, and locks the mouse again', () => {
    const { view, closed, click, update } = setup();
    view.open();
    update();
    // The open transition scales the panel until it ends.
    update();
    const r = view.modal.panel.children[0].children[1].children[1].rect;
    click(r.x + r.width / 2, r.y + r.height / 2);
    expect(view.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledWith(true);
  });

  it('closes on Escape, and leaves the mouse free', () => {
    const { view, closed, key, update } = setup();
    view.open();
    update();
    key('Escape');
    expect(view.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledWith(false);
  });
});
