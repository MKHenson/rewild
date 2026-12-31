import { PropValue, PropValueType } from 'models';
import {
  Graph,
  GraphNode,
  NodeDefinition,
  ParamDefinition,
  PinValue,
  validateGraph,
} from 'rewild-routing';
import {
  Card,
  Component,
  IconType,
  register,
  StyledIcon,
  theme,
  Typography,
} from 'rewild-ui';
import { nodeLibrary } from 'src/core/graph/gameNodes';
import { graphStore } from 'src/ui/stores/GraphStore';
import { projectStore } from 'src/ui/stores/ProjectStore';
import {
  nodeLabels,
  pinLabel,
  referenceOptions,
} from 'src/ui/utils/graphLabels';
import { press } from 'src/ui/utils/press';
import { PropertyValue } from './PropertyValue';

interface Props {}

interface Row {
  /** Everything the row shows. The row is rebuilt when it changes. */
  key: string;
  build: () => JSX.Element;
}

const FIELD_TYPES: Partial<Record<string, PropValueType>> = {
  bool: 'boolean',
  number: 'float',
  vec3: 'vec3',
  string: 'string',
  enum: 'enum',
  level: 'string',
  asset: 'enum',
  container: 'enum',
};

/** Edits the node selected in the graph: its params, and its links' order. */
@register('x-graph-node-properties')
export class GraphNodeProperties extends Component<Props> {
  init() {
    this.on(projectStore.dispatcher, () => this.render());
    this.on(graphStore.dispatcher, () => this.render());

    const list = (<div class="rows" />) as HTMLElement;
    const html = <Card stretched>{list}</Card>;

    let shownNodeId: string | null = null;
    // A row stays in place until what it shows changes, so saving one field
    // does not take the focus from the next.
    const shown = new Map<string, { key: string; element: HTMLElement }>();

    const showRows = (rows: Map<string, Row>) => {
      for (const [name, { element }] of shown)
        if (rows.get(name)?.key !== shown.get(name)?.key) {
          shown.delete(name);
          element.remove();
        }
      let next = list.firstElementChild;
      for (const [name, { key, build }] of rows) {
        const existing = shown.get(name);
        if (existing) {
          next = existing.element.nextElementSibling;
          continue;
        }
        const element = build() as HTMLElement;
        shown.set(name, { key, element });
        list.insertBefore(element, next);
      }
    };

    const iconButton = (
      icon: IconType,
      title: string,
      disabled: boolean,
      onPress: () => void
    ) => (
      <button
        class="icon-button"
        title={title}
        disabled={disabled}
        {...press(onPress)}>
        <StyledIcon icon={icon} size="xs" />
      </button>
    );

    const onParamChange = (nodeId: string, name: string, value: PinValue) => {
      graphStore.setParam(nodeId, name, value);
      // A refused or limited value leaves the field showing what was typed.
      const stored = graphStore.getParam(nodeId, name);
      if (JSON.stringify(stored) === JSON.stringify(value)) return;
      const row = shown.get(`param ${name}`);
      if (row) row.key = '';
      this.render();
    };

    const paramRow = (
      graph: Graph,
      node: GraphNode,
      name: string,
      param: ParamDefinition,
      labels: Map<string, string>
    ): Row => {
      const linkIndex = graph.links.findIndex(
        ({ to }) => to.node === node.id && to.pin === name
      );
      if (linkIndex >= 0) {
        const source = pinLabel(labels, graph.links[linkIndex].from);
        return {
          key: JSON.stringify([linkIndex, source]),
          build: () => (
            <div class="param" title={param.description ?? ''}>
              <Typography variant="label">{name}</Typography>
              <div class="link">
                <span class="link-label">{source}</span>
                {iconButton('x', 'Remove link', false, () =>
                  graphStore.removeLink(linkIndex)
                )}
              </div>
            </div>
          ),
        };
      }

      const value = graphStore.getParam(node.id, name);
      const references = referenceOptions(param);
      const isReference = !!references || param.type === 'level';
      const options = references
        ? [{ value: '', label: 'None' }, ...references]
        : (param.values ?? []).map((choice) => ({
            value: choice,
            label: choice,
          }));
      if (references && value && !options.some((o) => o.value === value))
        options.push({ value: value as string, label: 'Missing' });
      const fieldType = param.multiline ? 'text' : FIELD_TYPES[param.type];

      return {
        key: JSON.stringify([value, options]),
        build: () => (
          <div class="param" title={param.description ?? ''}>
            <Typography variant="label">{name}</Typography>
            {fieldType ? (
              <PropertyValue
                type={fieldType}
                customEditor={
                  param.type === 'level' ? 'level-select' : undefined
                }
                value={(value ?? '') as PropValue}
                options={options}
                valueOptions={{
                  min: param.min,
                  max: param.max,
                  step: 0.1,
                  precision: 3,
                }}
                refocus={false}
                onChange={(changed: PropValue) =>
                  onParamChange(
                    node.id,
                    name,
                    isReference && changed === '' ? null : (changed as PinValue)
                  )
                }
              />
            ) : (
              <span class="note">Set by a link</span>
            )}
          </div>
        ),
      };
    };

    const outputRow = (
      graph: Graph,
      node: GraphNode,
      name: string,
      labels: Map<string, string>
    ): Row => {
      const links = graph.links
        .map((link, index) => ({ link, index }))
        .filter(({ link }) => link.from.node === node.id)
        .filter(({ link }) => link.from.pin === name)
        .map(({ link, index }) => ({
          index,
          label: pinLabel(labels, link.to),
        }));

      return {
        key: JSON.stringify(links),
        build: () => (
          <div class="output">
            <Typography variant="label">{name}</Typography>
            {!links.length && <span class="note">No links</span>}
            {links.map(({ index, label }, i) => (
              <div class="link">
                <span class="link-label">{`${i + 1}. ${label}`}</span>
                {iconButton('arrow-up', 'Fire earlier', i === 0, () =>
                  graphStore.moveLink(index, -1)
                )}
                {iconButton(
                  'arrow-down',
                  'Fire later',
                  i === links.length - 1,
                  () => graphStore.moveLink(index, 1)
                )}
                {iconButton('x', 'Remove link', false, () =>
                  graphStore.removeLink(index)
                )}
              </div>
            ))}
          </div>
        ),
      };
    };

    const rowsOf = (
      graph: Graph,
      node: GraphNode,
      definition: NodeDefinition | null
    ): Map<string, Row> => {
      const labels = nodeLabels(graph);
      const label = labels.get(node.id)!;
      const messages = validateGraph(graph, nodeLibrary)
        .filter((issue) => issue.node === node.id)
        .map((issue) => issue.message);

      const rows = new Map<string, Row>();
      rows.set('title', {
        key: JSON.stringify([label, messages]),
        build: () => (
          <div class="heading">
            <div class="title">
              <Typography variant="h4">{label}</Typography>
              {iconButton('trash-2', 'Delete node', false, () =>
                graphStore.removeNode(node.id)
              )}
            </div>
            {definition && (
              <Typography variant="info">{definition.description}</Typography>
            )}
            {messages.map((message) => (
              <p class="error">{message}</p>
            ))}
          </div>
        ),
      });
      if (!definition || definition.version !== node.version) return rows;

      for (const [name, param] of Object.entries(definition.params))
        rows.set(`param ${name}`, paramRow(graph, node, name, param, labels));
      for (const name of definition.outputs)
        rows.set(`output ${name}`, outputRow(graph, node, name, labels));
      return rows;
    };

    return () => {
      const { graph, selectedNode: node } = graphStore;
      if (shownNodeId !== (node?.id ?? null)) {
        shownNodeId = node?.id ?? null;
        showRows(new Map());
      }
      if (graph && node)
        showRows(rowsOf(graph, node, nodeLibrary.get(node.definitionId)));
      return html;
    };
  }

  getStyle() {
    return StyledGraphNodeProperties;
  }
}

const StyledGraphNodeProperties = cssStylesheet(css`
  :host {
    display: block;
    height: 100%;
    width: 100%;
    font-family: var(--font-family);
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: ${theme.space.s};
  }

  .title {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .param {
    display: grid;
    grid-template-columns: 6rem minmax(0, 1fr);
    column-gap: ${theme.space.l};
    align-items: center;
    min-height: ${theme.sizes.control};
  }

  .link {
    display: flex;
    align-items: center;
    gap: ${theme.space.xs};
    min-width: 0;
    font-size: 13px;
  }

  .link-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .icon-button {
    display: flex;
    padding: ${theme.space.xs};
    background: transparent;
    border: none;
    border-radius: ${theme.sizes.radius};
    cursor: pointer;
  }

  .icon-button:hover {
    background: ${theme.colors.subtle400};
  }

  .icon-button:disabled {
    opacity: 0.3;
    pointer-events: none;
  }

  .note {
    font-size: 13px;
    color: ${theme.colors.onSurfaceLight};
  }

  .error {
    margin: 0;
    font-size: 13px;
    color: ${theme.colors.error400};
  }
`);
