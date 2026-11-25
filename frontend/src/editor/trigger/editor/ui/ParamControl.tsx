// 全区域共用参数控件：条件/效果/游离/值编辑区同一套渲染。
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LiteralValue, MapView, ParamDef, TypeId } from '@dl/shared';
import { componentsOf, domainOptions, getTypeDef, intersectTypes, statePathOptions } from '@dl/shared';
import { canFill } from '../../registry/cascade';
import { formatLiteral } from '../../registry/display';
import { insertTokenAt } from '../../registry/text-token';
import { createDefaultNode } from '../model/defaults';
import { isComponentNode, isMacroNode, nodeCid, nodeDef, resolveValueNode } from '../model/nodes';
import { ARG_TYPE, defaultValueFor, literalTypeFor, parseLiteral } from '../model/param-types';
import { nodeSummary, paramSummary } from '../model/summary';
import type { EditorDoc, EditorNode, EditorParam } from '../model/types';
import type { EditorProfile } from '../model/profile';
import { nodeParamOf, resolvePickers, type PickerDescriptor, type PickerEnv } from '../pickers/registry';
import { requestPicker } from '../pickers/modal-service';
import { useEditorUi, useParamIssues } from './context';
import { DropZone } from './DragLayer';
import { useFitWidth } from './use-fit-width';
import type { ParamControlProps } from './types';

const PATH_GROUP_LABEL: Record<string, string> = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

const SELECT_EXTRA = 18;

function detachFallback(param: ParamDef, typeId: TypeId | undefined, mapView: MapView | null): EditorParam {
  if (param.patch) return { kind: 'modifier', modifier: 'unchanged' };
  return { kind: 'literal', type: typeId, value: defaultValueFor(typeId, mapView) };
}

export function ParamControl(props: ParamControlProps) {
  const {
    node,
    param,
    value,
    path,
    accepted,
    profile,
    focus,
    disabled = false,
    variant = 'block',
    onChange,
    onFocus,
  } = props;
  const inline = variant === 'inline';
  const { state, mapView } = useEditorUi();
  const issues = useParamIssues(node.uid, path);
  const error = issues.some((issue) => issue.severity === 'error');
  const label = param.label ?? param.key;
  const typeId = literalTypeFor(param, value) ?? accepted[0];

  const tooltip = [
    label,
    `可接受：${accepted.length > 0 ? accepted.join(' / ') : '—'}`,
    `当前：${paramSummary(state.doc, node, param)}`,
    ...issues.map((issue) => issue.message),
  ].join('\n');

  const body = ((): ReactNode => {
    if (param.patch) {
      const unchanged = !value || (value.kind === 'modifier' && value.modifier === 'unchanged');
      return (
        <>
          <label className="tge-check">
            <input
              type="checkbox"
              checked={unchanged}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? { kind: 'modifier', modifier: 'unchanged' }
                    : { kind: 'literal', type: typeId, value: defaultValueFor(typeId, mapView) },
                )
              }
            />
            不修改
          </label>
          {!unchanged && (
            <ValueBody
              node={node}
              param={param}
              path={path}
              value={value}
              typeId={typeId}
              accepted={accepted}
              disabled={disabled}
              onChange={onChange}
            />
          )}
        </>
      );
    }

    if (param.modifiers) {
      const mode = value?.kind === 'modifier' ? value.modifier : 'value';
      return (
        <>
          <select
            className="tge-input tge-select"
            value={mode}
            disabled={disabled}
            onChange={(event) => {
              const next = event.target.value;
              if (next === 'value') {
                onChange({ kind: 'literal', type: typeId, value: defaultValueFor(typeId, mapView) });
              } else {
                onChange({ kind: 'modifier', modifier: next as 'unchanged' | 'flipped' });
              }
            }}
          >
            <option value="value">值</option>
            {param.modifiers.allowed.map((modifier) => (
              <option key={modifier} value={modifier}>
                {modifier === 'flipped' ? '取反' : '不修改'}
              </option>
            ))}
          </select>
          {mode === 'value' && (
            <ValueBody
              node={node}
              param={param}
              path={path}
              value={value}
              typeId={typeId}
              accepted={accepted}
              disabled={disabled}
              onChange={onChange}
            />
          )}
        </>
      );
    }

    return (
      <>
        {profile.allowHole && !inline && (
          <button
            type="button"
            className={`tge-mini${value?.kind === 'hole' ? ' tge-mini-on' : ''}`}
            title="设为宏参数洞"
            disabled={disabled}
            onClick={() =>
              onChange(
                value?.kind === 'hole'
                  ? { kind: 'literal', type: typeId, value: defaultValueFor(typeId, mapView) }
                  : { kind: 'hole', name: param.key },
              )
            }
          >
            参数
          </button>
        )}
        <ValueBody
          node={node}
          param={param}
          path={path}
          value={value}
          typeId={typeId}
          accepted={accepted}
          disabled={disabled}
          onChange={onChange}
        />
      </>
    );
  })();

  return (
    <DropZone
      target={{ kind: 'valueParam', nodeUid: node.uid, path, accepted }}
      className={`tge-param${inline ? ' tge-param-inline' : ''}${focus ? ' tge-focus' : ''}${error ? ' tge-error' : ''}${disabled ? ' tge-disabled' : ''}`}
      title={tooltip}
      onActivate={onFocus}
      disabled={disabled}
    >
      {!inline && <span className="tge-param-label">{label}</span>}
      {body}
    </DropZone>
  );
}

