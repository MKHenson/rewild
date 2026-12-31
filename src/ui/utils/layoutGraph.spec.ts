import { layoutGraph, LayoutLink } from './layoutGraph';

const WIDTH = 100;
const HEIGHT = 60;
const make = (...ids: string[]) =>
  ids.map((id) => ({ id, width: WIDTH, height: HEIGHT }));
const link = (from: string, to: string, fromY = 30, toY = 30): LayoutLink => ({
  from,
  to,
  fromY,
  toY,
});

function expectNoOverlap(nodes: Map<string, { x: number; y: number }>) {
  const all = Array.from(nodes.values());
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++)
      expect(
        Math.abs(all[i].x - all[j].x) >= WIDTH ||
          Math.abs(all[i].y - all[j].y) >= HEIGHT
      ).toBe(true);
}

describe('layoutGraph', () => {
  it('runs a chain level, from left to right', () => {
    const { nodes, routes } = layoutGraph(make('c', 'b', 'a'), [
      link('a', 'b'),
      link('b', 'c'),
    ]);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => nodes.get(id)!);
    expect(a.x).toBeLessThan(b.x);
    expect(b.x).toBeLessThan(c.x);
    expect([b.y, c.y]).toEqual([a.y, a.y]);
    expect(routes[0]).toEqual({
      points: [
        { x: a.x + WIDTH, y: 30 },
        { x: b.x, y: 30 },
      ],
      isReturn: false,
    });
  });

  it('uncrosses links and keeps nodes apart', () => {
    const { nodes } = layoutGraph(make('s', 'a', 'b', 'x', 'y'), [
      link('s', 'a', 10),
      link('s', 'b', 50),
      link('a', 'y'),
      link('b', 'x'),
    ]);
    expect(nodes.get('a')!.y).toBeLessThan(nodes.get('b')!.y);
    expect(nodes.get('y')!.y).toBeLessThan(nodes.get('x')!.y);
    expectNoOverlap(nodes);
  });

  it('routes a long link around the nodes it passes', () => {
    const { nodes, routes } = layoutGraph(make('a', 'b', 'c'), [
      link('a', 'b'),
      link('b', 'c'),
      link('a', 'c'),
    ]);
    const b = nodes.get('b')!;
    const [, passing] = routes[2].points;
    expect(passing.x).toBe(b.x);
    expect(passing.y < b.y || passing.y > b.y + HEIGHT).toBe(true);
  });

  it('runs a loop back below the nodes', () => {
    const { nodes, routes, height } = layoutGraph(make('a', 'b'), [
      link('a', 'b'),
      link('b', 'a'),
      link('b', 'b'),
    ]);
    expect(routes.map((route) => route.isReturn)).toEqual([false, true, true]);
    const lowest = Math.max(...routes[1].points.map((point) => point.y));
    expect(lowest).toBeGreaterThan(nodes.get('b')!.y + HEIGHT);
    expect(height).toBeGreaterThanOrEqual(lowest);
  });

  it('lays out a graph that is only a loop', () => {
    const { nodes } = layoutGraph(make('a', 'b'), [
      link('a', 'b'),
      link('b', 'a'),
    ]);
    expect(nodes.get('a')!.x).toBeLessThan(nodes.get('b')!.x);
  });

  it('stacks separate groups, with unlinked nodes below', () => {
    const { nodes } = layoutGraph(make('lone', 'a', 'b', 'c', 'd'), [
      link('a', 'b'),
      link('c', 'd'),
    ]);
    expect(nodes.get('c')!.y).toBeGreaterThan(nodes.get('a')!.y + HEIGHT);
    expect(nodes.get('lone')!.y).toBeGreaterThan(nodes.get('c')!.y + HEIGHT);
    expectNoOverlap(nodes);
  });

  it('lays out an empty graph', () => {
    expect(layoutGraph([], [])).toMatchObject({ width: 0, height: 0 });
  });
});
