import { IVisualComponent } from '../../types/interfaces';
import { previousSlotOf } from './SkinnedInstancedPass';

describe('previousSlotOf', () => {
  const mesh = {} as IVisualComponent;

  it('reports no previous slot on the first draw', () => {
    const history = new WeakMap();
    expect(previousSlotOf(history, mesh, 3, 10)).toBe(-1);
  });

  it('reports last frame\'s slot after the mesh moved to a new slot', () => {
    const history = new WeakMap();
    previousSlotOf(history, mesh, 3, 10);
    expect(previousSlotOf(history, mesh, 1, 11)).toBe(3);
  });

  it('keeps last frame\'s slot for a second draw in the same frame', () => {
    const history = new WeakMap();
    previousSlotOf(history, mesh, 3, 10);
    previousSlotOf(history, mesh, 3, 11);
    expect(previousSlotOf(history, mesh, 3, 11)).toBe(3);
  });

  it('reports no previous slot after a frame without a draw', () => {
    const history = new WeakMap();
    previousSlotOf(history, mesh, 3, 10);
    expect(previousSlotOf(history, mesh, 3, 12)).toBe(-1);
  });
});