function ValueBody({
  node,
  param,
  path,
  value,
  typeId,
  accepted,
  disabled,
  onChange,
}: {
  node: EditorNode;
  param: ParamDef;
  path: string;
  value: EditorParam | undefined;
  typeId: TypeId | undefined;
  accepted: TypeId[];
  disabled: boolean;
  onChange(next: EditorParam): void;
}) {
  const { state, dispatch, mapView, profile, slotLabels, anchor } = useEditorUi();

  if (value?.kind === 'hole') {
    return (
      <HoleInput
        name={value.name}
        accepted={accepted}
        disabled={disabled}
        onChange={(name) => onChange({ kind: 'hole', name })}
      />
    );
  }
  if (value?.kind === 'slotRef') {
    return (
      <span className="tge-sentinel tge-sentinel-slot">
        槽位 {slotLabels?.[value.name] ?? value.name}
      </span>
    );
  }
  if (value?.kind === 'value') {
    const master = resolveValueNode(state.doc, value.node);
    return (
      <ValueChip
        text={nodeSummary(state.doc, master)}
        disabled={disabled}
        onOpen={() => {
          const trail = state.doc.values.some((entry) => entry.uid === node.uid)
            ? [...state.doc.selection.valueTrail.filter((uid) => uid !== master.uid), master.uid]
            : [master.uid];
          dispatch({ type: 'selectValue', uid: master.uid, trail });
        }}
        onRemove={() =>
          dispatch({
            type: 'detachParam',
            nodeUid: node.uid,
            path,
            fallback: detachFallback(param, typeId, mapView),
          })
        }
      />
    );
  }

  if (!typeId) return <span className="tge-sentinel">—</span>;

  const multi = accepted.length > 1;
  const pickerEnv = buildPickerEnv({
    node,
    param,
    path,
    typeId,
    accepted,
    value,
    doc: state.doc,
    mapView,
    context: profile.context,
    anchor,
    pickers: profile.pickers,
  });
  const candidates = resolvePickers(pickerEnv);
  const controlProps: ParamControlProps = {
    node,
    param,
    value,
    path,
    accepted,
    profile,
    focus: false,
    disabled,
    onChange,
    onFocus: () => undefined,
  };

  return (
    <>
      {multi && (
        <TypeSelect
          value={typeId}
          accepted={accepted}
          disabled={disabled}
          onChange={(next) =>
            onChange({
              kind: 'literal',
              type: next,
              value: defaultValueFor(next, mapView),
            })
          }
        />
      )}
      {candidates.length === 0 && (
        <LiteralControl
          node={node}
          param={param}
          typeId={typeId}
          value={value?.kind === 'literal' ? value.value : undefined}
          disabled={disabled}
          onChange={(next) => onChange({ kind: 'literal', type: typeId, value: next })}
        />
      )}
      {candidates.length === 1 && (() => {
        const picker = candidates[0];
        if (picker.Control) {
          const Control = picker.Control;
          return <Control {...controlProps} />;
        }
        if (picker.run) {
          return (
            <RunPickerButton
              picker={picker}
              env={pickerEnv}
              typeId={typeId}
              value={value}
              disabled={disabled}
              onChange={onChange}
            />
          );
        }
        return null;
      })()}
      {candidates.length > 1 && (
        <PickerChoiceButton
          candidates={candidates}
          env={pickerEnv}
          typeId={typeId}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      )}
    </>
  );
}

