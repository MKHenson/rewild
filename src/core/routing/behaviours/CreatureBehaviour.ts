import { SceneBVH } from 'rewild-renderer/lib/acceleration/SceneBVH';
import { BehaviourState, IAsset, IBehaviour } from 'rewild-routing';
import { hurtPace } from '../../creatures/Vitals';
import { Creature } from '../Creature';
import { Animator } from './Animator';

/**
 * Runs a creature each frame: movement and vitals first, then the animator,
 * so the ground speed it measures is this frame's step. A body that is gone
 * hides and stops, for its owner to remove.
 */
export class CreatureBehaviour implements IBehaviour {
  name = 'creature';
  readonly animator: Animator;
  private readonly creature: Creature;
  private readonly sceneBVH: SceneBVH | null;

  constructor(creature: Creature, sceneBVH: SceneBVH | null) {
    this.creature = creature;
    this.animator = new Animator(creature.animator);
    this.sceneBVH = sceneBVH;
  }

  onMount(): void {
    this.animator.onMount();
  }

  onUpdate(delta: f32, total: u32, asset: IAsset): void {
    const { creature, sceneBVH } = this;
    const { movement, vitals } = creature;
    if (vitals?.gone) {
      creature.skinned.visible = false;
      return;
    }
    if (movement && delta > 0) {
      const { breathing } = creature;
      if (breathing) {
        if (creature.dead) breathing.stop(movement);
        else if (breathing.update(delta, movement)) creature.blow();
      }
      if (!creature.dead && creature.calls?.update(delta)) creature.call();
      const { bleeding } = creature;
      if (
        bleeding &&
        vitals &&
        bleeding.update(delta, vitals.health.share, creature.dead)
      )
        creature.bleed(bleeding.settings.trickle);
      if (vitals) {
        const { share } = vitals.health;
        movement.pace = hurtPace(share, !!bleeding?.flowing(share));
      }
      movement.update(delta);
      vitals?.update(delta);
      movement.applyTo(creature.transform);
      creature.transform.updateWorldMatrix(false, false);
      creature.animator.climb = movement.climb;
      if (!creature.dead) {
        creature.headLook?.update(delta);
        if (creature.sting?.update(delta, movement.x, movement.y, movement.z))
          movement.sounds?.sting(movement.x, movement.y, movement.z);
        creature.updateSplash(delta);
      }
      creature.updateChurn(delta);
      creature.footPlant?.update(delta);
      if (vitals) creature.swim?.update(delta, movement, vitals.body);
      else creature.swim?.update(delta, movement);

      if (sceneBVH) {
        const meshes = creature.skinned.meshes;
        for (let i = 0; i < meshes.length; i++)
          sceneBVH.markObjectMoved(meshes[i].transform);
      }
    }
    this.animator.onUpdate(delta, total, asset);
  }

  serialize(): BehaviourState {
    return {
      movement: this.creature.movement?.serialize() ?? null,
      animator: this.animator.serialize(),
    };
  }

  restore(state: BehaviourState): void {
    const { movement, animator } = state;
    if (movement && typeof movement === 'object' && !Array.isArray(movement))
      this.creature.movement?.restore(movement);
    if (animator && typeof animator === 'object' && !Array.isArray(animator))
      this.animator.restore(animator);
  }
}
