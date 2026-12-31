import { LinkRoute, Point } from './layoutGraph';

const CORNER = 8;

/** The SVG path of a link. */
export function wirePath({ points, isReturn }: LinkRoute): string {
  return isReturn ? cornered(points) : curved(points);
}

/** Where a link's number goes, clear of the pins at its ends. */
export function wireMiddle({ points, isReturn }: LinkRoute): Point {
  const [a, b] = isReturn ? [points[2], points[3]] : points;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function curved(points: Point[]): string {
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const reach = Math.max(Math.abs(b.x - a.x) / 2, 20);
    path += ` C ${a.x + reach} ${a.y} ${b.x - reach} ${b.y} ${b.x} ${b.y}`;
  }
  return path;
}

function cornered(points: Point[]): string {
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const corner = points[i];
    const start = toward(corner, points[i - 1]);
    const end = toward(corner, points[i + 1]);
    path += ` L ${start.x} ${start.y} Q ${corner.x} ${corner.y} ${end.x} ${end.y}`;
  }
  const last = points[points.length - 1];
  return `${path} L ${last.x} ${last.y}`;
}

/** The point where a corner's curve meets the side toward `other`. */
function toward(corner: Point, other: Point): Point {
  const dx = other.x - corner.x;
  const dy = other.y - corner.y;
  const length = Math.hypot(dx, dy);
  if (!length) return corner;
  const share = Math.min(CORNER, length / 2) / length;
  return { x: corner.x + dx * share, y: corner.y + dy * share };
}
