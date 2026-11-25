// 统一的参数槽：主输入框 + 拖放绑定 + "…"入口 + 悬浮类型信息。
// 所有区域（卡片/句子内联/宏面板/路径参数/列表元素）共用这一个组件。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LiteralValue, TypeId } from '@dl/shared';
import { getTypeDef, parseGenericTypeId } from '@dl/shared';
import { useFitWidth } from '../use-fit-width';
import { DropZone } from '../DragLayer';
import { useEditorUi, useParamIssues } from '../context';
import { isComponentNode, isMacroNode, resolveValueNode } from '../../model/nodes';
import { nodeSummary } from '../../model/summary';
import type { EditorNode, EditorParam } from '../../model/types';
import type { ParamControlProps } from '../types';
import {
  buildSlotModel,
  formatSlotValue,
  parseSlotText,
  SELECT_LIMIT,
  slotDefaultValue,
  slotOptions,
  type SlotModel,
  type SlotOption,
} from './model';
import { SlotMenu } from './SlotMenu';

const PATH_GROUP_LABEL: Record<string, string> = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

/** 路径参数类型表（与 shared 的 state path 模板参数对应）。 */
const ARG_TYPE: Record<string, TypeId> = {
  seat: 'seat',
  tile: 'tile',
  trigger: 'triggerId',
  text: 'textId',
  var: 'varId',
};

