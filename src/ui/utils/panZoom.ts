import { Point } from './layoutGraph';

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
const GRID = 24;
const MARGIN = 32;
/** How far the mouse moves, in pixels, before a press counts as a drag. */
export const DRAG_DISTANCE = 4;

/**
 * Moves `world` within `viewport`. The wheel zooms at the mouse. Dragging with
 * the middle button, or with the left on anything that does not take the press,
 * pans. A left press that does not drag calls `onClick`.
 */
export class PanZoom {
  private x = MARGIN;
  private y = MARGIN;
  private zoom = 1;
  private endDrag: (() => void) | null = null;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly world: HTMLElement,
    private readonly onClick: () => void
  ) {
    viewport.addEventListener('wheel', this.onWheel, { passive: false });
    viewport.addEventListener('mousedown', this.onMouseDown);
    this.apply();
  }

  /** Ends any drag. Call when the viewport leaves the page. */
  dispose() {
    this.endDrag?.();
  }

  /** A mouse position as a point in the world. */
  toWorld(clientX: number, clientY: number): Point {
    const { left, top } = this.viewport.getBoundingClientRect();
    return {
      x: (clientX - left - this.x) / this.zoom,
      y: (clientY - top - this.y) / this.zoom,
    };
  }

  /** Moves the view by a distance in the world. */
  shift(x: number, y: number) {
    this.x += x * this.zoom;
    this.y += y * this.zoom;
    this.apply();
  }

  /** Shows all of a world of this size, without enlarging it. */
  fit(width: number, height: number) {
    const { clientWidth, clientHeight } = this.viewport;
    if (!clientWidth || !clientHeight || !width || !height) return;
    this.zoom = clampZoom(
      Math.min(
        1,
        (clientWidth - MARGIN * 2) / width,
        (clientHeight - MARGIN * 2) / height
      )
    );
    this.x = (clientWidth - width * this.zoom) / 2;
    this.y = (clientHeight - height * this.zoom) / 2;
    this.apply();
  }

  /** Pans just enough to show a box of the world. */
  reveal({ x, y }: Point, width: number, height: number) {
    const { clientWidth, clientHeight } = this.viewport;
    if (!clientWidth || !clientHeight) return;
    const move = (start: number, size: number, available: number) => {
      const end = start + size;
      if (start < MARGIN) return MARGIN - start;
      return end > available - MARGIN
        ? Math.max(available - MARGIN - end, MARGIN - start)
        : 0;
    };
    const { zoom } = this;
    this.x += move(this.x + x * zoom, width * zoom, clientWidth);
    this.y += move(this.y + y * zoom, height * zoom, clientHeight);
    this.apply();
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const before = this.toWorld(e.clientX, e.clientY);
    this.zoom = clampZoom(this.zoom * Math.exp(-pixels * 0.0015));
    const after = this.toWorld(e.clientX, e.clientY);
    this.shift(after.x - before.x, after.y - before.y);
  };

  private onMouseDown = (e: MouseEvent) => {
    const isLeft = e.button === 0;
    if ((!isLeft && e.button !== 1) || e.defaultPrevented) return;
    // Stops the browser's own middle button scrolling.
    if (!isLeft) e.preventDefault();
    this.endDrag?.();

    const { x, y } = this;
    let dragged = false;
    const onMove = (move: MouseEvent) => {
      const dx = move.clientX - e.clientX;
      const dy = move.clientY - e.clientY;
      if (!dragged && Math.hypot(dx, dy) < DRAG_DISTANCE) return;
      dragged = true;
      this.viewport.classList.add('panning');
      this.x = x + dx;
      this.y = y + dy;
      this.apply();
    };
    const onUp = (up: MouseEvent) => {
      if (up.button !== e.button) return;
      this.endDrag?.();
      if (isLeft && !dragged) this.onClick();
    };
    this.endDrag = () => {
      this.endDrag = null;
      this.viewport.classList.remove('panning');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  private apply() {
    const { x, y, zoom } = this;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    this.viewport.style.backgroundPosition = `${x}px ${y}px`;
    this.viewport.style.backgroundSize = `${GRID * zoom}px ${GRID * zoom}px`;
  }
}

function clampZoom(zoom: number): number {
  return Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM);
}
