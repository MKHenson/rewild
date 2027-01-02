import { NodeProgress } from './nodeImplementation';
import { GraphLink, PinValue } from './types';

export interface LinkActivity {
  link: GraphLink;
  /** How many triggers have crossed the link. Counts up for the whole run. */
  crossings: number;
}

export interface NodeActivity {
  id: string;
  /** True while the node, or the graph it stands for, runs. */
  running: boolean;
  /** How far a running node has got, or null when it cannot tell. */
  progress: NodeProgress | null;
  /** The value each param last gave. Params that were never read are left out. */
  params: Record<string, PinValue>;
}

/** What one graph of a `GraphRunner` has done so far, as plain JSON. */
export interface GraphActivity {
  graph: string;
  /** Differs for each `GraphRunner`, so a level that restarts has a new one. */
  run: number;
  /** The links that triggers have crossed. */
  links: LinkActivity[];
  nodes: NodeActivity[];
}