export function ParamSlot(props: ParamControlProps) {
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
  const { state, mapView } = useEditorUi();
  const inline = variant === 'inline';
  const issues = useParamIssues(node.uid, path);
  const error = issues.some((issue) => issue.severity === 'error');
  const label = param.label ?? param.key;

  const slot = buildSlotModel({
    node,
    param,
    path,
    value,
    accepted,
    context: profile.context,
    doc: state.doc,
    mapView,
    disabled,
  });

  const currentText = valueText(slot, value, state.doc);
  const tooltip = [
    `${label} · ${slot.typeLabel}`,
    `可接受：${accepted.length > 0 ? accepted.join(' / ') : '—'}`,
    `当前：${currentText}`,
    ...issues.map((issue) => issue.message),
  ].join('\n');

  let body: ReactNode;
  if (param.patch) {
    const unchanged = !value || (value.kind === 'modifier' && value.modifier === 'unchanged');
    body = (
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
                  : {
                      kind: 'literal',
                      type: slot.typeId,
                      value: slotDefaultValue(slot.typeId, slot.context, mapView),
                    },
              )
            }
          />
          不修改
        </label>
        {!unchanged && <SlotBody slot={slot} value={value} onChange={onChange} />}
      </>
    );
  } else if (param.modifiers) {
    const mode = value?.kind === 'modifier' ? value.modifier : 'value';
    body = (
      <>
        <select
          className="tge-input tge-select"
          value={mode}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (next === 'value') {
              onChange({
                kind: 'literal',
                type: slot.typeId,
                value: slotDefaultValue(slot.typeId, slot.context, mapView),
              });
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
        {mode === 'value' && <SlotBody slot={slot} value={value} onChange={onChange} />}
      </>
    );
  } else {
    body = <SlotBody slot={slot} value={value} onChange={onChange} />;
  }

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

function valueText(slot: SlotModel, value: EditorParam | undefined, doc: SlotModel['doc']): string {
  if (!value) return formatSlotValue(slot, undefined);
  if (value.kind === 'literal') return formatSlotValue(slot, value.value);
  if (value.kind === 'hole') return `参数洞 ${value.name}`;
  if (value.kind === 'slotRef') return `槽位 ${value.name}`;
  if (value.kind === 'value') return `值组件 ${nodeSummary(doc, resolveValueNode(doc, value.node))}`;
  if (value.kind === 'modifier') return value.modifier === 'flipped' ? '取反' : '不修改';
  return '—';
}

/** 值的种类分派：参数洞/槽引用/值组件/字面量。 */
function SlotBody({
  slot,
  value,
  onChange,
}: {
  slot: SlotModel;
  value: EditorParam | undefined;
  onChange(next: EditorParam): void;
}) {
  const { state, dispatch, slotLabels } = useEditorUi();

  if (value?.kind === 'hole') {
    return (
      <span className="tge-slot">
        <HoleInput
          name={value.name}
          accepted={slot.accepted}
          disabled={slot.disabled}
          onChange={(name) => onChange({ kind: 'hole', name })}
        />
        <SlotMenuButton slot={slot} value={value} onChange={onChange} allowComponents={false} />
      </span>
    );
  }
  if (value?.kind === 'slotRef') {
    return (
      <span className="tge-slot">
        <span className="tge-sentinel tge-sentinel-slot">槽位 {slotLabels?.[value.name] ?? value.name}</span>
        <SlotMenuButton slot={slot} value={value} onChange={onChange} allowComponents={false} />
      </span>
    );
  }
  if (value?.kind === 'value') {
    const master = resolveValueNode(state.doc, value.node);
    const text = nodeSummary(state.doc, master);
    const width = useFitWidth(text, { minCh: 3, maxCh: 18, extra: 10 });
    return (
      <span className="tge-slot">
        <span className="tge-value-chip">
          <button
            type="button"
            className="tge-value-chip-main"
            style={{ maxWidth: width }}
            title={`${text} · ${slot.typeLabel}`}
            disabled={slot.disabled}
            onClick={() => {
              const trail = state.doc.values.some((entry) => entry.uid === slot.node.uid)
                ? [...state.doc.selection.valueTrail.filter((uid) => uid !== master.uid), master.uid]
                : [master.uid];
              dispatch({ type: 'selectValue', uid: master.uid, trail });
            }}
          >
            {text}
          </button>
          <button
            type="button"
            className="tge-value-chip-x"
            title="解除绑定"
            disabled={slot.disabled}
            onClick={() =>
              onChange({
                kind: 'literal',
                type: slot.typeId,
                value: slotDefaultValue(slot.typeId, slot.context, slot.mapView),
              })
            }
          >
            ×
          </button>
        </span>
        <SlotMenuButton slot={slot} value={value} onChange={onChange} />
      </span>
    );
  }

  return <LiteralSlot slot={slot} value={value} onChange={onChange} />;
}

/** 字面量主框：按控件类别渲染，右侧固定 "…" 入口。 */
function LiteralSlot({
  slot,
  value,
  onChange,
  allowComponents = true,
}: {
  slot: SlotModel;
  value: EditorParam | undefined;
  onChange(next: EditorParam): void;
  allowComponents?: boolean;
}) {
  const literal = value?.kind === 'literal' ? value.value : undefined;
  const commit = (next: LiteralValue): void =>
    onChange({ kind: 'literal', type: slot.typeId, value: next });

  const editor = slot.widget === 'statePathPicker'
    ? <StatePathControl slot={slot} value={literal} disabled={slot.disabled} onChange={commit} />
    : <PrimaryBox slot={slot} value={literal} onChange={commit} />;

  return (
    <span className="tge-slot">
      {slot.accepted.length > 1 && (
        <TypeSelect slot={slot} onChange={(next) => onChange({ kind: 'literal', type: next, value: slotDefaultValue(next, slot.context, slot.mapView) })} />
      )}
      {editor}
      <SlotMenuButton slot={slot} value={value} onChange={onChange} allowComponents={allowComponents} />
    </span>
  );
}

/** 多类型参数的类型选择。 */
function TypeSelect({ slot, onChange }: { slot: SlotModel; onChange(next: TypeId): void }) {
  const label = slot.typeLabel;
  const width = useFitWidth(label, { minCh: 4, maxCh: 14, extra: 22 });
  return (
    <select
      className="tge-input tge-select"
      style={{ width }}
      value={slot.typeId ?? ''}
      title="值类型"
      disabled={slot.disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {slot.accepted.map((type) => (
        <option key={type} value={type}>
          {getTypeDef(type)?.label ?? type}
        </option>
      ))}
    </select>
  );
}

/** 主输入框：枚举/域选项 → 下拉；其余 → 文本/数字/开关/列表。 */
function PrimaryBox({
  slot,
  value,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  onChange(next: LiteralValue): void;
}) {
  const options = slotOptions(slot);
  const runtime = slot.typeId ? getTypeDef(slot.typeId)?.runtimeType : undefined;

  if (slot.control === 'none') {
    return (
      <span className="tge-sentinel">
        {slot.typeId?.startsWith('Any<') ? '任意' : '—'}
      </span>
    );
  }
  if (slot.control === 'toggle') return <ToggleBox slot={slot} value={value} onChange={onChange} />;
  if (slot.control === 'list') return <ListBox slot={slot} value={value} onChange={onChange} />;
  if (options && options.length > 0 && options.length <= SELECT_LIMIT) {
    return <SelectBox slot={slot} value={value} options={options} onChange={onChange} />;
  }
  if (slot.control === 'number' || runtime === 'number') {
    return <DraftInput slot={slot} value={value} numeric onChange={onChange} />;
  }
  return <DraftInput slot={slot} value={value} onChange={onChange} />;
}

function SelectBox({
  slot,
  value,
  options,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  options: SlotOption[];
  onChange(next: LiteralValue): void;
}) {
  const current = options.find((option) => String(option.value) === String(value));
  const label = current?.label ?? formatSlotValue(slot, value);
  const width = useFitWidth(label, { minCh: 4, maxCh: 20, extra: 22 });
  const groups = new Map<string, SlotOption[]>();
  for (const option of options) {
    const key = option.group ?? '';
    const list = groups.get(key) ?? [];
    list.push(option);
    groups.set(key, list);
  }
  const renderOption = (option: SlotOption): ReactNode => (
    <option key={String(option.value)} value={String(option.value)} disabled={option.disabled}>
      {option.label}
    </option>
  );
  return (
    <select
      className="tge-input tge-select"
      style={{ width }}
      value={String(value ?? '')}
      title={`${slot.typeLabel} · ${label}`}
      disabled={slot.disabled}
      onChange={(event) => {
        const hit = options.find((option) => String(option.value) === event.target.value);
        if (hit) onChange(hit.value);
      }}
    >
      {!current && <option value={String(value ?? '')}>{label}</option>}
      {groups.size === 1 && groups.has('')
        ? options.map(renderOption)
        : [...groups.entries()].map(([group, list]) => (
            <optgroup key={group} label={PATH_GROUP_LABEL[group] ?? group}>
              {list.map(renderOption)}
            </optgroup>
          ))}
    </select>
  );
}

function ToggleBox({
  slot,
  value,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  onChange(next: LiteralValue): void;
}) {
  return (
    <label className="tge-check" title={slot.typeLabel}>
      <input
        type="checkbox"
        checked={value === true}
        disabled={slot.disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {value === true ? '是' : '否'}
    </label>
  );
}

/** 文本/数字输入：宽度随内容变化，过长按上限截断。 */
function DraftInput({
  slot,
  value,
  numeric = false,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  numeric?: boolean;
  onChange(next: LiteralValue): void;
}) {
  const text = numeric
    ? typeof value === 'number'
      ? String(value)
      : ''
    : formatSlotValue(slot, value);
  const [draft, setDraft] = useState(text);
  const [invalid, setInvalid] = useState(false);
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) {
      setDraft(text);
      setInvalid(false);
    }
  }, [text]);

  const width = useFitWidth(draft || text || '—', {
    minCh: 3,
    maxCh: numeric ? 10 : 28,
    extra: 12,
  });

  return (
    <input
      className={`tge-input${invalid ? ' tge-input-invalid' : ''}`}
      style={{ width }}
      type={numeric ? 'number' : 'text'}
      value={draft}
      placeholder="—"
      title={`${slot.typeLabel}${draft && draft !== text ? `\n输入：${draft}` : ''}`}
      disabled={slot.disabled}
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        const parsed = parseSlotText(slot, raw);
        setInvalid(parsed === undefined);
        if (parsed !== undefined) onChange(parsed);
      }}
      onBlur={() => {
        editing.current = false;
        setDraft(text);
        setInvalid(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
        if (event.key === 'Escape') {
          setDraft(text);
          setInvalid(false);
          (event.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** 列表：每个元素复用同一套主框与 "…"（不提供值组件绑定）。 */
function ListBox({
  slot,
  value,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  onChange(next: LiteralValue): void;
}) {
  const element = (slot.typeId ? parseGenericTypeId(slot.typeId)?.element : undefined) ?? 'int';
  const items = Array.isArray(value) ? value : [];
  const empty = slotDefaultValue(element, slot.context, slot.mapView);

  const itemSlot = (item: LiteralValue): SlotModel =>
    buildSlotModel({
      node: slot.node,
      param: { ...slot.param, type: { kind: 'static', accepted: [element] }, widget: undefined },
      path: slot.path,
      value: { kind: 'literal', type: element, value: item },
      accepted: [element],
      context: slot.context,
      doc: slot.doc,
      mapView: slot.mapView,
      disabled: slot.disabled,
    });

  return (
    <span className="tge-list" title={`${slot.typeLabel} · ${items.length} 项`}>
      {items.map((item, index) => (
        <span className="tge-list-row" key={`${index}-${JSON.stringify(item)}`}>
          <LiteralSlot
            slot={itemSlot(item)}
            value={{ kind: 'literal', type: element, value: item }}
            allowComponents={false}
            onChange={(next) => {
              if (next.kind !== 'literal') return;
              onChange(items.map((entry, i) => (i === index ? next.value : entry)));
            }}
          />
          <button
            type="button"
            className="tge-mini"
            title="删除元素"
            disabled={slot.disabled}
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
        disabled={slot.disabled}
        onClick={() => onChange([...items, empty])}
      >
        ＋
      </button>
    </span>
  );
}

/** 状态路径：分组下拉 + 动态参数（参数自身也走参数槽）。 */
function StatePathControl({
  slot,
  value,
  disabled,
  onChange,
}: {
  slot: SlotModel;
  value: LiteralValue | undefined;
  disabled: boolean;
  onChange(next: LiteralValue): void;
}) {
  const { dispatch } = useEditorUi();
  const options = slotOptions(slot) ?? [];
  const path = typeof value === 'string' ? value : '';
  const option = options.find((entry) => entry.value === path);
  const params = Array.isArray(option?.meta?.params) ? (option.meta.params as string[]) : [];
  const listFromAllowed =
    isComponentNode(slot.node) && slot.node.op === 'state_assert' && params.length > 0;

  return (
    <>
      <SelectBox slot={slot} value={value} options={options} onChange={onChange} />
      {params.map((key) => (
        <PathArgSlot
          key={key}
          node={slot.node}
          argKey={key}
          argType={ARG_TYPE[key] ?? 'int'}
          disabled={disabled}
          context={slot.context}
          listAllowed={
            !isMacroNode(slot.node) &&
            (slot.node.op === 'state_assert' || (isComponentNode(slot.node) && slot.node.listFromArg === key))
          }
          onChange={(next) =>
            dispatch({ type: 'setParam', uid: slot.node.uid, path: `args.${key}`, value: next })
          }
        />
      ))}
      {listFromAllowed && (
        <select
          className="tge-input tge-select"
          title="列表投影参数"
          value={isComponentNode(slot.node) ? slot.node.listFromArg ?? '' : ''}
          disabled={disabled}
          onChange={(event) =>
            dispatch({ type: 'setListFromArg', uid: slot.node.uid, arg: event.target.value || null })
          }
        >
          <option value="">不投影列表</option>
          {params.map((key) => (
            <option key={key} value={key}>
              {key} 列表
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function PathArgSlot({
  node,
  argKey,
  argType,
  listAllowed,
  disabled,
  context,
  onChange,
}: {
  node: EditorNode;
  argKey: string;
  argType: TypeId;
  listAllowed: boolean;
  disabled: boolean;
  context: SlotModel['context'];
  onChange(next: EditorParam): void;
}) {
  const { state, mapView } = useEditorUi();
  const args = node.params.args;
  const field = args?.kind === 'args' ? args.fields[argKey] : undefined;
  const path = `args.${argKey}`;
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

  const slotFor = (typeId: TypeId, value: EditorParam | undefined): SlotModel =>
    buildSlotModel({
      node,
      param: { key: argKey, type: { kind: 'static', accepted: [typeId] } },
      path,
      value,
      accepted: [typeId],
      context,
      doc: state.doc,
      mapView,
      disabled,
    });

  return (
    <span className="tge-path-arg">
      <span className="tge-arg-key">{argKey}</span>
      <select
        className="tge-input tge-select"
        value={mode}
        title="参数模式"
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (next === 'any') onChange({ kind: 'literal', type: `Any<${argType}>`, value: null });
          else if (next === 'list') onChange({ kind: 'literal', type: `List<${argType}>`, value: [] });
          else if (next === 'hole') onChange({ kind: 'hole', name: argKey });
          else onChange({ kind: 'literal', type: argType, value: slotDefaultValue(argType, context, mapView) });
        }}
      >
        <option value="literal">具体</option>
        <option value="any">任意</option>
        {listAllowed && <option value="list">列表</option>}
        <option value="value">值组件</option>
        <option value="hole">参数</option>
      </select>
      {mode === 'literal' && (
        <LiteralSlot slot={slotFor(argType, field)} value={field} onChange={onChange} allowComponents={false} />
      )}
      {mode === 'list' && (
        <PrimaryBox
          slot={slotFor(`List<${argType}>`, field)}
          value={field?.kind === 'literal' ? field.value : undefined}
          onChange={(next) => onChange({ kind: 'literal', type: `List<${argType}>`, value: next })}
        />
      )}
      {mode === 'hole' && field?.kind === 'hole' && (
        <HoleInput
          name={field.name}
          accepted={[argType]}
          disabled={disabled}
          onChange={(name) => onChange({ kind: 'hole', name })}
        />
      )}
      {mode === 'slot' && field?.kind === 'slotRef' && (
        <span className="tge-sentinel">槽位 {field.name}</span>
      )}
      {mode === 'any' && <span className="tge-sentinel">任意值</span>}
      {mode === 'value' && field?.kind === 'value' && (
        <ValueChipOnly slot={slotFor(argType, field)} value={field} onChange={onChange} />
      )}
      {mode === 'value' && field?.kind !== 'value' && (
        <SlotMenuButton slot={slotFor(argType, field)} value={field} onChange={onChange} />
      )}
    </span>
  );
}

/** 路径参数的值组件展示（不带解除按钮时也保留 "…"）。 */
function ValueChipOnly({
  slot,
  value,
  onChange,
}: {
  slot: SlotModel;
  value: EditorParam | undefined;
  onChange(next: EditorParam): void;
}) {
  const { state, dispatch } = useEditorUi();
  const node = value?.kind === 'value' ? resolveValueNode(state.doc, value.node) : null;
  const text = node ? nodeSummary(state.doc, node) : '值组件';
  return (
    <>
      <span className="tge-value-chip">
        <button
          type="button"
          className="tge-value-chip-main"
          onClick={() => node && dispatch({ type: 'selectValue', uid: node.uid })}
        >
          {text}
        </button>
        <button
          type="button"
          className="tge-value-chip-x"
          title="解除绑定"
          onClick={() =>
            onChange({
              kind: 'literal',
              type: slot.typeId,
              value: slotDefaultValue(slot.typeId, slot.context, slot.mapView),
            })
          }
        >
          ×
        </button>
      </span>
      <SlotMenuButton slot={slot} value={value} onChange={onChange} />
    </>
  );
}

/** "…"入口：不随值组件绑定消失。 */
function SlotMenuButton({
  slot,
  value,
  onChange,
  allowComponents = true,
}: {
  slot: SlotModel;
  value: EditorParam | undefined;
  onChange(next: EditorParam): void;
  allowComponents?: boolean;
}) {
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLButtonElement | null>(null);

  const open = (): void => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 280;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = rect.bottom + 300 > window.innerHeight ? Math.max(8, rect.top - 310) : rect.bottom + 4;
    setMenu({ left, top });
  };

  return (
    <>
      <button
        ref={ref}
        type="button"
        className="tge-slot-more"
        title="更多输入方式"
        aria-label="更多输入方式"
        disabled={slot.disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          open();
        }}
      >
        …
      </button>
      {menu && (
        <SlotMenu
          slot={slot}
          value={value}
          left={menu.left}
          top={menu.top}
          allowComponents={allowComponents}
          onChange={onChange}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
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
  const { holeOptions, renameHole } = useEditorUi();
  const [draft, setDraft] = useState(name);
  const listId = useRef(`tge-hole-list-${Math.random().toString(36).slice(2)}`).current;
  const options = holeOptions ?? [];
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
        style={{ width: useFitWidth(draft || name, { minCh: 4, maxCh: 14, extra: 10 }) }}
        value={draft}
        list={options.length > 0 ? listId : undefined}
        disabled={disabled}
        title={`参数洞 · ${accepted.join(' / ') || '—'}`}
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

export default ParamSlot;
