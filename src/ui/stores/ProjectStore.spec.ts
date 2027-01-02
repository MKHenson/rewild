import 'rewild-ui/compiler/jsx';
import { ITemplateTreeNode } from 'models';
import { db } from '../../database/database';
import { installOPFSMock } from '../../database/opfs-mock';
import { clearDatabase } from '../../database/local-db';
import { emptySceneGraph } from '../../test-utils';
import { addContainer } from 'src/core/graph/levelGraph';
import { ProjectStore } from './ProjectStore';
import { sceneGraphStore } from './SceneGraphStore';

describe('ProjectStore', () => {
  let store: ProjectStore;
  let projectId: string;
  let firstId: string;
  let secondId: string;

  const addLevel = async (name: string, seed: number) =>
    (
      await db.levels.add({
        name,
        projectId,
        hasTerrain: true,
        startEvent: '',
        sceneGraph: { ...emptySceneGraph(), terrain: { version: 1, seed } },
      })
    ).id;

  beforeEach(async () => {
    await clearDatabase('rewild');
    installOPFSMock();
    jest.spyOn(db, 'syncAll').mockResolvedValue();
    projectId = (await db.projects.add({ name: 'P', description: '', levelId: '' })).id;
    firstId = await addLevel('First', 1);
    secondId = await addLevel('Second', 2);
    await db.projects.patch(projectId, { levelId: firstId });
    store = new ProjectStore();
    await store.getProject(projectId);
  });

  afterEach(() => jest.restoreAllMocks());

  it('opens the start level clean', () => {
    expect(store.level!.id).toBe(firstId);
    expect(store.dirty).toBe(false);
  });

  it('loads another level and its scene graph', async () => {
    const completed = jest.fn();
    store.dispatcher.add((e) => e.kind === 'loading-completed' && completed(e.level.id));

    await store.loadLevel(secondId);

    expect(store.level!.id).toBe(secondId);
    expect(store.level!.sceneGraph.terrain!.seed).toBe(2);
    expect(store.levelRef).toEqual({ projectId, levelId: secondId });
    expect(store.dirty).toBe(false);
    expect(completed).toHaveBeenCalledWith(secondId);
  });

  it('saves unsaved changes to the open level before loading another', async () => {
    const sky = sceneGraphStore.findNodeById('SKY')!;
    sky.resource!.properties!.find((p) => p.type === 'cloudiness')!.value = 0.1;
    store.dirty = true;

    await store.loadLevel(secondId);

    const first = await db.levels.getOne(firstId);
    expect(first!.sceneGraph.atmosphere.cloudiness).toBe(0.1);
    expect(store.level!.id).toBe(secondId);
  });

  describe('containers in the graph', () => {
    const addContainers = (count: number) => {
      const parent = sceneGraphStore.nodes[0] as ITemplateTreeNode;
      for (let i = 0; i < count; i++) sceneGraphStore.createChildNode(parent);
      store.syncContainers();
      return parent.children!.map((node) => node.resource!.id);
    };
    const saved = async () => {
      await store.saveLevel();
      return (await db.levels.getOne(firstId))!;
    };

    it('starts a new container', async () => {
      const [a, b] = addContainers(2);
      const { graph } = await saved();
      expect(graph!.nodes.map((node) => node.id)).toEqual(['start', a, b]);
      expect(graph!.links.map((link) => link.to.node)).toEqual([a, b]);
    });

    it('saves a container that holds nothing with empty lists', async () => {
      addContainers(1);
      const { sceneGraph } = await saved();
      expect(sceneGraph.containers[0]).toMatchObject({
        actors: [],
        pod: { asset3D: [] },
      });
    });

    it('keeps the links and nodes the author removed out', async () => {
      const [a, b] = addContainers(2);
      const graph = store.level!.graph!;
      store.level!.graph = {
        nodes: graph.nodes.filter((node) => node.id !== a),
        links: [],
      };
      const level = await saved();
      expect(level.graph!.nodes.map((node) => node.id)).toEqual(['start', b]);
      expect(level.graph!.links).toEqual([]);
    });

    it('saves the graph of each container, and loads it again', async () => {
      const [a] = addContainers(1);
      const graph = store.containerGraphs.get(a)!;
      expect(graph.nodes.map((node) => node.id)).toEqual(['start', 'end']);
      const link = {
        from: { node: 'start', pin: 'Enter' },
        to: { node: 'end', pin: 'Exit' },
      };
      store.setGraph(a, { ...graph, links: [link] });
      const level = await saved();
      expect(level.sceneGraph.containers[0].graph!.links).toEqual([link]);

      await store.loadLevel(secondId);
      expect(store.containerGraphs.size).toBe(0);
      await store.loadLevel(firstId);
      expect(store.containerGraphs.get(a)!.links).toEqual([link]);
    });

    it('drops a deleted container from the graphs of the others', () => {
      const [a, b] = addContainers(2);
      store.setGraph(a, addContainer(store.containerGraphs.get(a)!, b));
      sceneGraphStore.removeNode(sceneGraphStore.findNodeById(b)!);
      store.syncContainers();
      expect(Array.from(store.containerGraphs.keys())).toEqual([a]);
      expect(
        store.containerGraphs.get(a)!.nodes.some((node) => node.id === b)
      ).toBe(false);
    });

    it('drops the node of a deleted container', async () => {
      const [a, b] = addContainers(2);
      sceneGraphStore.removeNode(sceneGraphStore.findNodeById(a)!);
      const { graph } = await saved();
      expect(graph!.nodes.map((node) => node.id)).toEqual(['start', b]);
    });
  });

  it('stays on the open level when the save fails', async () => {
    store.dirty = true;
    jest.spyOn(db.levels, 'patch').mockRejectedValue(new Error('disk full'));

    await store.loadLevel(secondId);

    expect(store.level!.id).toBe(firstId);
    expect(store.dirty).toBe(true);
  });

  it('sets the start level at once, without dirtying the level', async () => {
    await store.setStartLevel(secondId);

    expect(store.project!.levelId).toBe(secondId);
    expect((await db.projects.getOne(projectId))!.levelId).toBe(secondId);
    expect(store.dirty).toBe(false);
  });

  it('saves the project fields without touching the open level', async () => {
    store.dirty = true;
    store.project!.name = 'Renamed';
    const patchLevel = jest.spyOn(db.levels, 'patch');

    await store.saveProject();

    expect((await db.projects.getOne(projectId))!.name).toBe('Renamed');
    expect(patchLevel).not.toHaveBeenCalled();
    expect(store.dirty).toBe(true);
  });
});
