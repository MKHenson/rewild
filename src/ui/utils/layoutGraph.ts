export interface Point {
  x: number;
  y: number;
}

export interface LayoutNode {
  id: string;
  width: number;
  height: number;
}

/** Joins two nodes. `fromY` and `toY` are how far down each its pin is. */
export interface LayoutLink {
  from: string;
  to: string;
  fromY: number;
  toY: number;
}

export interface LinkRoute {
  points: Point[];
  /** True for a link back to an earlier node, which runs below the others. */
  isReturn: boolean;
}

export interface GraphLayout {
  /** The top left corner of each node. */
  nodes: Map<string, Point>;
  /** One for each link, in the order they were given. */
  routes: LinkRoute[];
  width: number;
  height: number;
}

const COLUMN_GAP = 90;
const ROW_GAP = 28;
const GROUP_GAP = 56;
const LANE_GAP = 14;
const MIN_ROW_WIDTH = 900;
const SWEEPS = 8;

/** A node in its column, or a gap held open for a link passing through. */
interface Item {
  node: LayoutNode | null;
  height: number;
  order: number;
  y: number;
  before: Edge[];
  after: Edge[];
}

/** Joins items of neighbouring columns. */
interface Edge {
  from: Item;
  to: Item;
  fromY: number;
  toY: number;
}

/**
 * Places nodes in columns, left to right along their links. Groups of nodes
 * that are not linked to each other are stacked, and nodes without links go in
 * rows at the bottom.
 */
export function layoutGraph(
  nodes: LayoutNode[],
  links: LayoutLink[]
): GraphLayout {
  const layout: GraphLayout = {
    nodes: new Map(),
    routes: new Array(links.length),
    width: 0,
    height: 0,
  };

  const single: LayoutNode[] = [];
  let top = 0;
  for (const group of findGroups(nodes, links)) {
    const own = links
      .map((link, index) => ({ link, index }))
      .filter(({ link }) => group.some((node) => node.id === link.from));
    if (!own.length) {
      single.push(...group);
      continue;
    }
    const placed = layoutGroup(
      group,
      own.map(({ link }) => link)
    );
    for (const [id, { x, y }] of placed.nodes)
      layout.nodes.set(id, { x, y: y + top });
    placed.routes.forEach(({ points, isReturn }, i) => {
      layout.routes[own[i].index] = {
        points: points.map(({ x, y }) => ({ x, y: y + top })),
        isReturn,
      };
    });
    layout.width = Math.max(layout.width, placed.width);
    layout.height = top + placed.height;
    top = layout.height + GROUP_GAP;
  }

  const rowWidth = Math.max(layout.width, MIN_ROW_WIDTH);
  let x = 0;
  for (const { id, width, height } of single) {
    if (x > 0 && x + width > rowWidth) {
      x = 0;
      top = layout.height + ROW_GAP;
    }
    layout.nodes.set(id, { x, y: top });
    layout.width = Math.max(layout.width, x + width);
    layout.height = Math.max(layout.height, top + height);
    x += width + ROW_GAP;
  }
  return layout;
}

function findGroups(nodes: LayoutNode[], links: LayoutLink[]): LayoutNode[][] {
  const neighbours = new Map<string, string[]>();
  for (const { id } of nodes) neighbours.set(id, []);
  for (const { from, to } of links) {
    neighbours.get(from)!.push(to);
    neighbours.get(to)!.push(from);
  }

  const seen = new Set<string>();
  const groups: LayoutNode[][] = [];
  for (const { id } of nodes) {
    if (seen.has(id)) continue;
    const ids = new Set([id]);
    for (const member of ids)
      for (const other of neighbours.get(member)!) ids.add(other);
    ids.forEach((member) => seen.add(member));
    groups.push(nodes.filter((node) => ids.has(node.id)));
  }
  return groups;
}

