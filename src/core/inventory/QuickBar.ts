import { Image, UINode, UIStyle } from 'rewild-gpu-ui';
import { Inventory } from './Inventory';
import { itemDef } from './Items';

const SLOT_SIZE = 52;
const ICON_SIZE = 36;
const SLOT_COLOR = { theme: 'surface', alpha: 0.45 } as const;
const SELECTED_BORDER = 'primary500';
const FLASH_COLOR = { theme: 'primary500', alpha: 0.6 } as const;
/** An empty slot's opacity, so it shows where a slot is without drawing the eye. */
const EMPTY_OPACITY = 0.3;
/** Seconds a used slot stays lit before it fades. */
const FLASH_HOLD = 0.08;
/** Milliseconds a used slot takes to fade from the flash. */
const FLASH_FADE = 300;
const OPACITY_FADE = { property: 'opacity', duration: 150 } as const;

const SLOT: UIStyle = {
  width: SLOT_SIZE,
  height: SLOT_SIZE,
  borderRadius: 10,
  borderWidth: 2,
  borderColor: 'glassEdge',
  backgroundColor: SLOT_COLOR,
  justifyContent: 'center',
  alignItems: 'center',
  transition: [
    { property: 'backgroundColor', duration: FLASH_FADE },
    OPACITY_FADE,
  ],
};

/**
 * The quick slots on the HUD, in a row. It hides while every slot is empty.
 * Otherwise each slot shows, the empty ones faint, so a slot keeps its place
 * and its key. One slot is selected: the gamepad moves the selection and
 * uses it, and a number key selects a slot and uses it at once.
 */
export class QuickBar {
  readonly node: UINode;
  private slots: UINode[] = [];
  private _selected = 0;
  private _padLabels = false;
  // Seconds each slot stays lit from its last use.
  private lit: number[] = [];

  constructor(private readonly inventory: Inventory) {
    this.node = new UINode({
      name: 'quick bar',
      style: { gap: 8, display: 'none' },
    });
    this.refresh();
  }

  /** The selected quick slot. */
  get selected(): number {
    return this._selected;
  }

  /** True while the bar shows, with at least one slot filled. */
  get shown(): boolean {
    return this.node.style.display !== 'none';
  }

  /** Shows the number keys on the slots, or hides them while the gamepad plays. */
  set padLabels(value: boolean) {
    if (value === this._padLabels) return;
    this._padLabels = value;
    this.refresh();
  }

  /** Selects quick slot `j`. */
  select(j: number): void {
    if (j < 0 || j >= this.inventory.quickSize) return;
    this._selected = j;
    this.refresh();
  }

  /**
   * Moves the selection to the next filled slot in `step`'s direction, -1 or
   * 1, round past the end. It stays put when no other slot is filled.
   */
  move(step: -1 | 1): void {
    const n = this.inventory.quickSize;
    for (let k = 1; k < n; k++) {
      const j = (((this._selected + step * k) % n) + n) % n;
      if (this.inventory.quick(j)) {
        this.select(j);
        return;
      }
    }
  }

  /** Lights quick slot `j` at once, then fades it, as it is used. */
  flash(j: number): void {
    const node = this.slots[j];
    if (!node) return;
    node.style.transition = OPACITY_FADE;
    node.style.backgroundColor = FLASH_COLOR;
    this.lit[j] = FLASH_HOLD;
  }

  /** Fades the flashes. Call it each frame. */
  update(seconds: number): void {
    this.lit.forEach((left, j) => {
      if (left <= 0) return;
      this.lit[j] = left - seconds;
      if (this.lit[j] > 0) return;
      const node = this.slots[j];
      if (!node) return;
      node.style.transition = SLOT.transition;
      node.style.backgroundColor = SLOT_COLOR;
    });
  }

  /** Draws the bar from the inventory. Call it after the slots change. */
  refresh(): void {
    const inventory = this.inventory;
    const n = inventory.quickSize;
    while (this.slots.length < n) this.slots.push(this.makeSlot());
    while (this.slots.length > n) this.slots.pop()!.remove();
    let any = false;
    for (let j = 0; j < n; j++) if (inventory.quick(j)) any = true;
    this.node.style.display = any ? 'flex' : 'none';
    if (!any) return;
    if (!inventory.quick(this._selected)) this.selectNearest();
    for (let j = 0; j < n; j++) this.draw(j);
  }

  // Selects the filled slot nearest the selected one, the left one first.
  private selectNearest(): void {
    const n = this.inventory.quickSize;
    for (let d = 1; d < n; d++)
      for (const j of [this._selected - d, this._selected + d])
        if (j >= 0 && j < n && this.inventory.quick(j)) {
          this._selected = j;
          return;
        }
  }

  private makeSlot(): UINode {
    const node = new UINode({
      name: `quick ${this.slots.length + 1}`,
      style: { ...SLOT },
    });
    this.node.append(node);
    return node;
  }

  private draw(j: number): void {
    const node = this.slots[j];
    const stack = this.inventory.quick(j);
    const selected = !!stack && j === this._selected;
    node.style.opacity = stack ? 1 : EMPTY_OPACITY;
    node.style.borderColor = selected ? SELECTED_BORDER : 'glassEdge';
    const children: UINode[] = [];
    if (stack) {
      const icon = new Image({
        image: itemDef(stack.id).icon,
        style: { width: ICON_SIZE, height: ICON_SIZE },
      }).node;
      if (stack.count > 1)
        icon.append(
          new UINode({
            text: String(stack.count),
            style: {
              position: 'absolute',
              right: -6,
              bottom: -6,
              fontSize: 12,
              fontWeight: 'bold',
              color: 'onSurface',
            },
          })
        );
      children.push(icon);
    }
    if (!this._padLabels)
      children.push(
        new UINode({
          text: String(j + 1),
          style: {
            position: 'absolute',
            left: 5,
            top: 2,
            fontSize: 11,
            fontWeight: 'bold',
            color: 'onSurfaceLight',
          },
        })
      );
    node.replaceChildren(...children);
  }
}
