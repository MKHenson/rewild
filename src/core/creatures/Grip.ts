import { Vector3 } from 'rewild-common';
import type { Leap } from './actions/Leap';
import type { BodyAction, MovementSystem } from './MovementSystem';

/** Something that holds prey in its jaws, as a shark drags the player off. */
export interface Captor {
  /** Where the held prey is pulled to, into `out`. False once it has let go. */
  mouth(out: Vector3): boolean;
  /** Radians of heading a held body lies at. Left out, it keeps its own. */
  across?(): number;
}

/** A creature's jaws: `reach` model metres ahead of its pivot along its
 *  nose, `drop` under that line and `side` toward its +X, sized by its
 *  scale. A hold elsewhere on its body, as a fin, works the same way. With
 *  `crosswise`, a held body lies across them. */
export class Jaws implements Captor {
  holding = false;

  constructor(
    private readonly system: MovementSystem,
    private readonly reach: number,
    private readonly drop: number,
    /** The mode that holds, so it lets go once another takes the body. */
    private readonly mode: string,
    private readonly side = 0,
    private readonly crosswise = false
  ) {}

  across(): number {
    return this.system.heading + (this.crosswise ? Math.PI / 2 : 0);
  }

  mouth(out: Vector3): boolean {
    const { system } = this;
    if (
      !this.holding ||
      system.dead ||
      system.stranded ||
      system.activeMode !== this.mode
    )
      return false;
    this.at(out);
    return true;
  }

  /** Where it holds, held or not, into `out`. */
  at(out: Vector3): Vector3 {
    const { system } = this;
    const reach = this.reach * system.scale;
    const drop = this.drop * system.scale;
    const cos = Math.cos(system.pitch);
    const sin = Math.sin(system.pitch);
    const along = cos * reach + sin * drop;
    const side = this.side * system.scale;
    const sinH = Math.sin(system.heading);
    const cosH = Math.cos(system.heading);
    return out.set(
      system.x + sinH * along + cosH * side,
      system.y + sin * reach - cos * drop,
      system.z + cosH * along - sinH * side
    );
  }
}

/** Its leap, calling `onTop` once at the top of the arc, as it tosses what
 *  it holds, or as the leap ends short of it. */
export class Toss implements BodyAction {
  private lastY = 0;
  private done = false;

  constructor(
    private readonly leap: Leap,
    private readonly onTop: () => void
  ) {}

  start(system: MovementSystem): boolean {
    if (!this.leap.start(system)) return false;
    this.lastY = system.y;
    this.done = false;
    return true;
  }

  update(dt: number, system: MovementSystem): boolean {
    const going = this.leap.update(dt, system);
    if (this.leap.phase === 'air' && system.y < this.lastY) this.top();
    this.lastY = system.y;
    return going;
  }

  end(system: MovementSystem): void {
    this.leap.end(system);
    this.top();
  }

  private top(): void {
    if (this.done) return;
    this.done = true;
    this.onTop();
  }
}
