import { Node } from './Node';
import { Pin } from './Pin';

describe('Node', () => {
  it('is not disposed by default', () => {
    const node = new Node('test');
    expect(node.isDisposed).toBe(false);
  });

  it('is not mounted by default', () => {
    const node = new Node('test');
    expect(node.mounted).toBe(false);
  });

  it('is auto-disposed by default', () => {
    const node = new Node('test');
    expect(node.autoDispose).toBe(true);
  });

  it('is not initialized by default', () => {
    const node = new Node('test');
    expect(node.initialized).toBe(false);
  });

  it('becomes mounted when mounted is called', () => {
    const node = new Node('test');
    node.mount();
    expect(node.mounted).toBe(true);
  });

  it('becomes unmounted when unmounted is called', () => {
    const node = new Node('test');
    node.mount();
    expect(node.mounted).toBe(true);

    node.unMount();
    expect(node.mounted).toBe(false);
  });

  it('can add a node as a child of this node', () => {
    const parentNode = new Node('parent');
    const childNode1 = new Node('child01');

    parentNode.addChild(childNode1);
    expect(parentNode.children.length).toBe(1);
    expect(childNode1.parent).toBe(parentNode);
  });

  it('can remove a node as a child of this node', () => {
    const parentNode = new Node('parent');
    const childNode1 = new Node('child01');
    const childNode2 = new Node('child02');
    parentNode.addChild(childNode1).addChild(childNode2);

    parentNode.removeChild(childNode1);
    expect(parentNode.children.length).toBe(1);
    expect(parentNode.children.at(0)).toBe(childNode2);
    expect(childNode1.parent).toBe(null);
  });

  it('will dispose all children when disposed', () => {
    const parentNode = new Node('parent');
    const childNode1 = new Node('child01');
    const childNode2 = new Node('child02');
    parentNode.addChild(childNode1).addChild(childNode2);

    parentNode.dispose();
    expect(parentNode.children.length).toBe(0);
    expect(childNode1.isDisposed).toBe(true);
    expect(childNode2.isDisposed).toBe(true);
    expect(parentNode.isDisposed).toBe(true);
  });

  it('can add a pin to this node', () => {
    const parentNode = new Node('parent');
    const pin = new Pin('pin');
    parentNode.addPin(pin);

    expect(parentNode.pins.length).toBe(1);
    expect(pin.node).toBe(parentNode);
  });

  it('can remove a pin from this node', () => {
    const parentNode = new Node('parent');
    const pin1 = new Pin('pin01');
    const pin2 = new Pin('pin02');
    parentNode.addPin(pin1);
    parentNode.addPin(pin2);

    parentNode.removePin(pin1);
    expect(parentNode.pins.length).toBe(1);
    expect(parentNode.pins.at(0)).toBe(pin2);
    expect(pin1.node).toBe(null);
  });

  it('will dispose all pins when disposed', () => {
    const parentNode = new Node('parent');
    const pin1 = new Pin('pin01');
    const pin2 = new Pin('pin02');
    parentNode.addPin(pin1);
    parentNode.addPin(pin2);

    parentNode.dispose();
    expect(parentNode.pins.length).toBe(0);
    expect(pin1.disposed).toBe(true);
    expect(pin2.disposed).toBe(true);
  });

  it('can get a pin by name', () => {
    const parentNode = new Node('parent');
    const pin1 = new Pin('pin01');
    const pin2 = new Pin('pin02');
    parentNode.addPin(pin1);
    parentNode.addPin(pin2);

    expect(parentNode.getPin('pin01')).toBe(pin1);
    expect(parentNode.getPin('pin02')).toBe(pin2);
  });
});
