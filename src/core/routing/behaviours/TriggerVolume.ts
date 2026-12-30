import { BehaviourState, IAsset, IBehaviour } from 'rewild-routing';
import { playerDistanceSq } from '../player/playerDistance';
import { TriggerVolumeAsset } from '../TriggerVolumeAsset';
import { StateMachineData } from '../Types';

/**
 * Tells the level's graph when the player enters or leaves its asset's volume.
 * A player who starts inside enters it at once.
 */
export class TriggerVolume implements IBehaviour {
  name = 'trigger-volume';
  private inside = false;

  onMount(): void {
    this.inside = false;
  }

  serialize(): BehaviourState {
    return { inside: this.inside };
  }

  restore(state: BehaviourState): void {
    if (typeof state.inside === 'boolean') this.inside = state.inside;
  }

  onUpdate(_delta: f32, _total: u32, asset: IAsset): void {
    if (!(asset instanceof TriggerVolumeAsset)) return;
    const data = asset.stateMachine?.data as StateMachineData | undefined;
    if (!data) return;

    const { player } = data;
    // The camera is away from the body while following a creature.
    if (player.following || !player.movement.ground.spawnResolved) return;

    const { radius } = asset;
    const inside =
      playerDistanceSq(data, asset.transform.position) < radius * radius;
    if (inside === this.inside) return;
    this.inside = inside;
    data.level.queueEvent({
      type: inside ? 'volume-enter' : 'volume-exit',
      data: { volume: asset.id },
    });
  }
}
