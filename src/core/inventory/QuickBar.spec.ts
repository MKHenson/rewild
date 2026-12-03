import { Inventory } from './Inventory';
import { SMALL_PACK } from './Packs';
import { QuickBar } from './QuickBar';

function setup() {
  const inventory = new Inventory(SMALL_PACK);
  const bar = new QuickBar(inventory);
  inventory.onChange = () => bar.refresh();
  const fill = (j: number, id = 'apple', count = 1) =>
    inventory.put(inventory.quickIndex(j), { id, count });
  const empty = (j: number) => inventory.take(inventory.quickIndex(j));
  return { inventory, bar, fill, empty };
}

describe('QuickBar', () => {
  it('shows every slot, the empty ones faint', () => {
    const { bar, fill } = setup();
    expect(bar.node.children).toHaveLength(4);
    fill(2);
    expect(bar.node.children[0].style.opacity).toBeLessThan(1);
    expect(bar.node.children[2].style.opacity).toBe(1);
  });

  it('moves the selection through empty slots, round the end', () => {
    const { bar, fill } = setup();
    fill(0);
    bar.select(0);
    bar.move(1);
    expect(bar.selected).toBe(1);
    bar.move(-1);
    bar.move(-1);
    expect(bar.selected).toBe(3);
  });

  it('keeps the selection when its slot empties', () => {
    const { bar, fill, empty } = setup();
    fill(0);
    fill(2);
    bar.select(2);
    empty(2);
    expect(bar.selected).toBe(2);
  });

  it('hides the number keys while the gamepad plays', () => {
    const { bar, fill } = setup();
    fill(0);
    const labels = () =>
      bar.node.children[1].children.filter((c) => c.text === '2').length;
    expect(labels()).toBe(1);
    bar.padLabels = true;
    expect(labels()).toBe(0);
  });
});
