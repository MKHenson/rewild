import { clamp, Vector3 } from 'rewild-common';
import { StateMachineData } from '../Types';

const _nearest = new Vector3();

/**
 * Squared distance from `point` to the nearest part of the player's body, feet
 * to eye. Not valid while the camera follows a creature.
 */
export function playerDistanceSq(
  { renderer, player }: Pick<StateMachineData, 'renderer' | 'player'>,
  point: Vector3
): number {
  const eye = renderer.camera.camera.transform.position;
  _nearest.set(eye.x, clamp(point.y, player.feetY, eye.y), eye.z);
  return _nearest.distanceToSquared(point);
}
