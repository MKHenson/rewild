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
  it('hides while every quick slot is empty', () => {
    const { bar } = setup();
    expect(bar.shown).toBe(false);
  });

  it('shows every slot once one is filled, the empty ones faint', () => {
    const { bar, fill } = setup();
    fill(2);
    expect(bar.shown).toBe(true);
    expect(bar.node.children).toHaveLength(4);
    expect(bar.node.children[0].style.opacity).toBeLessThan(1);
    expect(bar.node.children[2].style.opacity).toBe(1);
  });

  it('selects the only filled slot', () => {
    const { bar, fill } = setup();
    fill(2);
    expect(bar.selected).toBe(2);
  });

  it('moves the selection past empty slots, round the end', () => {
    const { bar, fill } = setup();
    fill(0);
    fill(3);
    bar.select(0);
    bar.move(1);
    expect(bar.selected).toBe(3);
    bar.move(1);
    expect(bar.selected).toBe(0);
    bar.move(-1);
    expect(bar.selected).toBe(3);
  });

  it('stays put when no other slot is filled', () => {
    const { bar, fill } = setup();
    fill(1);
    bar.move(1);
    expect(bar.selected).toBe(1);
  });

  it('selects the nearest filled slot when the selected one empties', () => {
    const { bar, fill, empty } = setup();
    fill(0);
    fill(2);
    bar.select(2);
    empty(2);
    expect(bar.selected).toBe(0);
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