interface PickerEnvInput {
  node: EditorNode;
  param: ParamDef;
  path: string;
  typeId: TypeId;
  accepted: TypeId[];
  value: EditorParam | undefined;
  doc: EditorDoc;
  mapView: MapView | null;
  context: EditorProfile['context'];
  anchor?: number;
  pickers: EditorProfile['pickers'];
}

function readNodeParam(node: EditorNode, path: string, key: string): EditorParam | undefined {
  return nodeParamOf(node, path, key);
}

function buildPickerEnv(input: PickerEnvInput): PickerEnv {
  const readParam = (key: string): EditorParam | undefined => readNodeParam(input.node, input.path, key);
  const literalOf = (key: string) => {
    const found = readParam(key);
    return found?.kind === 'literal' ? found.value : undefined;
  };
  return {
    context: input.context,
    family: input.node.kind === 'component' ? input.node.family : undefined,
    op: input.node.kind === 'component' ? input.node.op : '',
    paramKey: input.param.key,
    paramPath: input.path,
    param: input.param,
    typeId: input.typeId,
    accepted: input.accepted,
    node: input.node,
    doc: input.doc,
    mapView: input.mapView,
    pickers: input.pickers,
    current: input.value?.kind === 'literal' ? input.value.value : undefined,
    anchor: input.anchor,
    readParam,
    literalOf,
  };
}

function RunPickerButton({
  picker,
  env,
  typeId,
  value,
  disabled,
  onChange,
}: {
  picker: PickerDescriptor;
  env: PickerEnv;
  typeId: TypeId;
  value: EditorParam | undefined;
  disabled: boolean;
  onChange(next: EditorParam): void;
}) {
  const text = value?.kind === 'literal' ? formatLiteral(typeId, value.value) : picker.label;
  return (
    <button
      type="button"
      className="tge-pick"
      disabled={disabled}
      style={{ maxWidth: useFitWidth(text, { maxCh: 12, extra: 8 }) }}
      title={picker.hint ?? picker.label}
      onClick={() => {
        if (!picker.run) return;
        void picker.run(env).then((next) => {
          if (next !== null) onChange({ kind: 'literal', type: typeId, value: next });
        });
      }}
    >
      {text}
    </button>
  );
}

/** 多候选：每次填值都要求选择输入方式。 */
function PickerChoiceButton({
  candidates,
  env,
  typeId,
  value,
  disabled,
  onChange,
}: {
  candidates: PickerDescriptor[];
  env: PickerEnv;
  typeId: TypeId;
  value: EditorParam | undefined;
  disabled: boolean;
  onChange(next: EditorParam): void;
}) {
  const text = value?.kind === 'literal' ? formatLiteral(typeId, value.value) : '填值…';
  return (
    <button
      type="button"
      className="tge-pick"
      disabled={disabled}
      style={{ maxWidth: useFitWidth(text, { maxCh: 12, extra: 8 }) }}
      title="选择输入方式"
      onClick={() => {
        void requestPicker({
          kind: 'choice',
          title: '选择输入方式',
          options: candidates.map((candidate) => ({
            id: candidate.id,
            label: candidate.label,
            hint: candidate.hint,
          })),
        }).then((chosen) => {
          if (typeof chosen !== 'string') return;
          const picker = candidates.find((candidate) => candidate.id === chosen);
          if (!picker?.run) return;
          void picker.run(env).then((next) => {
            if (next !== null) onChange({ kind: 'literal', type: typeId, value: next });
          });
        });
      }}
    >
      {text}
    </button>
  );
}

