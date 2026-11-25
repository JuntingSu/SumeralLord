// 特殊取值默认控件：tile/relativeTile/valueCid 走 ParamInputRegistry + PickerHost。
import { useEditorUi } from '../ui/context';
import { useFitWidth } from '../ui/use-fit-width';
import type { ParamControlProps } from '../ui/types';
import { formatLiteral } from '../../registry/display';
import { nodeCid } from '../model/nodes';
import { nodeSummary } from '../model/summary';
import { literalTypeFor } from '../model/param-types';
import { registerParamInput } from './registry';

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

function RelativeTileControl(props: ParamControlProps) {
  const { profile, mapView, anchor } = useEditorUi();
  const typeId = typeOf(props);
  const value = props.value?.kind === 'literal' ? props.value.value : null;
  const text = formatLiteral(typeId, value);
  const current =
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Number.isInteger((value as { q?: unknown }).q) &&
    Number.isInteger((value as { r?: unknown }).r)
      ? { q: Number((value as { q: unknown }).q), r: Number((value as { r: unknown }).r) }
      : null;
  return (
    <button
      type="button"
      className="tge-pick"
      disabled={props.disabled}
      style={{ maxWidth: useFitWidth(text, { maxCh: 10, extra: 8 }) }}
      title="打开相对位置棋盘"
      onClick={() => {
        void profile.pickers
          .pickRelativeTile({ showMap: !!mapView, anchor, value: current })
          .then((next) => {
            if (next && !Array.isArray(next)) {
              props.onChange({ kind: 'literal', type: typeId, value: { q: next.q, r: next.r } });
            }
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

registerParamInput({
  id: 'builtin.tile',
  priority: 10,
  match: (args) => args.typeId === 'tile',
  Control: TileControl,
  picker: 'tile',
});

registerParamInput({
  id: 'builtin.relativeTile',
  priority: 10,
  match: (args) => args.typeId === 'relativeTile',
  Control: RelativeTileControl,
  picker: 'relativeTile',
});

registerParamInput({
  id: 'builtin.valueCid',
  priority: 10,
  match: (args) => args.typeId === 'valueCid',
  Control: CidControl,
  picker: 'valueCid',
});
