import { Level } from './Level';
import { StateMachine } from './StateMachine';
import { Container } from './Container';
import { Link } from './Link';
import { Asset3D } from './testUtils';

describe('Level', () => {
  it('creates and adds a terrain and skybox asset', () => {
    const level = new Level('Test', new Asset3D('Test', '1'));

    expect(level.findObjectByName('Terrain')).toBeDefined();
    expect(level.findObjectByName('Skybox')).toBeDefined();
  });

  it('deactivates when its called via onPinTriggered by an Exit pin ', () => {
    const level = new Level('Test', new Asset3D('Test', '1'));
    const stateMachine = new StateMachine();
    stateMachine.addNode(level, true);

    stateMachine.OnLoop(0, 0);
    expect(level.mounted).toBe(true);

    // Fake this call for now
    level.onPinTriggered(level.getPin('Exit')!);
    stateMachine.OnLoop(0, 0);

    expect(level.mounted).toBe(false);
    expect(stateMachine.activeNodes.length).toBe(0);
  });

  it('will activate its Enter pin on a mount, and activate any containers linked to it', () => {
    const level = new Level('Test', new Asset3D('Test', '1'));
    const container = new Container('Container', new Asset3D('Test', '1'));
    const stateMachine = new StateMachine();
    stateMachine.addNode(level, true);
    level.addChild(container);
    new Link().connect(level.getPin('Enter')!, container.getPin('Enter')!);

    stateMachine.OnLoop(0, 0);
    expect(container.mounted).toBe(false);
    expect(level.mounted).toBe(true);

    stateMachine.OnLoop(0, 0);

    expect(container.mounted).toBe(true);
    expect(level.mounted).toBe(true);
  });

  it('will deactivate when a container Exit pin linked to its own is triggered', () => {
    const level = new Level('Test', new Asset3D('Test', '1'));
    const container = new Container('Container', new Asset3D('Test', '1'));
    const stateMachine = new StateMachine();
    stateMachine.addNode(level, true);
    level.addChild(container);
    new Link().connect(level.getPin('Enter')!, container.getPin('Enter')!);
    new Link().connect(container.getPin('Exit')!, level.getPin('Exit')!);

    stateMachine.OnLoop(0, 0);
    stateMachine.OnLoop(0, 0);
    expect(container.mounted).toBe(true);
    expect(level.mounted).toBe(true);

    stateMachine.sendSignal(container.getPin('Exit')!, true);
    stateMachine.OnLoop(0, 0);
    expect(container.mounted).toBe(false);
    expect(level.mounted).toBe(false);
  });

  it('finds an asset by id in any container, active or not', () => {
    const level = new Level('Test', new Asset3D('Test', '1'));
    const active = new Container('Active', new Asset3D('Test', '1'));
    const inactive = new Container('Inactive', new Asset3D('Test', '1'));
    const asset = new Asset3D('Portal', 'portal-id');
    inactive.addAsset(asset);
    level.addChild(active);
    level.addChild(inactive);

    expect(level.findAssetById('portal-id')).toBe(asset);
    expect(level.findAssetById('missing')).toBeNull();
  });
});
