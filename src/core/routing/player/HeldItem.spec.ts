import { Vector3 } from 'rewild-common';
import { Transform } from 'rewild-renderer';
import { ItemInstance, ItemModels } from '../../inventory/ItemModels';
import { SPEAR, SANDWICH } from '../../inventory/Items';
import { HeldItem, RAISE_TIME } from './HeldItem';

class FakeModels {
  made: string[] = [];
  create(item: { id: string }): ItemInstance {
    this.made.push(item.id);
    return {
      transform: new Transform(),
      skinned: null,
      tip: new Vector3(0, 0, -1),
      drawn: [],
    };
  }

  moved(): void {}
}

const setup = () => {
  const models = new FakeModels();
  const held = new HeldItem(models as unknown as ItemModels);
  return { models, held };
};

const run = (held: HeldItem, seconds: number, speed = 0) => {
  const step = 1 / 120;
  for (let t = 0; t < seconds; t += step) held.update(step, speed);
};

describe('HeldItem', () => {
  it('raises an item into view, then it is ready', () => {
    const { held, models } = setup();
    held.hold(SPEAR);
    run(held, RAISE_TIME / 2);
    expect(models.made).toEqual(['spear']);
    expect(held.ready).toBe(false);
    run(held, RAISE_TIME);
    expect(held.ready).toBe(true);
  });

  it('lowers the old item before the new one comes up', () => {
    const { held, models } = setup();
    held.hold(SPEAR);
    run(held, RAISE_TIME * 2);
    held.hold(SANDWICH);
    run(held, RAISE_TIME / 2);
    expect(models.made).toEqual(['spear']);
    run(held, RAISE_TIME * 3);
    expect(models.made).toEqual(['spear', 'sandwich']);
    expect(held.ready).toBe(true);
  });

  it('is not ready while put away', () => {
    const { held } = setup();
    held.hold(SPEAR);
    run(held, RAISE_TIME * 2);
    held.away = true;
    run(held, RAISE_TIME * 2);
    expect(held.ready).toBe(false);
    expect(held.tip(new Vector3())).toBe(false);
  });

  it('puts the tip ahead of the grip in the rest pose', () => {
    const { held } = setup();
    held.hold(SPEAR);
    run(held, RAISE_TIME * 2);
    const tip = new Vector3();
    expect(held.tip(tip)).toBe(true);
    expect(tip.z).toBeLessThan(SPEAR.held!.rest.position[2]);
  });
});
