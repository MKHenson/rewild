import { Link } from './Link';
import { Pin } from './Pin';

describe('Link', () => {
  it('can connect two pins to a link', () => {
    const link = new Link();
    const source = new Pin('source');
    const destination = new Pin('destination');

    link.connect(source, destination);

    expect(link.sourcePin).toBe(source);
    expect(link.destinationPin).toBe(destination);
    expect(source.links.length).toBe(1);
    expect(destination.links.length).toBe(1);
    expect(source.links[0]).toBe(link);
    expect(destination.links[0]).toBe(link);
  });
});
