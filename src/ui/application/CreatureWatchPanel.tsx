import { Component, register } from 'rewild-ui';
import { CreatureWatch, WATCH_COLUMNS } from '../../core/debug/CreatureWatch';

interface Props {}

/** Milliseconds between refreshes, quick enough to follow a leap. */
const REFRESH_MS = 200;

/**
 * Shows what each member of a watched creature group is doing. The console's
 * `watchCreatures(kind)` opens it on the nearest group of that kind, and
 * `watchCreatures()` closes it.
 */
@register('x-creature-watch-panel')
export class CreatureWatchPanel extends Component<Props> {
  init() {
    let handle = 0;
    const titleElm = (<span class="title" />) as HTMLElement;
    const groupElm = (<div class="group" />) as HTMLElement;
    const headElm = (<tr />) as HTMLElement;
    const bodyElm = (<tbody />) as HTMLElement;
    for (const column of WATCH_COLUMNS)
      headElm.appendChild((<th>{column}</th>) as HTMLElement);
    const tableElm = (
      <table>
        <thead>{headElm}</thead>
        {bodyElm}
      </table>
    ) as HTMLElement;
    const root = (
      <div class="panel">
        <div class="titlebar">
          {titleElm}
          <span class="hint">watchCreatures() closes</span>
        </div>
        {groupElm}
        {tableElm}
      </div>
    ) as HTMLElement;
    root.hidden = true;

    const paint = () => {
      const kind = CreatureWatch.kind;
      root.hidden = !kind;
      if (!kind) return;
      const report = CreatureWatch.report();
      if (!report) {
        titleElm.textContent = kind;
        groupElm.textContent = `no ${kind} near`;
        bodyElm.textContent = '';
        return;
      }
      titleElm.textContent = report.title;
      groupElm.textContent = '';
      for (const line of report.group)
        groupElm.appendChild((<div>{line}</div>) as HTMLElement);
      tableElm.hidden = report.rows.length === 0;
      while (bodyElm.children.length > report.rows.length)
        bodyElm.lastElementChild!.remove();
      for (let r = 0; r < report.rows.length; r++) {
        let row = bodyElm.children[r] as HTMLElement | undefined;
        if (!row) {
          row = (<tr />) as HTMLElement;
          for (let c = 0; c < WATCH_COLUMNS.length; c++)
            row.appendChild((<td />) as HTMLElement);
          bodyElm.appendChild(row);
        }
        const cells = report.rows[r];
        for (let c = 0; c < cells.length; c++)
          row.children[c].textContent = cells[c];
      }
    };

    this.onMount = () => {
      handle = window.setInterval(paint, REFRESH_MS);
    };

    this.onCleanup = () => {
      window.clearInterval(handle);
    };

    return () => root;
  }

  getStyle() {
    return StyledCreatureWatchPanel;
  }
}

const StyledCreatureWatchPanel = cssStylesheet(css`
  :host {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 9000;
    pointer-events: none;
  }

  .panel {
    margin: 12px;
    background: rgba(8, 14, 22, 0.72);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid rgba(120, 200, 255, 0.22);
    border-radius: 4px;
    color: #cfe6f5;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    line-height: 1.6;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  }

  .titlebar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 9px;
    border-bottom: 1px solid rgba(120, 200, 255, 0.16);
    background: rgba(120, 200, 255, 0.06);
  }

  .title {
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #7fd4ff;
  }

  .hint {
    color: rgba(207, 230, 245, 0.4);
    margin-left: auto;
  }

  .group {
    padding: 4px 9px;
    color: rgba(207, 230, 245, 0.75);
  }

  table {
    border-collapse: collapse;
    margin: 0 4px 6px;
  }

  th {
    text-align: left;
    font-weight: normal;
    color: rgba(127, 212, 255, 0.7);
    padding: 0 6px;
  }

  td {
    padding: 0 6px;
    white-space: nowrap;
  }

  tbody tr:nth-child(odd) {
    background: rgba(120, 200, 255, 0.05);
  }
`);
