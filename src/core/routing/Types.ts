import { Renderer } from 'rewild-renderer';
import { Player } from './player/Player';
import { GameManager } from '../GameManager';

export type StateMachineData = {
  renderer: Renderer;
  gameManager: GameManager;
  player: Player;
};
