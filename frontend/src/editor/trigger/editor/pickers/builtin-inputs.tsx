// 内置 picker：地块、相对偏移、值引用。
// 每个 picker 声明产出类型、列表能力与适用范围；同参数位多候选时由 ParamControl 弹选择器。
import { offsetFromTile, parseGenericTypeId } from '@dl/shared';
import { useEditorUi } from '../ui/context';
import { useFitWidth } from '../ui/use-fit-width';
import type { ParamControlProps } from '../ui/types';
import { formatLiteral } from '../../registry/display';
import { nodeCid } from '../model/nodes';
import { nodeSummary } from '../model/summary';
import { literalTypeFor } from '../model/param-types';
import type { RelativeTile } from '../model/profile';
import { requestPicker } from './modal-service';
import { registerPicker, type PickerEnv } from './registry';

function typeOf(props: ParamControlProps): string {
  return literalTypeFor(props.param, props.value) ?? props.accepted[0] ?? 'int';
}

function TileControl(props: ParamControlProps) {
  const { profile } = useEditorUi();
  const typeId = typeOf(props);
  const value = props.value?.kind === 'literal' ? props.value.value : null;
  const text = formatLiteral(typeId, value);
  const width = useFitWidth(text, { maxCh: 10, extra: 8 });
  if (profile.context !== 'map') {
    const number = typeof value === 'number' ? value : 0;
    return (
      <input
        className="tge-input"
        style={{ width: useFitWidth(String(number), { minCh: 3, extra: 6 }) }}
        type="number"
        disabled={props.disabled}
        value={number}
        onChange={(event) => props.onChange({ kind: 'literal', type: typeId, value: Number(event.target.value) })}
      />
    );
  }
  return (
    <button
      type="button"
      className="tge-pick"
      disabled={props.disabled}
      style={{ maxWidth: width }}
      title="在棋盘上拾取地块"
      onClick={() => {
        void profile.pickers.pickTile().then((tile) => {
          if (tile !== null) props.onChange({ kind: 'literal', type: typeId, value: tile });
        });
      }}
    >
      {text}
    </button>
  );
}

function CidControl(props: ParamControlProps) {
  const { state } = useEditorUi();
  const typeId = typeOf(props);
  const value = props.value?.kind === 'literal' ? props.value.value : '';
  const options = state.doc.values.filter((node) => !!nodeCid(node));
  return (
    <select
      className="tge-input tge-select"
      value={String(value ?? '')}
      disabled={props.disabled}
      onChange={(event) => props.onChange({ kind: 'literal', type: typeId, value: event.target.value })}
    >
      <option value="">选择 cid…</option>
      {options.map((node) => (
        <option key={node.uid} value={nodeCid(node)}>
          {nodeCid(node)} {nodeSummary(state.doc, node)}
        </option>
      ))}
    </select>
  );
}

/** 相对偏移的锚点：取同节点的 anchor 参数（页面元素值）。 */
function anchorOf(env: PickerEnv): number | undefined {
  const sibling = env.literalOf('anchor');
  return typeof sibling === 'number' && Number.isInteger(sibling) ? sibling : undefined;
}

function offsetOf(value: unknown): RelativeTile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const q = (value as { q?: unknown }).q;
  const r = (value as { r?: unknown }).r;
  if (!Number.isInteger(q) || !Number.isInteger(r)) return null;
  return { q: Number(q), r: Number(r) };
}

registerPicker({
  id: 'builtin.tile',
  label: '棋盘拾取',
  hint: '在地图上点击地块',
  produces: ['tile'],
  list: 'never',
  scopes: ['map'],
  priority: 10,
  Control: TileControl,
});

registerPicker({
  id: 'builtin.tile.number',
  label: '地块编号',
  hint: '直接输入地块索引',
  produces: ['tile'],
  list: 'never',
  scopes: ['terrain', 'macro'],
  Control: TileControl,
});

registerPicker({
  id: 'builtin.relativeTile.board',
  label: '相对棋盘',
  hint: '在六边形盘面上点选偏移',
  produces: ['relativeTile'],
  list: 'optional',
  scopes: 'any',
  priority: 20,
  async run(env) {
    const multiple = parseGenericTypeId(env.typeId)?.kind === 'List';
    const current = multiple
      ? (Array.isArray(env.current) ? env.current : [])
          .map((item) => offsetOf(item))
          .filter((item): item is RelativeTile => item !== null)
      : offsetOf(env.current);
    const next = await env.pickers.pickRelativeTile({
      showMap: !!env.mapView,
      anchor: anchorOf(env),
      value: current,
      multiple,
    });
    if (next === null) return null;
    return Array.isArray(next)
      ? next.map((item) => ({ q: item.q, r: item.r }))
      : { q: next.q, r: next.r };
  },
});

registerPicker({
  id: 'builtin.relativeTile.map',
  label: '地图点击',
  hint: '在地图上点选地块，按锚点反推偏移',
  produces: ['relativeTile'],
  list: 'never',
  scopes: ['map'],
  priority: 30,
  available(env) {
    return !!env.mapView && typeof env.mapView.geometry === 'function' && anchorOf(env) !== undefined;
  },
  async run(env) {
    const anchor = anchorOf(env);
    const geo = env.mapView?.geometry();
    if (anchor === undefined || !geo) return null;
    const tile = await env.pickers.pickTile();
    if (tile === null) return null;
    return offsetFromTile(anchor, tile, geo);
  },
});

registerPicker({
  id: 'builtin.relativeTile.offset',
  label: '偏移数值',
  hint: '直接填写 Δq / Δr',
  produces: ['relativeTile'],
  list: 'never',
  scopes: 'any',
  priority: 10,
  async run(env) {
    const value = await requestPicker({
      kind: 'offset',
      title: '相对偏移',
      value: offsetOf(env.current),
      anchor: anchorOf(env),
    });
    return (value as RelativeTile | null) ?? null;
  },
});

registerPicker({
  id: 'builtin.valueCid',
  label: '值引用',
  hint: '选择已有 cid',
  produces: ['valueCid'],
  list: 'never',
  scopes: 'any',
  Control: CidControl,
});
