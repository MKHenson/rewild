import { assetActions } from '../routing/actions';
import { assetActionId, nodeImplementations, nodeLibrary } from './gameNodes';

describe('asset action nodes', () => {
  it('has a node for every action of every asset type', () => {
    const ids = Object.entries(assetActions).flatMap(([type, actions]) =>
      Object.keys(actions).map((action) => assetActionId(type, action))
    );
    expect(ids).toContain('rewild.portal.unlock');
    for (const id of ids) {
      expect(nodeLibrary.get(id)).toBeTruthy();
      expect(nodeImplementations.has(id)).toBe(true);
    }
  });

  it('takes the asset as a param named after its type', () => {
    expect(nodeLibrary.get('rewild.portal.unlock')).toMatchObject({
      description: 'Unlock a portal.',
      params: { portal: { type: 'asset' } },
    });
  });
});
