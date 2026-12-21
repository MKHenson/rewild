import { Component, register, theme } from 'rewild-ui';
import { serverStatus } from '../../api/server-status';

interface Props {}

@register('x-server-status-notice')
export class ServerStatusNotice extends Component<Props> {
  init() {
    this.on(serverStatus.dispatcher);

    return () =>
      serverStatus.starting ? (
        <div class="notice" role="status">
          The server is starting up. This can take up to a minute.
        </div>
      ) : null;
  }

  getStyle() {
    return css`
      :host {
        position: fixed;
        bottom: ${theme.space.l};
        left: 50%;
        transform: translateX(-50%);
        z-index: 1000;
        pointer-events: none;
      }

      .notice {
        background: ${theme.colors.surface};
        border: 1px solid ${theme.colors.onSurfaceBorder};
        color: ${theme.colors.onSurface};
        box-shadow: ${theme.colors.shadowShort2};
        padding: ${theme.space.s} ${theme.space.l};
        border-radius: 4px;
        font-size: ${theme.colors.fontSizeSmall};
        font-family: var(--font-family);
        white-space: nowrap;
      }
    `;
  }
}
