import { Dispatcher } from 'rewild-common';
import { GraphActivity, GraphLink } from 'rewild-routing';
import { graphStore } from './GraphStore';
import { projectStore } from './ProjectStore';

export type LiveGraphStoreEvents = {
  kind: 'changed';
  /** The links that triggers crossed since the last event. */
  crossed: GraphLink[];
};

/** Gives what a graph has done so far, or null while its level is not running. */
export type GraphInspector = (
  levelId: string,
  graphId: string
) => GraphActivity | null;

/** Milliseconds between two looks at the running game. */
export const SAMPLE_INTERVAL = 100;

const NO_LINKS: GraphLink[] = [];

/** A name for a link that stays the same when the graph's other links change. */
export function linkKey({ from, to }: GraphLink): string {
  return JSON.stringify([from.node, from.pin, to.node, to.pin]);
}

/** What the graph open in the editor is doing in the running game. */
export class LiveGraphStore {
  /** Null while the open level is not running. */
  activity: GraphActivity | null = null;

  readonly dispatcher = new Dispatcher<LiveGraphStoreEvents>();

  private inspect: GraphInspector | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private crossings = new Map<string, number>();

  /** Follows a game until `detach`. */
  attach(inspect: GraphInspector) {
    this.detach();
    this.inspect = inspect;
    this.timer = setInterval(() => this.sample(), SAMPLE_INTERVAL);
  }

  detach() {
    clearInterval(this.timer);
    this.inspect = null;
    this.show(null, NO_LINKS);
  }

  private sample() {
    const level = projectStore.level;
    const before = this.activity;
    const now = (level && this.inspect?.(level.id, graphStore.graphId)) ?? null;
    const isSameRun = before?.run === now?.run;
    if (!isSameRun) this.crossings.clear();

    // What a graph did before it was opened is not news.
    const isJustOpened = isSameRun && before?.graph !== now?.graph;
    const crossed: GraphLink[] = [];
    if (isJustOpened) this.crossings.clear();
    for (const { link, crossings } of now?.links ?? []) {
      const key = linkKey(link);
      if (!isJustOpened && crossings !== this.crossings.get(key))
        crossed.push(link);
      this.crossings.set(key, crossings);
    }
    this.show(now, crossed);
  }

  private show(activity: GraphActivity | null, crossed: GraphLink[]) {
    if (!activity && !this.activity) return;
    this.activity = activity;
    this.dispatcher.dispatch({ kind: 'changed', crossed });
  }
}

export const liveGraphStore = new LiveGraphStore();
