import { Transform } from 'rewild-renderer';
import { StateMachine } from 'rewild-routing';
import { GameEvent } from '../../graph/gameNodes';
import { TriggerVolumeAsset } from '../TriggerVolumeAsset';
import { TriggerVolume } from './TriggerVolume';

/** A volume of radius 2 at the origin, and a player 1.8 m tall. */
function setup() {
  const camera = new Transform();
  const events: GameEvent[] = [];
  const player = {
    feetY: 0,
    following: false,
    movement: { ground: { spawnResolved: true } },
  };
  const asset = new TriggerVolumeAsset();
  asset.id = 'v';
  asset.data = {
    id: 'v',
    name: 'Volume',
    type: 'trigger-volume',
    properties: [{ type: 'radius', value: 2 }],
  };
  asset.stateMachine = new StateMachine({
    renderer: { camera: { camera: { transform: camera } } },
    player,
    level: { queueEvent: (event: GameEvent) => events.push(event) },
  });
  const trigger = new TriggerVolume();
  asset.addBehavior(trigger);
  asset.mount();

  return {
    player,
    trigger,
    /** Stands the player at `x` with feet at `y`, and gives the events told. */
    stand(x: number, y = 0): string[] {
      events.length = 0;
      player.feetY = y;
      camera.position.set(x, y + 1.8, 0);
      trigger.onUpdate(0.1, 0, asset);
      return events.map((event) => event.type);
    },
  };
}

describe('TriggerVolume', () => {
  it('tells of each crossing once', () => {
    const { stand } = setup();
    expect(stand(5)).toEqual([]);
    expect(stand(1)).toEqual(['volume-enter']);
    expect(stand(0)).toEqual([]);
    expect(stand(5)).toEqual(['volume-exit']);
  });

  it('is entered by a player who starts inside', () => {
    expect(setup().stand(0)).toEqual(['volume-enter']);
  });

  it('counts any part of the body, feet to eye', () => {
    const { stand } = setup();
    expect(stand(0, -3.5)).toEqual(['volume-enter']);
    expect(stand(0, 2.5)).toEqual(['volume-exit']);
  });

  it('waits for the player to be placed, and while a creature is followed', () => {
    const { stand, player } = setup();
    player.movement.ground.spawnResolved = false;
    expect(stand(0)).toEqual([]);
    player.movement.ground.spawnResolved = true;
    player.following = true;
    expect(stand(0)).toEqual([]);
    player.following = false;
    expect(stand(0)).toEqual(['volume-enter']);
  });

  it('round-trips whether the player is inside', () => {
    const entered = setup();
    entered.stand(0);
    const { trigger, stand } = setup();
    trigger.restore(JSON.parse(JSON.stringify(entered.trigger.serialize())));
    expect(stand(0)).toEqual([]);
    expect(stand(5)).toEqual(['volume-exit']);
  });
});
