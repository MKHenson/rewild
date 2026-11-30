import { WORLD_DAMAGE } from './Health';
import { Sting } from './Sting';
import { TestPrey, TestWorld } from './testWorld';

function setup() {
  const world = new TestWorld();
  const player = new TestPrey('player', [[0, 0, 2]], 100);
  world.prey.add(player);
  const sting = new Sting(
    { reach: 0.5, damage: 8, cooldown: 2 },
    world,
    WORLD_DAMAGE
  );
  return { player, sting };
}

describe('Sting', () => {
  it('stings the player only on touch', () => {
    const { player, sting } = setup();
    expect(sting.update(0.1, 0, 0, 0)).toBe(false);
    expect(sting.update(0.1, 0, 0, 1.6)).toBe(true);
    expect(player.blows).toEqual([8]);
  });

  it('stings again only after its cooldown', () => {
    const { player, sting } = setup();
    sting.update(0.1, 0, 0, 2);
    for (let t = 0; t < 1.9; t += 0.1) sting.update(0.1, 0, 0, 2);
    expect(player.blows.length).toBe(1);
    sting.update(0.2, 0, 0, 2);
    expect(player.blows.length).toBe(2);
  });

  it('leaves other prey be', () => {
    const world = new TestWorld();
    const fish = new TestPrey('fish', [[0, 0, 0]]);
    world.prey.add(fish);
    const sting = new Sting(
      { reach: 1, damage: 8, cooldown: 2 },
      world,
      WORLD_DAMAGE
    );
    expect(sting.update(0.1, 0, 0, 0)).toBe(false);
    expect(fish.blows).toEqual([]);
  });
});