function layoutGroup(nodes: LayoutNode[], links: LayoutLink[]): GraphLayout {
  const { columnOf, returns, order } = assignColumns(nodes, links);
  const columns: Item[][] = [];
  const widths: number[] = [];
  const items = new Map<string, Item>();

  const addItem = (column: number, node: LayoutNode | null): Item => {
    const list = (columns[column] ??= []);
    const height = node?.height ?? 0;
    const order = list.length;
    const item: Item = { node, height, order, y: 0, before: [], after: [] };
    list.push(item);
    widths[column] = Math.max(widths[column] ?? 0, node?.width ?? 0);
    return item;
  };
  const join = (from: Item, to: Item, fromY: number, toY: number) => {
    const edge = { from, to, fromY, toY };
    from.after.push(edge);
    to.before.push(edge);
  };

  for (const node of order)
    items.set(node.id, addItem(columnOf.get(node.id)!, node));

  /** The gaps each link passes through. */
  const passes = links.map((link) => {
    const gaps: Item[] = [];
    if (returns.has(link)) return gaps;
    let from = items.get(link.from)!;
    let fromY = link.fromY;
    const last = columnOf.get(link.to)!;
    for (let c = columnOf.get(link.from)! + 1; c < last; c++) {
      const gap = addItem(c, null);
      gaps.push(gap);
      join(from, gap, fromY, 0);
      from = gap;
      fromY = 0;
    }
    join(from, items.get(link.to)!, fromY, link.toY);
    return gaps;
  });

  orderColumns(columns);
  placeRows(columns);

  const all = columns.flat();
  const top = Math.min(...all.map((item) => item.y));
  for (const item of all) item.y -= top;
  let height = Math.max(...all.map((item) => item.y + item.height));

  const lefts: number[] = [];
  let width = 0;
  widths.forEach((columnWidth, c) => {
    lefts[c] = c ? width + COLUMN_GAP : 0;
    width = lefts[c] + columnWidth;
  });

  const placed = new Map<string, Point>();
  for (const [id, item] of items)
    placed.set(id, { x: lefts[columnOf.get(id)!], y: item.y });

  let lane = 0;
  const bottom = height;
  const routes = links.map((link, i): LinkRoute => {
    const from = columnOf.get(link.from)!;
    const to = columnOf.get(link.to)!;
    const start = {
      x: lefts[from] + items.get(link.from)!.node!.width,
      y: items.get(link.from)!.y + link.fromY,
    };
    const end = { x: lefts[to], y: items.get(link.to)!.y + link.toY };

    if (!returns.has(link)) {
      const through = passes[i].flatMap(({ y }, gap) => {
        const x = lefts[from + 1 + gap];
        return [
          { x, y },
          { x: x + widths[from + 1 + gap], y },
        ];
      });
      return { points: [start, ...through, end], isReturn: false };
    }

    lane++;
    const inset = 16 + (lane % 5) * 8;
    const right = lefts[from] + widths[from] + inset;
    const left = end.x - inset;
    const y = bottom + ROW_GAP / 2 + lane * LANE_GAP;
    height = y;
    return {
      points: [
        start,
        { x: right, y: start.y },
        { x: right, y },
        { x: left, y },
        { x: left, y: end.y },
        end,
      ],
      isReturn: true,
    };
  });

  return { nodes: placed, routes, width, height };
}

/**
 * Puts each node one column after the last node that links to it. Links that
 * would close a loop are left out, as `returns`.
 */