function ValueChip({
  text,
  onOpen,
  onRemove,
  disabled,
}: {
  text: string;
  onOpen: () => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  return (
    <span className="tge-value-chip">
      <button type="button" className="tge-value-chip-main" disabled={disabled} title="在值编辑区打开" onClick={onOpen}>
        {text}
      </button>
      <button type="button" className="tge-value-chip-x" disabled={disabled} title="解除值组件" onClick={onRemove}>
        ×
      </button>
    </span>
  );
}

function ValueSourceSelect({
  node,
  path,
  accepted,
  disabled,
}: {
  node: EditorNode;
  path: string;
  accepted: TypeId[];
  disabled: boolean;
}) {
  const { state, dispatch, mapView, profile } = useEditorUi();
  const options = useMemo(
    () =>
      componentsOf('value').filter(
        (def) => profile.isOpAllowed('value', def.op) && canFill(def, accepted, { types: {} }),
      ),
    [accepted, profile],
  );
  const existing = useMemo(
    () =>
      state.doc.values.filter((value) => {
        if (isMacroNode(value)) return false;
        const def = nodeDef(value);
        return (
          !!def &&
          def.family === 'value' &&
          profile.isOpAllowed('value', def.op) &&
          canFill(def, accepted, { types: {} })
        );
      }),
    [state.doc.values, accepted, profile],
  );

  return (
    <select
      className="tge-input tge-select tge-source-select"
      value=""
      disabled={disabled}
      title="改为值组件"
      onChange={(event) => {
        const raw = event.target.value;
        if (!raw) return;
        if (raw.startsWith('val:')) {
          dispatch({ type: 'attachValue', nodeUid: node.uid, path, valueUid: raw.slice(4) });
          return;
        }
        const def = componentsOf('value').find((entry) => entry.op === raw);
        if (!def) return;
        const created = createDefaultNode(def, 'value', state.ids, {
          mapView,
          context: profile.context,
        });
        dispatch({
          type: 'insertNode',
          node: created.node,
          target: { kind: 'param', nodeUid: node.uid, path },
          values: created.values,
        });
      }}
    >
      <option value="">值组件…</option>
      {existing.length > 0 && (
        <optgroup label="已存值">
          {existing.map((value) => (
            <option key={value.uid} value={`val:${value.uid}`}>
              {valueCidLabel(value)} {nodeSummary(state.doc, value)}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="新建">
        {options.map((def) => (
          <option key={def.op} value={def.op}>
            {def.display.label}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function valueCidLabel(node: EditorNode): string {
  const cid = nodeCid(node);
  return cid ? `[${cid}]` : '';
}

// ---------- 通用字面量控件 ----------

function LiteralControl({
  node,
  param,
  typeId,
  value,
  disabled,
  onChange,
}: {
  node: EditorNode;
  param: ParamDef;
  typeId: TypeId;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const type = getTypeDef(typeId);
  if (type?.shape === 'wildcard') return <span className="tge-sentinel">任意</span>;
  if (!type) return <TextInput value={value} disabled={disabled} onChange={onChange} />;

  if (type.widget === 'statePathPicker') {
    return <PathControl node={node} value={value} disabled={disabled} onChange={onChange} />;
  }
  if (type.widget === 'valueCidPicker') {
    return <CidSelect value={value} disabled={disabled} onChange={onChange} />;
  }
  if (type.shape === 'list' || type.widget === 'listEditor') {
    return (
      <ListEditor
        node={node}
        param={param}
        element={type.element ?? 'int'}
        accepted={type.element ? [type.element] : []}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  if (type.shape === 'enum' || type.widget === 'select' || type.widget === 'positionPicker') {
    return (
      <SelectControl
        typeId={typeId}
        options={type.values ?? []}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  if (type.widget === 'toggle' || type.runtimeType === 'boolean') {
    return (
      <input
        type="checkbox"
        checked={value === true}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    );
  }
  if (type.id === 'tile' || type.id === 'relativeTile') {
    return <TilePickButton typeId={typeId} value={value} disabled={disabled} onChange={onChange} />;
  }

  const { mapView } = useEditorUi();
  if (type.domainSource && mapView) {
    return <DomainSelect typeId={typeId} value={value} disabled={disabled} onChange={onChange} />;
  }

  if (
    type.runtimeType === 'string' &&
    param.key === 'text' &&
    !isMacroNode(node) &&
    (node.op === 'show_text' || node.op === 'show_choice_text')
  ) {
    return <TextWithVars value={String(value ?? '')} disabled={disabled} onChange={onChange} />;
  }
  if (type.runtimeType === 'number') {
    return <NumberInput value={value} disabled={disabled} onChange={onChange} />;
  }
  return <TextInput value={value} disabled={disabled} onChange={onChange} />;
}

function HoleInput({
  name,
  accepted,
  disabled,
  onChange,
}: {
  name: string;
  accepted: TypeId[];
  disabled: boolean;
  onChange(next: string): void;
}) {
  const { holeOptions, holeTypes, renameHole } = useEditorUi();
  const [draft, setDraft] = useState(name);
  const listId = useRef(`tge-hole-list-${Math.random().toString(36).slice(2)}`).current;
  const options = (holeOptions ?? []).filter((option) => {
    if (option === name) return false;
    const types = holeTypes?.[option] ?? [];
    if (types.length === 0 || accepted.length === 0) return true;
    return types.some((left) => accepted.some((right) => intersectTypes(left, right) !== undefined));
  });
  useEffect(() => setDraft(name), [name]);

  const commit = (): void => {
    const next = draft.trim();
    if (!next) {
      setDraft(name);
      return;
    }
    if (next === name) return;
    if (renameHole) renameHole(name, next);
    else onChange(next);
  };

  return (
    <>
      <input
        className="tge-input tge-hole-input"
        style={{ width: useFitWidth(draft || name, { minCh: 4 }) }}
        value={draft}
        list={options.length > 0 ? listId : undefined}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
          if (event.key === 'Escape') {
            setDraft(name);
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      {options.length > 0 && (
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      )}
    </>
  );
}

function DomainSelect({
  typeId,
  value,
  disabled,
  onChange,
}: {
  typeId: TypeId;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { mapView } = useEditorUi();
  if (!mapView) return <TextInput value={value} disabled={disabled} onChange={onChange} />;
  const options = domainOptions(typeId, { map: mapView, typeId });
  if (options.length === 0) return <TextInput value={value} disabled={disabled} onChange={onChange} />;
  const current = options.find((option) => String(option.value) === String(value));
  return (
    <select
      className="tge-input tge-select"
      style={{ width: useFitWidth(current?.label ?? String(value ?? ''), { maxCh: 12, extra: SELECT_EXTRA }) }}
      value={String(value ?? '')}
      disabled={disabled}
      onChange={(event) => onChange(parseLiteral(typeId, event.target.value))}
    >
      {options.map((option) => (
        <option key={String(option.value)} value={String(option.value)}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function TypeSelect({
  value,
  accepted,
  disabled,
  onChange,
}: {
  value: TypeId;
  accepted: TypeId[];
  disabled: boolean;
  onChange(next: TypeId): void;
}) {
  return (
    <select
      className="tge-input tge-select"
      style={{ width: useFitWidth(value, { maxCh: 10, extra: SELECT_EXTRA }) }}
      value={value}
      disabled={disabled}
      title="值类型"
      onChange={(event) => onChange(event.target.value)}
    >
      {accepted.map((type) => (
        <option key={type} value={type}>
          {getTypeDef(type)?.label ?? type}
        </option>
      ))}
    </select>
  );
}

function NumberInput({
  value,
  disabled,
  onChange,
}: {
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const text = String(typeof value === 'number' ? value : 0);
  return (
    <input
      className="tge-input"
      style={{ width: useFitWidth(text, { minCh: 3, extra: 6 }) }}
      type="number"
      value={typeof value === 'number' ? value : 0}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  );
}

function TextInput({
  value,
  disabled,
  onChange,
}: {
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const text = String(value ?? '');
  return (
    <input
      className="tge-input"
      style={{ width: useFitWidth(text || '文本', { minCh: 4 }) }}
      value={text}
      placeholder="—"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function SelectControl({
  typeId,
  options,
  value,
  disabled,
  onChange,
}: {
  typeId: TypeId;
  options: Array<{ value: LiteralValue; label: string }>;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const current = options.find((option) => String(option.value) === String(value));
  const label = current?.label ?? String(value ?? '—');
  return (
    <select
      className="tge-input tge-select"
      style={{ width: useFitWidth(label, { maxCh: 8, extra: SELECT_EXTRA }) }}
      value={String(value ?? '')}
      title={typeId}
      disabled={disabled}
      onChange={(event) => {
        const found = options.find((option) => String(option.value) === event.target.value);
        onChange(found ? found.value : event.target.value);
      }}
    >
      {options.map((option) => (
        <option key={String(option.value)} value={String(option.value)}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function CidSelect({
  value,
  disabled,
  onChange,
}: {
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { state } = useEditorUi();
  const options = state.doc.values.filter((node) => !!nodeCid(node));
  return (
    <select
      className="tge-input tge-select"
      value={String(value ?? '')}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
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

function TilePickButton({
  typeId,
  value,
  disabled,
  onChange,
}: {
  typeId: TypeId;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { profile, mapView, anchor } = useEditorUi();
  const text = formatLiteral(typeId, value ?? null);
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
      disabled={disabled}
      style={{ maxWidth: useFitWidth(text, { maxCh: 10, extra: 8 }) }}
      title={typeId === 'relativeTile' ? '打开相对位置棋盘' : '在棋盘上拾取'}
      onClick={() => {
        if (typeId === 'relativeTile') {
          if (!profile.pickers.pickRelativeTile) return;
          void profile.pickers
            .pickRelativeTile({ showMap: !!mapView, anchor, value: current })
            .then((next) => {
              if (next && !Array.isArray(next)) onChange({ q: next.q, r: next.r });
            });
          return;
        }
        void profile.pickers.pickTile().then((tile) => {
          if (tile !== null) onChange(tile);
        });
      }}
    >
      {text}
    </button>
  );
}

// ---------- 状态路径 ----------

function PathControl({
  node,
  value,
  disabled,
  onChange,
}: {
  node: EditorNode;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { mapView } = useEditorUi();
  const options = mapView ? mapView.paths() : statePathOptions();
  const path = typeof value === 'string' ? value : String(value ?? '');
  const option = options.find((entry) => entry.value === path);
  const params = Array.isArray(option?.meta?.params) ? (option.meta.params as string[]) : [];
  const groups = new Map<string, typeof options>();
  for (const entry of options) {
    const group = String(entry.group ?? 'global');
    const list = groups.get(group) ?? [];
    list.push(entry);
    groups.set(group, list);
  }
  const currentLabel = option?.label ?? path;
  const width = useFitWidth(currentLabel, { maxCh: 42, extra: SELECT_EXTRA });

  return (
    <>
      <select
        className="tge-input tge-select"
        style={{ width }}
        value={path}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {[...groups.entries()].map(([group, list]) => (
          <optgroup key={group} label={PATH_GROUP_LABEL[group] ?? group}>
            {list.map((entry) => (
              <option key={String(entry.value)} value={String(entry.value)}>
                {entry.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {params.map((key) => (
        <PathArg
          key={key}
          node={node}
          argKey={key}
          argType={ARG_TYPE[key] ?? 'int'}
          listAllowed={!isMacroNode(node) && (node.op === 'state_assert' || (isComponentNode(node) && node.listFromArg === key))}
        />
      ))}
      {!isMacroNode(node) && node.op === 'state_assert' && params.length > 0 && (
        <ListFromArgSelect node={node} params={params} />
      )}
    </>
  );
}

function PathArg({
  node,
  argKey,
  argType,
  listAllowed,
}: {
  node: EditorNode;
  argKey: string;
  argType: TypeId;
  listAllowed: boolean;
}) {
  const { state, dispatch, mapView } = useEditorUi();
  const args = node.params.args;
  const field = args?.kind === 'args' ? args.fields[argKey] : undefined;
  const mode =
    field?.kind === 'value'
      ? 'value'
      : field?.kind === 'hole'
        ? 'hole'
        : field?.kind === 'slotRef'
          ? 'slot'
          : field?.kind === 'literal' && field.type?.startsWith('Any<')
            ? 'any'
            : field?.kind === 'literal' && Array.isArray(field.value)
              ? 'list'
              : 'literal';
  const accepted = [argType];
  const path = `args.${argKey}`;

  const setField = (next: EditorParam): void => {
    dispatch({ type: 'setParam', uid: node.uid, path, value: next });
  };

  return (
    <span className="tge-path-arg">
      <span className="tge-arg-key">{argKey}</span>
      <select
        className="tge-input tge-select"
        value={mode}
        disabled={false}
        title="参数模式"
        onChange={(event) => {
          const next = event.target.value;
          if (next === 'any') setField({ kind: 'literal', type: `Any<${argType}>`, value: null });
          else if (next === 'list') setField({ kind: 'literal', type: `List<${argType}>`, value: [] });
          else if (next === 'hole') setField({ kind: 'hole', name: argKey });
          else setField({ kind: 'literal', type: argType, value: defaultValueFor(argType, mapView) });
        }}
      >
        <option value="literal">具体</option>
        <option value="any">任意</option>
        {listAllowed && <option value="list">列表</option>}
        <option value="value">值组件</option>
        <option value="hole">参数</option>
      </select>
      {mode === 'literal' && (
        <LiteralControl
          node={node}
          param={HYDRATED_ARG_PARAM}
          typeId={argType}
          value={field?.kind === 'literal' ? field.value : undefined}
          disabled={false}
          onChange={(next) => setField({ kind: 'literal', type: argType, value: next })}
        />
      )}
      {mode === 'hole' && field?.kind === 'hole' && (
        <HoleInput
          name={field.name}
          accepted={accepted}
          disabled={false}
          onChange={(name) => setField({ kind: 'hole', name })}
        />
      )}
      {mode === 'slot' && field?.kind === 'slotRef' && (
        <span className="tge-sentinel">槽位 {field.name}</span>
      )}
      {mode === 'any' && <span className="tge-sentinel">任意值</span>}
      {mode === 'list' && (
        <ListEditor
          node={node}
          param={HYDRATED_ARG_PARAM}
          element={argType}
          accepted={accepted}
          value={field?.kind === 'literal' ? field.value : undefined}
          disabled={false}
          onChange={(next) => setField({ kind: 'literal', type: `List<${argType}>`, value: next })}
        />
      )}
      {mode === 'value' && field?.kind === 'value' && (
        <ValueChip
          text={nodeSummary(state.doc, resolveValueNode(state.doc, field.node))}
          disabled={false}
          onOpen={() =>
            dispatch({ type: 'selectValue', uid: resolveValueNode(state.doc, field.node).uid })
          }
          onRemove={() => setField({ kind: 'literal', type: argType, value: defaultValueFor(argType, mapView) })}
        />
      )}
      {mode === 'value' && field?.kind !== 'value' && (
        <ValueSourceSelect node={node} path={path} accepted={accepted} disabled={false} />
      )}
    </span>
  );
}

const HYDRATED_ARG_PARAM: ParamDef = {
  key: 'args',
  label: '参数',
  type: { kind: 'static', accepted: [] },
};

function ListFromArgSelect({ node, params }: { node: EditorNode; params: string[] }) {
  const { dispatch } = useEditorUi();
  return (
    <select
      className="tge-input tge-select"
      title="列表投影参数"
      value={isComponentNode(node) ? node.listFromArg ?? '' : ''}
      onChange={(event) =>
        dispatch({ type: 'setListFromArg', uid: node.uid, arg: event.target.value || null })
      }
    >
      <option value="">不投影列表</option>
      {params.map((key) => (
        <option key={key} value={key}>
          {key} 列表
        </option>
      ))}
    </select>
  );
}

// ---------- 列表 ----------

function ListEditor({
  node,
  param,
  element,
  accepted,
  value,
  disabled,
  onChange,
}: {
  node: EditorNode;
  param: ParamDef;
  element: TypeId;
  accepted: TypeId[];
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { mapView, profile, anchor } = useEditorUi();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const items = Array.isArray(value) ? value : [];
  const reorderable = !isMacroNode(node) && node.op === 'set_turn_order' && param.key === 'order';
  const seatSuggested =
    reorderable && mapView ? mapView.seats().map((entry) => entry.value) : undefined;
  const textPaths =
    !isMacroNode(node) && node.op === 'show_choice_text' && param.key === 'options'
      ? mapView?.paths() ?? []
      : undefined;

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  return (
    <span className="tge-list">
      {items.map((item, index) => (
        <span
          key={index}
          className="tge-list-row"
          draggable={reorderable && !disabled}
          onDragStart={() => setDragIndex(index)}
          onDragOver={(event) => {
            if (reorderable) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!reorderable || dragIndex === null) return;
            event.preventDefault();
            move(dragIndex, index);
            setDragIndex(null);
          }}
        >
          {reorderable && <span className="tge-drag-handle">⠿</span>}
          {textPaths ? (
            <TextWithVars
              value={String(item ?? '')}
              disabled={disabled}
              paths={textPaths}
              onChange={(next) => onChange(items.map((entry, i) => (i === index ? next : entry)))}
            />
          ) : (
            <LiteralControl
              node={node}
              param={param}
              typeId={element}
              value={item}
              disabled={disabled}
              onChange={(next) => onChange(items.map((entry, i) => (i === index ? next : entry)))}
            />
          )}
          <button
            type="button"
            className="tge-mini"
            title="删除元素"
            disabled={disabled}
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </span>
      ))}
      <button
        type="button"
        className="tge-mini"
        title="添加元素"
        disabled={disabled}
        onClick={() => onChange([...items, defaultValueFor(element, mapView)])}
      >
        ＋
      </button>
      {element === 'relativeTile' && (
        <button
          type="button"
          className="tge-mini"
          title="一次选取多个相对位置"
          disabled={disabled}
          onClick={() => {
            const current = items.filter(
              (entry): entry is { q: number; r: number } =>
                !!entry &&
                typeof entry === 'object' &&
                !Array.isArray(entry) &&
                Number.isInteger((entry as { q?: unknown }).q) &&
                Number.isInteger((entry as { r?: unknown }).r),
            );
            void profile.pickers
              .pickRelativeTile({
                multiple: true,
                value: current,
                showMap: !!mapView,
                anchor,
              })
              .then((next) => {
                if (Array.isArray(next)) {
                  onChange(next.map((entry) => ({ q: entry.q, r: entry.r })));
                }
              });
          }}
        >
          多选
        </button>
      )}
      {items.length === 0 && seatSuggested && seatSuggested.length > 0 && (
        <button type="button" className="tge-mini" disabled={disabled} onClick={() => onChange([...seatSuggested])}>
          填入全部座次
        </button>
      )}
      {accepted.length === 0 && profile.context === 'macro' && (
        <span className="tge-sentinel">元素类型由参数洞决定</span>
      )}
    </span>
  );
}

// ---------- 文本变量 ----------

function TextWithVars({
  value,
  onChange,
  disabled,
  paths: explicitPaths,
}: {
  value: string;
  onChange(next: LiteralValue): void;
  disabled: boolean;
  paths?: Array<{ value: LiteralValue; label: string }>;
}) {
  const { mapView } = useEditorUi();
  const paths = explicitPaths ?? mapView?.paths() ?? [];
  const inputRef = useRef<HTMLInputElement | null>(null);
  const width = useFitWidth(value || '文本', { maxCh: 24 });
  const insert = (path: LiteralValue) => {
    const token = `{${String(path)}}`;
    const element = inputRef.current;
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? start;
    const inserted = insertTokenAt(value, start, end, token);
    onChange(inserted.text);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(inserted.cursor, inserted.cursor);
    });
  };
  return (
    <span className="tge-text-vars">
      <input
        ref={inputRef}
        className="tge-input"
        style={{ width }}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <select
        className="tge-input tge-select"
        value=""
        title="插入文本变量"
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value) insert(event.target.value);
        }}
      >
        <option value="">插入变量…</option>
        {paths.map((entry) => (
          <option key={String(entry.value)} value={String(entry.value)}>
            {entry.label}
          </option>
        ))}
      </select>
    </span>
  );
}

// 供值编辑区判断附加状态
