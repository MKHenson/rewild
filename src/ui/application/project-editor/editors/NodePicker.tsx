import { NodeDefinition } from 'rewild-routing';
import { Component, Icon, Input, Popup, register, theme } from 'rewild-ui';
import { nodeLibrary } from 'src/core/graph/gameNodes';
import { graphStore } from 'src/ui/stores/GraphStore';
import { definitionLabel, isEvent } from 'src/ui/utils/graphLabels';

interface Props {
  /** False for a node type that would be added without a link. */
  canLink: (definitionId: string) => boolean;
  onPick: (definitionId: string) => void;
  onClose: () => void;
}

/** A dialog to search the node library and pick a node type. */
@register('x-node-picker')
export class NodePicker extends Component<Props> {
  init() {
    const { canLink, onPick, onClose } = this.props;

    let shown: { definition: NodeDefinition; row: HTMLElement }[] = [];
    let active = 0;

    const setActive = (index: number) => {
      shown[active]?.row.classList.remove('active');
      active = index;
      shown[active]?.row.classList.add('active');
    };

    const list = (<div class="list" />) as HTMLElement;

    const search = (text: string) => {
      const words = text.trim().toLowerCase();
      const matches = nodeLibrary
        .getAll()
        .filter(({ id }) => graphStore.canAdd(id))
        .filter(({ id, category, description }) =>
          `${definitionLabel(id)} ${category} ${description}`
            .toLowerCase()
            .includes(words)
        );
      const categories = new Set(matches.map(({ category }) => category));

      shown = [];
      list.replaceChildren();
      for (const category of categories) {
        list.append(<h4>{category}</h4>);
        for (const definition of matches) {
          if (definition.category !== category) continue;
          const { id, description } = definition;
          const index = shown.length;
          const row = (
            <div
              class={`row ${canLink(id) ? '' : 'unlinked'}`}
              onmousemove={() => index !== active && setActive(index)}
              onclick={() => onPick(id)}>
              <div class="name">
                {isEvent(definition) && <Icon icon="zap" size="xs" />}
                {definitionLabel(id)}
              </div>
              <div class="description">{description}</div>
            </div>
          ) as HTMLElement;
          if (!canLink(id))
            row.append(<div class="note">Added without a link</div>);
          shown.push({ definition, row });
          list.append(row);
        }
      }
      if (!shown.length) list.append(<p class="none">No nodes match</p>);

      const isNamed = ({ id }: NodeDefinition) =>
        definitionLabel(id).toLowerCase().includes(words);
      const first = [
        shown.findIndex(
          ({ definition }) => isNamed(definition) && canLink(definition.id)
        ),
        shown.findIndex(({ definition }) => isNamed(definition)),
      ].find((index) => index >= 0);
      setActive(first ?? 0);
      shown[active]?.row.scrollIntoView?.({ block: 'nearest' });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // The editor's own shortcuts wait while the dialog is open.
      e.stopPropagation();
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step && shown.length) {
        setActive((active + step + shown.length) % shown.length);
        shown[active].row.scrollIntoView?.({ block: 'nearest' });
      } else if (e.key === 'Enter' && shown[active])
        onPick(shown[active].definition.id);
      else if (e.key === 'Escape') onClose();
      else return;
      e.preventDefault();
    };

    const input = (
      <Input fullWidth placeholder="Search nodes" onInput={search} />
    ) as Input;
    const popup = (
      <Popup open onClose={onClose}>
        <div class="picker" onkeydown={onKeyDown}>
          {input}
          {list}
        </div>
      </Popup>
    );
    search('');

    this.onMount = () => input.shadow!.querySelector('input')!.focus();

    return () => popup;
  }

  getStyle() {
    return StyledNodePicker;
  }
}

const StyledNodePicker = cssStylesheet(css`
  .picker {
    display: flex;
    flex-direction: column;
    gap: ${theme.space.s};
    width: 420px;
    height: min(480px, 70vh);
    font-family: var(--font-family);
    font-size: 13px;
    user-select: none;
  }

  .list {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  h4 {
    margin: ${theme.space.xl} ${theme.space.s} ${theme.space.s};
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: ${theme.colors.onSurfaceLight};
  }

  h4:first-child {
    margin-top: ${theme.space.s};
  }

  .row {
    margin: 0 ${theme.space.s} ${theme.space.xs} ${theme.space.m};
    padding: ${theme.space.s};
    border-radius: ${theme.sizes.radius};
    cursor: pointer;
  }

  .row.active {
    background: color-mix(in srgb, currentColor 14%, transparent);
  }

  .name {
    display: flex;
    align-items: center;
    gap: ${theme.space.xs};
    font-size: 14px;
    font-weight: 500;
  }

  .name x-icon {
    color: ${theme.colors.success400};
  }

  .description,
  .note,
  .none {
    font-size: 12px;
    color: ${theme.colors.onSurfaceLight};
  }

  .note {
    font-style: italic;
  }

  .unlinked .name,
  .unlinked .description {
    opacity: 0.55;
  }
`);