function assignColumns(nodes: LayoutNode[], links: LayoutLink[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, LayoutLink[]>();
  for (const { id } of nodes) outgoing.set(id, []);
  for (const link of links) outgoing.get(link.from)!.push(link);

  const returns = new Set<LayoutLink>();
  const open = new Set<string>();
  const done = new Set<string>();
  const order: LayoutNode[] = [];
  const finished: string[] = [];

  const visit = (id: string) => {
    if (done.has(id)) return;
    done.add(id);
    open.add(id);
    order.push(byId.get(id)!);
    for (const link of outgoing.get(id)!)
      if (open.has(link.to)) returns.add(link);
      else visit(link.to);
    open.delete(id);
    finished.push(id);
  };

  const linked = new Set(
    links.filter(({ from, to }) => from !== to).map(({ to }) => to)
  );
  for (const { id } of nodes) if (!linked.has(id)) visit(id);
  for (const { id } of nodes) visit(id);

  const columnOf = new Map(nodes.map(({ id }) => [id, 0]));
  const forward = (id: string) =>
    outgoing.get(id)!.filter((link) => !returns.has(link));
  for (const id of finished.reverse())
    for (const { to } of forward(id))
      columnOf.set(to, Math.max(columnOf.get(to)!, columnOf.get(id)! + 1));

  // A node nothing links to sits beside the first node it leads to.
  for (const { id } of nodes) {
    const next = forward(id).map(({ to }) => columnOf.get(to)!);
    if (!linked.has(id) && next.length) columnOf.set(id, Math.min(...next) - 1);
  }
  return { columnOf, returns, order };
}

/** Orders each column so that few links cross. */
function orderColumns(columns: Item[][]): void {
  const at = (item: Item, y: number) =>
    item.order + (item.height ? (y / item.height) * 0.9 : 0.45);
  const save = () => columns.map((column) => column.slice());
  const apply = (saved: Item[][]) =>
    saved.forEach((column, c) => {
      columns[c] = column;
      column.forEach((item, i) => (item.order = i));
    });

  const countCrossings = () => {
    let count = 0;
    for (const column of columns) {
      const edges = column.flatMap((item) => item.after);
      for (let i = 0; i < edges.length; i++)
        for (let j = i + 1; j < edges.length; j++) {
          const a = edges[i];
          const b = edges[j];
          const from = at(a.from, a.fromY) - at(b.from, b.fromY);
          const to = at(a.to, a.toY) - at(b.to, b.toY);
          if (from * to < 0) count++;
        }
    }
    return count;
  };

  let best = save();
  let fewest = countCrossings();
  for (let sweep = 0; sweep < SWEEPS && fewest > 0; sweep++) {
    const isForward = sweep % 2 === 0;
    const sequence = isForward ? columns : columns.slice().reverse();
    for (const column of sequence) {
      const keys = new Map(
        column.map((item) => [
          item,
          isForward
            ? mean(item.before.map((e) => at(e.from, e.fromY))) ?? item.order
            : mean(item.after.map((e) => at(e.to, e.toY))) ?? item.order,
        ])
      );
      column.sort((a, b) => keys.get(a)! - keys.get(b)!);
      column.forEach((item, i) => (item.order = i));
    }
    const crossings = countCrossings();
    if (crossings < fewest) {
      fewest = crossings;
      best = save();
    }
  }
  apply(best);
}

/** Sets each item's `y` so that links run as level as they can. */
function placeRows(columns: Item[][]): void {
  for (const column of columns) spread(column, () => 0);
  for (let sweep = 0; sweep <= SWEEPS; sweep++) {
    const isForward = sweep % 2 === 0;
    const sequence = isForward ? columns : columns.slice().reverse();
    for (const column of sequence)
      spread(
        column,
        (item) =>
          mean(
            isForward
              ? item.before.map((e) => e.from.y + e.fromY - e.toY)
              : item.after.map((e) => e.to.y + e.toY - e.fromY)
          ) ?? item.y
      );
  }
}

/** Moves a column's items as near as they can be to `wanted`, without overlap. */
function spread(column: Item[], wanted: (item: Item) => number): void {
  const blocks: { sum: number; items: Item[] }[] = [];
  const offsets = new Map<Item, number>();
  let offset = 0;
  for (const item of column) {
    offsets.set(item, offset);
    let block = { sum: wanted(item) - offset, items: [item] };
    offset += item.height + ROW_GAP;
    let last = blocks[blocks.length - 1];
    while (
      last &&
      last.sum / last.items.length > block.sum / block.items.length
    ) {
      block = {
        sum: last.sum + block.sum,
        items: [...last.items, ...block.items],
      };
      blocks.pop();
      last = blocks[blocks.length - 1];
    }
    blocks.push(block);
  }
  for (const { sum, items } of blocks)
    for (const item of items) item.y = sum / items.length + offsets.get(item)!;
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
