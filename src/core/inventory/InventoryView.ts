import {
  Icon,
  Image,
  Label,
  Modal,
  UICarry,
  UINode,
  UISlot,
  UIStyle,
  UISurfaceFactory,
} from 'rewild-gpu-ui';
import { Inventory, ItemStack } from './Inventory';
import { itemDef } from './Items';

const SLOT_COLOR = { theme: 'surface', alpha: 0.35 } as const;
const LIT_COLOR = { theme: 'primary500', alpha: 0.45 } as const;
const OVER_COLOR = '#e5352b';
/** Pixels between a slot's edge and its icon. */
const ICON_INSET = 8;
const GHOST_SIZE = 56;

/** What the view needs from the game. */
export interface InventoryActions {
  /** Uses one of the item in slot `i`. */
  use(i: number): void;
  /** Puts the stack in the world. False when it cannot be dropped. */
  drop(stack: ItemStack): boolean;
  /** A stack was placed in a slot or moved to a quick slot. */
  moved(): void;
  /**
   * The player closed the view. `relock` is true for a click or I, which
   * can lock the mouse again. Escape and B pass false.
   */
  onClose(relock: boolean): void;
}

export interface InventoryUI extends UISurfaceFactory {
  readonly carry: UICarry;
}

/** An icon with its count at the bottom right. */
function drawStack(stack: ItemStack, size: number): UINode {
  const node = new Image({
    image: itemDef(stack.id).icon,
    style: { width: size, height: size, pointerEvents: 'none' },
  }).node;
  if (stack.count > 1)
    node.append(
      new UINode({
        text: String(stack.count),
        style: {
          position: 'absolute',
          right: -2,
          bottom: -4,
          fontSize: 13,
          fontWeight: 'bold',
          color: 'onSurface',
        },
      })
    );
  return node;
}

/** A slot's box. Pack slots place it on the pack's image, and quick slots in a row. */
function slotStyle(size: number): UIStyle {
  return {
    width: size,
    height: size,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'glassEdge',
    backgroundColor: SLOT_COLOR,
    justifyContent: 'center',
    alignItems: 'center',
    focusable: true,
  };
}

/** The key that uses a quick slot, in its top left corner. */
function keyLabel(j: number): UINode {
  return new UINode({
    name: 'key',
    text: String(j + 1),
    style: {
      position: 'absolute',
      left: 5,
      top: 2,
      fontSize: 11,
      fontWeight: 'bold',
      color: 'onSurfaceLight',
      pointerEvents: 'none',
    },
  });
}

/**
 * The open backpack: the pack's image in a modal, with its slots where the
 * pack puts them, and the quick slots in a row under it. Slots pick up and
 * place through the carry. A carried stack put down off the slots drops in
 * the world. E uses the item in the highlighted slot, Q drops it, a number
 * key moves it to that quick slot, and I closes the view.
 */
export class InventoryView {
  readonly modal: Modal;
  private slotNodes: UINode[] = [];
  private slots: UISlot<ItemStack>[] = [];
  private backing: Image | null = null;
  private quickRow: UINode | null = null;
  private title: Label;
  private weight: Label;
  private hint: Label;
  private iconSize = 0;

  constructor(
    private readonly ui: InventoryUI,
    private readonly inventory: Inventory,
    private readonly actions: InventoryActions
  ) {
    this.modal = new Modal(ui, {
      name: 'inventory',
      closeOnBackdrop: false,
      onClose: () => actions.onClose(false),
      style: { gap: 12, alignItems: 'center' },
    });
    this.title = new Label({
      text: '',
      style: { fontSize: 16, fontWeight: 'bold' },
    });
    this.weight = new Label({
      text: '',
      name: 'weight',
      style: { fontSize: 13 },
    });
    const head = new UINode({
      name: 'head',
      style: {
        alignSelf: 'stretch',
        justifyContent: 'space-between',
        alignItems: 'center',
      },
    });
    const right = new UINode({
      name: 'head right',
      style: { alignItems: 'center', gap: 12 },
    });
    right.append(this.weight, this.closeButton());
    head.append(this.title, right);
    this.hint = new Label({
      text: '',
      name: 'hint',
      style: { fontSize: 13, color: 'onSurfaceLight' },
    });
    this.modal.append(head);
    this.modal.append(this.hint);

    this.modal.surface.root.on('keydown', (e) => {
      if (e.repeat) return;
      const quick = /^Digit([1-9])$/.exec(e.code);
      if (quick) this.toQuick(Number(quick[1]) - 1);
      else if (e.code === 'KeyE') this.useFocused();
      else if (e.code === 'KeyQ') this.dropFocused();
      else if (e.code === 'KeyI') this.dismiss();
      else return;
      e.preventDefault();
    });
    const root = this.modal.surface.root;
    root.on('click', (e) => {
      if (e.target === root) this.dismiss();
    });
    this.build();
  }

  get isOpen(): boolean {
    return this.modal.isOpen;
  }

  /** The slot the player has highlighted, or -1. */
  get focused(): number {
    const node = this.modal.surface.focused;
    return node ? this.slotNodes.indexOf(node) : -1;
  }

  open(): void {
    this.ui.carry.onReturn = this.onReturn;
    this.refresh();
    this.modal.open();
    this.slotNodes[0]?.focus();
  }

  close(): void {
    this.modal.close();
  }

  /** Opens the view with the stack carried, so the player can put it in a slot. */
  hold(stack: ItemStack): void {
    this.open();
    this.ui.carry.hold(stack, this.slots[0]);
  }

