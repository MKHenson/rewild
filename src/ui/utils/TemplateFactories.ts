import { IResource, ITreeNodeAction } from 'models';
import { createUUID, ITreeNode } from 'rewild-ui';

export const baseActorTemplate: ITreeNode = {
  canRename: true,
  canSelect: true,
  iconSize: 'xs',
};

export const containerFactory: () => ITreeNode<IResource> = () => ({
  ...baseActorTemplate,
  icon: 'box',
  onDragOver(data, node) {
    if (data?.type === 'treenode' && (data as ITreeNodeAction).node)
      return false;
    return false;
  },
  onDrop(data, node) {
    return true;
  },
  resource: {
    type: 'container',
    id: createUUID(),
    name: 'New Container',
    properties: [],
  },
});