  /** Builds the slots again for the inventory's pack. */
  build(): void {
    for (const slot of this.slots) slot.remove();
    this.backing?.node.remove();
    this.quickRow?.remove();
    const inventory = this.inventory;
    const pack = inventory.pack;
    const carry = this.ui.carry;
    const iconSize = pack.slotSize - 2 * ICON_INSET;
    const packNodes = pack.slots.map(
      (at, i) =>
        new UINode({
          name: `slot ${i + 1}`,
          style: {
            ...slotStyle(pack.slotSize),
            position: 'absolute',
            left: at.x,
            top: at.y,
          },
        })
    );
    const quickNodes: UINode[] = [];
    for (let j = 0; j < inventory.quickSize; j++)
      quickNodes.push(
        new UINode({
          name: `quick ${j + 1}`,
          style: slotStyle(pack.slotSize),
        })
      );
    this.slotNodes = [...packNodes, ...quickNodes];
    for (const node of this.slotNodes) {
      node.on('pointerenter', () => node.focus());
      node.on('focus', () => this.showHint());
    }
    this.slots = this.slotNodes.map((node, i) =>
      carry.slot<ItemStack>(node, {
        take: (amount) => this.inventory.take(i, amount),
        put: (stack, amount) => {
          const rest = this.inventory.put(i, stack, amount);
          if (rest !== stack) this.actions.moved();
          return rest;
        },
        ghost: (stack) => drawStack(stack, GHOST_SIZE),
        enter: () => (node.style.backgroundColor = LIT_COLOR),
        leave: () => (node.style.backgroundColor = SLOT_COLOR),
      })
    );
    this.backing = new Image({
      image: pack.image,
      name: 'pack',
      style: { width: pack.width, height: pack.height },
    });
    this.backing.node.append(...packNodes);
    this.modal.panel.insertBefore(this.backing.node, this.hint.node);
    this.quickRow = new UINode({
      name: 'quick slots',
      style: { gap: 10, justifyContent: 'center' },
    });
    this.quickRow.append(...quickNodes);
    this.modal.panel.insertBefore(this.quickRow, this.hint.node);
    this.title.text = pack.name;
    this.iconSize = iconSize;
    this.refresh();
  }

  /** Draws the slots, the weight and the hint from the inventory. */
  refresh(): void {
    const { slots, packSize } = this.inventory;
    this.slotNodes.forEach((node, i) => {
      const stack = slots[i];
      const icon = stack ? [drawStack(stack, this.iconSize)] : [];
      node.replaceChildren(
        ...icon,
        ...(i >= packSize ? [keyLabel(i - packSize)] : [])
      );
    });
    const { weight, capacity, overweight } = this.inventory;
    this.weight.text = `${weight.toFixed(1)} / ${capacity} kg${
      overweight ? ' · Overweight' : ''
    }`;
    this.weight.node.style.color = overweight ? OVER_COLOR : 'onSurface';
    this.showHint();
  }

  private dismiss(): void {
    this.close();
    this.actions.onClose(true);
  }

  private closeButton(): UINode {
    const node = new UINode({
      name: 'close',
      style: {
        width: 28,
        height: 28,
        borderRadius: 14,
        justifyContent: 'center',
        alignItems: 'center',
        color: 'onSurfaceLight',
      },
    });
    node.append(new Icon({ icon: 'x', size: 18 }));
    node.on('pointerenter', () => {
      node.style.backgroundColor = SLOT_COLOR;
      node.style.color = 'onSurface';
    });
    node.on('pointerleave', () => {
      node.style.backgroundColor = undefined;
      node.style.color = 'onSurfaceLight';
    });
    node.on('click', () => this.dismiss());
    return node;
  }

  private showHint(): void {
    const i = this.focused;
    const stack = i >= 0 ? this.inventory.slots[i] : null;
    const quick = i - this.inventory.packSize;
    if (!stack) {
      this.hint.text =
        quick >= 0
          ? `Quick slot · Put an item here to use it with ${quick + 1}`
          : `Click to pick up and place · 1–${this.inventory.quickSize} Quick slot · I Close`;
      return;
    }
    const item = itemDef(stack.id);
    const parts = [item.name];
    if (item.use) parts.push(`E ${item.use.verb}`);
    if (item.model) parts.push('Q Drop');
    this.hint.text = parts.join(' · ');
  }

  // Moves the highlighted stack to quick slot `j`, swapping with what is there.
  private toQuick(j: number): void {
    const i = this.focused;
    const to = this.inventory.quickIndex(j);
    if (i < 0 || j >= this.inventory.quickSize || i === to) return;
    if (!this.inventory.slots[i]) return;
    this.inventory.move(i, to);
    this.actions.moved();
  }

  private useFocused(): void {
    const i = this.focused;
    if (i >= 0) this.actions.use(i);
  }

  private dropFocused(): void {
    const i = this.focused;
    const stack = i >= 0 ? this.inventory.slots[i] : null;
    if (!stack || !itemDef(stack.id).model) return;
    const taken = this.inventory.take(i);
    if (taken && !this.actions.drop(taken)) this.inventory.add(taken, i);
  }

  // A stack put down off the slots drops in the world. Any other return goes
  // back in the pack, and what has no room drops.
  private onReturn = (item: unknown, from: UISlot, reason: string): void => {
    const i = this.slots.indexOf(from as UISlot<ItemStack>);
    if (i < 0) {
      from.options.put(item, 'all');
      return;
    }
    const stack = item as ItemStack;
    if (reason === 'outside' && this.actions.drop(stack)) return;
    const rest = this.inventory.add(stack, i);
    if (rest && !this.actions.drop(rest))
      console.warn(
        `No room for ${rest.count} × ${rest.id}, and it cannot be dropped`
      );
  };
}
