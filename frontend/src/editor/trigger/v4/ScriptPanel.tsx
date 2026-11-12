// P5 v4 脚本面板：当/则卡片、通用参数控件、槽位与值槽。
import { useMemo, useRef, useState } from 'react';
import type {
  ComponentDef,
  LiteralValue,
  MacroDef,
  MapView,
  ParamDef,
  SlotDef,
  TypeId,
  ValueLibraryEntry,
} from '@dl/shared';
import {
  componentsOf,
  deriveMacroHoles,
  domainOptions,
  getTypeDef,
  paramSelectedType,
  parseGenericTypeId,
  typeDefault,
} from '@dl/shared';
import { canFill } from '../registry/cascade';
import { formatDisplay, formatLiteral } from '../registry/display';
import { useEditorStore } from '../../store/editorStore';
import {
  defOfDraft,
  isDraftMacro,
  toComponent,
  type DraftComponent,
  type DraftParam,
} from '../model/draft';
import { useTriggerWorkspace } from './store';
import { valueSummary } from '../registry/value-summary';
import { insertTokenAt } from '../registry/text-token';

const PATH_KIND_TYPE: Record<string, TypeId> = {
  int: 'int',
  bool: 'bool',
  text: 'string',
  phase: 'phase',
  terrain: 'terrain',
  difficulty: 'difficulty',
  seat: 'seat',
  owner: 'owner',
  intent: 'intentType',
  textVisible: 'bool',
};

const ARG_TYPE: Record<string, TypeId> = {
  seat: 'seat',
  tile: 'tile',
  trigger: 'triggerId',
  text: 'textId',
  var: 'varId',
};

function draftLabel(node: DraftComponent): string {
  if (isDraftMacro(node)) return `宏 ${node.macroId}@${node.version}`;
  return defOfDraft(node)?.display.label ?? node.op;
}

function literalType(param: ParamDef, value: DraftParam | undefined): TypeId | undefined {
  if (value?.kind === 'literal' && value.type) return value.type;
  return paramSelectedType(param);
}

function dynamicType(
  node: DraftComponent,
  param: ParamDef,
  mapView: MapView | null,
): TypeId | undefined {
  if (param.type.kind !== 'dynamic') return undefined;
  const expr = param.type.type;
  if (expr.kind === 'pathType' && !isDraftMacro(node)) {
    const path = node.params[expr.key];
    if (path?.kind === 'literal' && mapView) {
      const option = mapView.paths().find((entry) => entry.value === path.value);
      const kind = option?.meta?.kind;
      return typeof kind === 'string' ? PATH_KIND_TYPE[kind] : undefined;
    }
  }
  if (expr.kind === 'const') return expr.type;
  if (expr.kind === 'listOf') return 'List<int>';
  return undefined;
}

function acceptedTypes(
  node: DraftComponent,
  param: ParamDef,
  mapView: MapView | null,
): TypeId[] {
  if (param.type.kind === 'static') return param.type.accepted;
  const resolved = dynamicType(node, param, mapView);
  return resolved ? [resolved] : [];
}

function patchValue(node: DraftComponent, key: string): DraftParam | undefined {
  if (isDraftMacro(node)) return undefined;
  const patch = node.params.patch;
  if (patch?.kind !== 'patch') return undefined;
  return patch.fields[key];
}

function paramText(
  node: DraftComponent,
  param: ParamDef,
  mapView: MapView | null,
  depth = 0,
): string {
  const value = param.patch ? patchValue(node, param.key) : (node.params[param.key] as DraftParam | undefined);
  if (!value) return '—';
  if (value.kind === 'modifier') return value.modifier === 'unchanged' ? '不修改' : '取反';
  if (value.kind === 'value') return nodeSummary(value.node, mapView, depth + 1);
  if (value.kind === 'literal') {
    if (Array.isArray(value.value)) {
      const element = value.type ? value.type.replace(/^List<|>$/g, '') : undefined;
      return value.value.map((item) => formatLiteral(element, item)).join('、');
    }
    return formatLiteral(value.type ?? literalType(param, value), value.value);
  }
  return Object.entries(value.fields)
    .map(([key, inner]) =>
      inner.kind === 'literal' ? `${key}=${formatLiteral(undefined, inner.value)}` : `${key}=…`,
    )
    .join('，');
}

function nodeSummary(node: DraftComponent, mapView: MapView | null, depth = 0): string {
  if (isDraftMacro(node)) return draftLabel(node);
  const def = defOfDraft(node);
  if (!def || depth > 6) return node.op;
  const details = def.params
    .filter((param) => !param.dynamicGroup)
    .map((param) => `${param.label ?? param.key} ${paramText(node, param, mapView, depth)}`)
    .join('，');
  return details ? `${def.display.label}（${details}）` : def.display.label;
}

function DisplayPreview({ node, def, mapView }: { node: DraftComponent; def: ComponentDef; mapView: MapView | null }) {
  const resolver = {
    param: (key: string) => {
      const param = def.params.find((entry) => entry.key === key);
      return param ? paramText(node, param, mapView) : key;
    },
    list: (key: string) => {
      const param = def.params.find((entry) => entry.key === key);
      return param ? paramText(node, param, mapView) : '';
    },
    patch: (_keys?: string[], fallback?: string) => {
      if (isDraftMacro(node)) return '';
      const patch = node.params.patch;
      const fields =
        patch?.kind === 'patch'
          ? Object.entries(patch.fields).filter(
              ([, value]) => !(value.kind === 'modifier' && value.modifier === 'unchanged'),
            )
          : [];
      if (fields.length === 0) return `${fallback ?? ''} 不修改`.trim();
      return fields
        .map(([key, value]) => `${key}=${value.kind === 'literal' ? formatLiteral(undefined, value.value) : '…'}`)
        .join('、');
    },
    slot: (name: string) => {
      if (isDraftMacro(node)) return '';
      const slot = node.slots?.[name];
      if (!slot) return '';
      return (Array.isArray(slot) ? slot : [slot]).map((child) => draftLabel(child)).join('、');
    },
  };
  return <span className="tws-card-preview">{formatDisplay(def.display, resolver)}</span>;
}

export function TriggerScriptPanelV4() {
  const editing = useTriggerWorkspace((s) => s.editing);
  const trigger = useTriggerWorkspace((s) => s.trigger);
  const hint = useTriggerWorkspace((s) => s.hint);
  const hintError = useTriggerWorkspace((s) => s.hintError);
  const { submit, cancelEdit, setOnceMode, setDelay, setPriority, addEffect, addFreeValue, importLibrary } =
    useTriggerWorkspace.getState();
  const [effectOp, setEffectOp] = useState('show_text');
  const [valueOp, setValueOp] = useState('current_player');
  const library = useEditorLibrary();
  const macros = useMapMacros();
  const effectMacros = macros.filter((macro) => macro.family === 'effect');

  if (!editing || !trigger) {
    return <div className="tws-empty">选择一个触发器开始编辑，或在右侧新建。</div>;
  }

  return (
    <div className="tws-script">
      <div className="tws-script-head">
        <strong>{editing.id}</strong>
        <label>
          优先级
          <input
            className="tws-input"
            type="number"
            value={editing.priority}
            onChange={(event) => setPriority(editing.id, Number(event.target.value))}
          />
        </label>
        <select
          className="tws-input"
          value={editing.onceMode}
          onChange={(event) => setOnceMode(event.target.value as 'once' | 'repeat')}
        >
          <option value="once">一次性</option>
          <option value="repeat">可重复</option>
        </select>
        <DelayedControl delay={editing.delay} onChange={setDelay} />
        <button onClick={() => submit()}>提交</button>
        <button onClick={cancelEdit}>取消</button>
      </div>

      <section className="tws-section">
        <h4>当</h4>
        <Card node={trigger.when} root />
      </section>

      <section className="tws-section">
        <h4>则</h4>
        {trigger.effects.map((effect, index) => (
          <div key={effect.uid} className="tws-effect-row">
            <Card node={effect} />
            <div className="tws-row-actions">
              <button disabled={index === 0} onClick={() => useTriggerWorkspace.getState().moveEffect(index, -1)}>
                ↑
              </button>
              <button
                disabled={index === trigger.effects.length - 1}
                onClick={() => useTriggerWorkspace.getState().moveEffect(index, 1)}
              >
                ↓
              </button>
            </div>
          </div>
        ))}
        <div className="tws-add-row">
          <select className="tws-input" value={effectOp} onChange={(event) => setEffectOp(event.target.value)}>
            <optgroup label="内置效果">
              {componentsOf('effect')
                .filter((def) => def.allowedIn.includes('map'))
                .map((def) => (
                  <option key={def.op} value={def.op}>
                    {def.display.label}
                  </option>
                ))}
            </optgroup>
            {effectMacros.length > 0 && (
              <optgroup label="宏">
                {effectMacros.map((macro) => (
                  <option key={`macro:${macro.id}@${macro.version}`} value={`macro:${macro.id}@${macro.version}`}>
                    {macro.display.label}（{macro.id}@{macro.version}）
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button
            onClick={() => {
              if (effectOp.startsWith('macro:')) {
                const key = effectOp.slice('macro:'.length);
                const macro = effectMacros.find((entry) => `${entry.id}@${entry.version}` === key);
                if (macro) useTriggerWorkspace.getState().addMacroEffect(macro);
                return;
              }
              addEffect(effectOp);
            }}
          >
            ＋ 添加效果
          </button>
        </div>
      </section>

      <section className="tws-section">
        <h4>值库（trigger 作用域）</h4>
        {trigger.components.map((value) => (
          <Card key={value.uid} node={value} />
        ))}
        <div className="tws-add-row">
          <select className="tws-input" value={valueOp} onChange={(event) => setValueOp(event.target.value)}>
            {componentsOf('value').map((def) => (
              <option key={def.op} value={def.op}>
                {def.display.label}
              </option>
            ))}
          </select>
          <button onClick={() => addFreeValue(valueOp)}>＋ 新建值</button>
        </div>
        {library.length > 0 && (
          <div className="tws-add-row">
            <span>从地图值库导入：</span>
            {library.map((entry) => (
              <button key={entry.cid} onClick={() => importLibrary(entry)}>
                {entry.cid}
              </button>
            ))}
          </div>
        )}
      </section>

      {hint && <div className={`tws-hint${hintError ? ' tws-error' : ''}`}>{hint}</div>}
    </div>
  );
}

function useEditorLibrary(): ValueLibraryEntry[] {
  const map = useEditorStore((s) => s.map);
  return useMemo(() => map?.value_library ?? [], [map]);
}

function useMapMacros(): MacroDef[] {
  const map = useEditorStore((s) => s.map);
  return useMemo(() => map?.macros ?? [], [map]);
}

function DelayedControl({
  delay,
  onChange,
}: {
  delay: { amount: number; unit: 'intent' | 'turn' | 'round' } | null;
  onChange: (delay: { amount: number; unit: 'intent' | 'turn' | 'round' } | null) => void;
}) {
  return (
    <span className="tws-delay">
      延迟
      <input
        className="tws-input"
        type="number"
        min={0}
        value={delay?.amount ?? 0}
        onChange={(event) =>
          onChange({ amount: Number(event.target.value), unit: delay?.unit ?? 'intent' })
        }
      />
      <select
        className="tws-input"
        value={delay?.unit ?? 'intent'}
        onChange={(event) =>
          onChange({ amount: delay?.amount ?? 0, unit: event.target.value as 'intent' | 'turn' | 'round' })
        }
      >
        <option value="intent">意图</option>
        <option value="turn">回合</option>
        <option value="round">轮次</option>
      </select>
    </span>
  );
}

function Card({ node, root = false }: { node: DraftComponent; root?: boolean }) {
  const mapView = useTriggerWorkspace((s) => s.mapView);
  const macros = useMapMacros();
  const def = defOfDraft(node);
  const { removeNode, copyNode } = useTriggerWorkspace.getState();

  if (isDraftMacro(node)) {
    const macro = macros.find((entry) => entry.id === node.macroId && entry.version === node.version);
    const holes = macro ? deriveMacroHoles(macro).holes : [];
    return (
      <div className="tws-comp" data-uid={node.uid}>
        <div className="tws-card-head">
          <span className="tws-card-title">
            宏 {node.macroId}@{node.version}
          </span>
          {macro && <span className="tws-cid">{macro.display.label}</span>}
          <button title="复制" onClick={() => copyNode(node.uid)}>
            ⧉
          </button>
          {!root && (
            <button title="删除" onClick={() => removeNode(node.uid)}>
              ×
            </button>
          )}
        </div>
        {!macro && <div className="tws-hint tws-error">地图未内嵌该宏，运行时将报缺失宏</div>}
        {macro && holes.length > 0 && (
          <div className="tws-param-list">
            {holes.map((hole) => {
              const type = macro.holeDefaults?.[hole.name] ?? hole.types[0];
              const param: ParamDef = {
                key: hole.name,
                label: hole.name,
                type: {
                  kind: 'static',
                  accepted: hole.types,
                  ...(hole.types.length > 1 && type ? { defaultType: type } : {}),
                },
              };
              return <ParamRow key={hole.name} node={node} param={param} mapView={mapView} />;
            })}
          </div>
        )}
        {(macro?.slots ?? []).map((slot) => (
          <SlotEditor key={slot.name} node={node} slot={slot} macros={macros} />
        ))}
      </div>
    );
  }

  if (!def) {
    return <div className="tws-comp">不支持的组件</div>;
  }

  return (
    <div className="tws-comp" data-uid={node.uid}>
      <div className="tws-card-head">
        <span className="tws-card-title">{def.display.label}</span>
        {node.cid && <span className="tws-cid">{node.cid}</span>}
        <DisplayPreview node={node} def={def} mapView={mapView} />
        <button title="复制" onClick={() => copyNode(node.uid)}>
          ⧉
        </button>
        {!root && (
          <button title="删除" onClick={() => removeNode(node.uid)}>
            ×
          </button>
        )}
      </div>

      <div className="tws-param-list">
        {def.params
          .filter((param) => !param.dynamicGroup)
          .map((param) => (
            <ParamRow key={param.key} node={node} param={param} mapView={mapView} />
          ))}
      </div>

      {(def.slots ?? []).map((slot) => (
        <SlotEditor key={slot.name} node={node} slot={slot} macros={macros} />
      ))}
    </div>
  );
}

function ValueChip({
  node,
  onOpen,
  onRemove,
}: {
  node: DraftComponent;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <span className="tws-value-chip">
      <button type="button" className="tws-value-chip-main" title="配置值组件" onClick={onOpen}>
        {valueSummary(toComponent(node))}
      </button>
      <button type="button" className="tws-value-chip-x" title="移除值组件" onClick={onRemove}>
        ×
      </button>
    </span>
  );
}

function ValueDialog({
  node,
  accepted,
  onClose,
  onReplace,
}: {
  node: DraftComponent;
  accepted: TypeId[];
  onClose: () => void;
  onReplace: (op: string) => void;
}) {
  const options = componentsOf('value').filter((def) => canFill(def, accepted, { types: {} }));
  return (
    <div className="tws-modal-backdrop" onClick={onClose}>
      <div className="tws-modal tws-value-dialog" onClick={(event) => event.stopPropagation()}>
        <div className="tws-modal-head">
          <strong>{valueSummary(toComponent(node))}</strong>
          <button type="button" title="关闭" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="tws-modal-body">
          <Card node={node} />
        </div>
        <div className="tws-modal-foot tws-value-source">
          <span>游离值：</span>
          {options.map((def) => (
            <button key={def.op} type="button" onClick={() => onReplace(def.op)}>
              {def.display.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function SimpleLiteralInput({
  typeId,
  value,
  onChange,
}: {
  typeId: TypeId;
  value: LiteralValue | undefined;
  onChange: (value: LiteralValue) => void;
}) {
  const type = getTypeDef(typeId);
  if (type?.shape === 'wildcard') return <span className="tws-sentinel">任意</span>;
  if (!type) {
    return <input className="tws-input" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  }
  if (type.shape === 'enum' || type.widget === 'select' || type.widget === 'positionPicker') {
    return (
      <EnumControl
        typeId={typeId}
        options={type.values ?? []}
        value={value}
        onChange={onChange}
      />
    );
  }
  if (type.runtimeType === 'boolean') {
    return <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  }
  if (type.runtimeType === 'number') {
    return (
      <input
        className="tws-input"
        type="number"
        value={typeof value === 'number' ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    );
  }
  return (
    <input
      className="tws-input"
      value={String(value ?? '')}
      onChange={(e) => onChange(parseLiteral(typeId, e.target.value))}
    />
  );
}

function TextWithVars({
  value,
  onChange,
  paths,
  multiline,
}: {
  value: string;
  onChange: (value: string) => void;
  paths: Array<{ value: LiteralValue; label: string }>;
  multiline?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const insert = (path: LiteralValue) => {
    const token = `{${String(path)}}`;
    const element: HTMLInputElement | HTMLTextAreaElement | null = multiline ? areaRef.current : inputRef.current;
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? start;
    const inserted = insertTokenAt(value, start, end, token);
    onChange(inserted.text);
    requestAnimationFrame(() => {
      const target: HTMLInputElement | HTMLTextAreaElement | null = multiline ? areaRef.current : inputRef.current;
      target?.focus();
      target?.setSelectionRange(inserted.cursor, inserted.cursor);
    });
  };
  return (
    <span className="tws-text-vars">
      {multiline ? (
        <textarea
          ref={areaRef}
          className="tws-input tws-textarea"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          ref={inputRef}
          className="tws-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      <select
        className="tws-input"
        value=""
        title="插入文本变量"
        onChange={(e) => {
          if (e.target.value) insert(e.target.value);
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

function ListLiteralEditor({
  element,
  items,
  onChange,
  paths,
  reorderable = false,
  suggested,
}: {
  element: TypeId;
  items: LiteralValue[];
  onChange: (items: LiteralValue[]) => void;
  paths?: Array<{ value: LiteralValue; label: string }>;
  reorderable?: boolean;
  suggested?: LiteralValue[];
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || to >= items.length) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };
  return (
    <span className="tws-list">
      {items.map((item, index) => (
        <span
          key={index}
          className="tws-list-row"
          draggable={reorderable}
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
          {reorderable && <span className="tws-drag-handle" title="拖拽排序">⠿</span>}
          {paths ? (
            <TextWithVars value={String(item ?? '')} paths={paths} onChange={(next) => onChange(items.map((entry, i) => (i === index ? next : entry)))} />
          ) : (
            <SimpleLiteralInput
              typeId={element}
              value={item}
              onChange={(next) => onChange(items.map((entry, i) => (i === index ? next : entry)))}
            />
          )}
          <button
            type="button"
            title="删除元素"
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </span>
      ))}
      <button type="button" title="添加元素" onClick={() => onChange([...items, defaultValue(element, null)])}>
        ＋
      </button>
      {items.length === 0 && suggested && suggested.length > 0 && (
        <button type="button" title="按地图座次填入" onClick={() => onChange([...suggested])}>
          填入全部
        </button>
      )}
    </span>
  );
}

function EnumControl({
  typeId,
  options,
  value,
  onChange,
}: {
  typeId: TypeId;
  options: Array<{ value: LiteralValue; label: string }>;
  value: LiteralValue | undefined;
  onChange: (value: LiteralValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((entry) => String(entry.value) === String(value));
  return (
    <span className="tws-enum">
      <button
        type="button"
        className="tws-enum-btn"
        disabled={options.length === 0}
        title={typeId}
        onClick={() => setOpen((next) => !next)}
      >
        {current?.label ?? String(value ?? '—')} <span className="tws-enum-caret">▾</span>
      </button>
      {open && (
        <span className="tws-enum-panel">
          {options.map((entry) => (
            <button
              key={String(entry.value)}
              type="button"
              className={
                String(entry.value) === String(value) ? 'tws-enum-option tws-enum-option-on' : 'tws-enum-option'
              }
              onClick={() => {
                onChange(entry.value);
                setOpen(false);
              }}
            >
              {entry.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function ParamRow({
  node,
  param,
  mapView,
}: {
  node: DraftComponent;
  param: ParamDef;
  mapView: MapView | null;
}) {
  const { updateParam, setPatchField, replaceWithValue, replacePatchWithValue, toLiteral, setListFromArg } =
    useTriggerWorkspace.getState();
  const [dialogOpen, setDialogOpen] = useState(false);
  const accepted = acceptedTypes(node, param, mapView);
  const current = param.patch ? patchValue(node, param.key) : node.params[param.key];
  const label = param.label ?? param.key;
  const set = (value: DraftParam) => {
    if (param.patch) setPatchField(node.uid, 'patch', param.key, value);
    else updateParam(node.uid, param.key, value);
  };

  if (param.patch) {
    const unchanged = !current || (current.kind === 'modifier' && current.modifier === 'unchanged');
    const typeId = literalType(param, current);
    return (
      <div className="tws-param-row">
        <span className="tws-param-label">{label}</span>
        <label className="tws-check">
          <input
            type="checkbox"
            checked={unchanged}
            onChange={(event) =>
              set(
                event.target.checked
                  ? { kind: 'modifier', modifier: 'unchanged' }
                  : { kind: 'literal', type: typeId, value: defaultValue(typeId, mapView) },
              )
            }
          />
          不修改
        </label>
        {!unchanged && current?.kind === 'literal' && (
          <LiteralControl
            typeId={typeId}
            value={current.value}
            mapView={mapView}
            node={node}
            paramKey={param.key}
            onChange={(value) => set({ kind: 'literal', type: typeId, value })}
          />
        )}
        {!unchanged && current?.kind === 'value' && (
          <ValueChip
            node={current.node}
            onOpen={() => setDialogOpen(true)}
            onRemove={() => set({ kind: 'modifier', modifier: 'unchanged' })}
          />
        )}
        {dialogOpen && current?.kind === 'value' && (
          <ValueDialog
            node={current.node}
            accepted={accepted}
            onClose={() => setDialogOpen(false)}
            onReplace={(op) => replacePatchWithValue(node.uid, param.key, op)}
          />
        )}
      </div>
    );
  }

  if (param.modifiers) {
    const mode = current?.kind === 'modifier' ? current.modifier : 'value';
    return (
      <div className="tws-param-row">
        <span className="tws-param-label">{label}</span>
        <select
          className="tws-input"
          value={mode}
          onChange={(event) => {
            const next = event.target.value;
            if (next === 'value') toLiteral(node.uid, param.key);
            else set({ kind: 'modifier', modifier: next as 'unchanged' | 'flipped' });
          }}
        >
          <option value="value">值</option>
          {param.modifiers.allowed.map((modifier) => (
            <option key={modifier} value={modifier}>
              {modifier === 'flipped' ? '取反' : '不修改'}
            </option>
          ))}
        </select>
        {mode === 'value' && current?.kind === 'literal' && (
          <LiteralControl
            typeId={literalType(param, current)}
            value={current.value}
            mapView={mapView}
            node={node}
            paramKey={param.key}
            onChange={(value) => set({ kind: 'literal', type: literalType(param, current), value })}
          />
        )}
      </div>
    );
  }

  if (current?.kind === 'value') {
    return (
      <div className="tws-param-row">
        <span className="tws-param-label">{label}</span>
        <ValueChip
          node={current.node}
          onOpen={() => setDialogOpen(true)}
          onRemove={() => toLiteral(node.uid, param.key)}
        />
        {dialogOpen && (
          <ValueDialog
            node={current.node}
            accepted={accepted}
            onClose={() => setDialogOpen(false)}
            onReplace={(op) => replaceWithValue(node.uid, param.key, op)}
          />
        )}
      </div>
    );
  }

  if (!isDraftMacro(node) && node.op === 'list_value' && param.key === 'items') {
    const declared =
      current?.kind === 'literal' && current.type ? parseGenericTypeId(current.type)?.element : undefined;
    const element = declared ?? paramSelectedType(param) ?? 'int';
    const items = current?.kind === 'literal' && Array.isArray(current.value) ? current.value : [];
    return (
      <div className="tws-param-row">
        <span className="tws-param-label">{label}</span>
        {accepted.length > 1 && (
          <select
            className="tws-input"
            value={element}
            title="列表元素类型"
            onChange={(event) =>
              set({ kind: 'literal', type: `List<${event.target.value}>`, value: [] })
            }
          >
            {accepted.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        )}
        <ListLiteralEditor
          element={element}
          items={items}
          onChange={(next) => set({ kind: 'literal', type: `List<${element}>`, value: next })}
        />
      </div>
    );
  }

  const typeId = literalType(param, current) ?? accepted[0];
  const multi = accepted.length > 1;
  return (
    <div className="tws-param-row">
      <span className="tws-param-label">{label}</span>
      {multi && (
        <select
          className="tws-input"
          value={typeId ?? ''}
          onChange={(event) =>
            set({
              kind: 'literal',
              type: event.target.value,
              value: defaultValue(event.target.value, mapView),
            })
          }
        >
          {accepted.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      )}
      {current?.kind !== 'modifier' && (
        <LiteralControl
          typeId={typeId}
          value={current?.kind === 'literal' ? current.value : undefined}
          mapView={mapView}
          node={node}
          paramKey={param.key}
          onChange={(value) => set({ kind: 'literal', type: typeId, value })}
        />
      )}
      {accepted.length > 0 && (
        <select
          className="tws-input"
          value=""
          title="改为值组件"
          onChange={(event) => {
            if (event.target.value) replaceWithValue(node.uid, param.key, event.target.value);
          }}
        >
          <option value="">值组件…</option>
          {componentsOf('value')
            .filter((def) => canFill(def, accepted, { types: {} }))
            .map((def) => (
              <option key={def.op} value={def.op}>
                {def.display.label}
              </option>
            ))}
        </select>
      )}
      {!isDraftMacro(node) && node.op === 'state_assert' && param.key === 'path' && (
        <ListFromArgSelect node={node} onChange={setListFromArg} />
      )}
    </div>
  );
}

function ListFromArgSelect({
  node,
  onChange,
}: {
  node: DraftComponent;
  onChange: (uid: number, arg: string | null) => void;
}) {
  const mapView = useTriggerWorkspace((s) => s.mapView);
  if (isDraftMacro(node) || !mapView) return null;
  const path = node.params.path;
  if (path?.kind !== 'literal') return null;
  const option = mapView.paths().find((entry) => entry.value === path.value);
  const params = Array.isArray(option?.meta?.params) ? (option?.meta?.params as string[]) : [];
  if (params.length === 0) return null;
  return (
    <select
      className="tws-input"
      title="列表投影参数"
      value={node.listFromArg ?? ''}
      onChange={(event) => onChange(node.uid, event.target.value || null)}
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

function defaultValue(typeId: string | undefined, mapView: MapView | null): LiteralValue {
  if (!typeId) return 0;
  const value = typeDefault(typeId, { map: mapView ?? undefined, context: 'map' });
  return value ?? 0;
}

function LiteralControl({
  typeId,
  value,
  mapView,
  node,
  paramKey,
  onChange,
}: {
  typeId: TypeId | undefined;
  value: LiteralValue | undefined;
  mapView: MapView | null;
  node: DraftComponent;
  paramKey: string;
  onChange: (value: LiteralValue) => void;
}) {
  const type = typeId ? getTypeDef(typeId) : undefined;
  const op = isDraftMacro(node) ? '' : node.op;
  if (type?.shape === 'wildcard') return <span className="tws-sentinel">任意</span>;
  if (!type) return <input className="tws-input" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;

  if (type.widget === 'statePathPicker') {
    return <PathControl node={node} paramKey={paramKey} mapView={mapView} value={value} onChange={onChange} />;
  }
  if (type.widget === 'valueCidPicker') {
    const options = mapView?.valueCids() ?? [];
    return (
      <select className="tws-input" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
        <option value="">选择 cid…</option>
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  if (type.widget === 'listEditor' || type.shape === 'list') {
    const element = type.element ?? 'int';
    const isOptions = op === 'show_choice_text' && paramKey === 'options';
    const isOrder = op === 'set_turn_order' && paramKey === 'order';
    const suggested = isOrder ? (mapView?.seats().map((entry) => entry.value) ?? []) : undefined;
    return (
      <ListLiteralEditor
        element={element}
        items={Array.isArray(value) ? value : []}
        onChange={(items) => onChange(items)}
        paths={isOptions ? mapView?.paths() : undefined}
        reorderable={isOrder}
        suggested={suggested}
      />
    );
  }
  if (type.shape === 'enum' || type.widget === 'select' || type.widget === 'positionPicker') {
    return (
      <EnumControl
        typeId={typeId ?? 'int'}
        options={type.values ?? []}
        value={value}
        onChange={onChange}
      />
    );
  }
  if (type.widget === 'toggle') {
    return (
      <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
    );
  }
  if (type.domainSource && mapView && type.id !== 'tile' && type.id !== 'relativeTile') {
    const options = domainOptions(typeId ?? '', { map: mapView, typeId: typeId ?? '' });
    if (options.length > 0) {
      return (
        <select className="tws-input" value={String(value ?? '')} onChange={(e) => onChange(parseLiteral(typeId ?? 'int', e.target.value))}>
          {options.map((option) => (
            <option key={String(option.value)} value={String(option.value)}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
  }
  if (
    type.runtimeType === 'string' &&
    paramKey === 'text' &&
    (op === 'show_text' || op === 'show_choice_text')
  ) {
    return (
      <TextWithVars
        multiline
        value={String(value ?? '')}
        paths={mapView?.paths() ?? []}
        onChange={onChange}
      />
    );
  }
  if (type.widget === 'number' || type.runtimeType === 'number' || type.runtimeType === 'object') {
    return (
      <input
        className="tws-input"
        type="number"
        value={typeof value === 'number' ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    );
  }
  return (
    <input
      className="tws-input"
      value={String(value ?? '')}
      onChange={(e) => onChange(parseLiteral(typeId ?? 'string', e.target.value))}
    />
  );
}

function parseLiteral(typeId: TypeId, raw: string): LiteralValue {
  if (raw === 'null') return null;
  const type = getTypeDef(typeId);
  if (type?.runtimeType === 'number') {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  }
  if (type?.runtimeType === 'boolean') return raw === 'true';
  return raw;
}

const PATH_GROUP_LABEL: Record<string, string> = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

function PathArg({
  node,
  argKey,
  argType,
  field,
  listAllowed,
}: {
  node: DraftComponent;
  argKey: string;
  argType: TypeId;
  field: DraftParam | undefined;
  listAllowed: boolean;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const mapView = useTriggerWorkspace((s) => s.mapView);
  const { updateParam, replaceArgWithValue } = useTriggerWorkspace.getState();
  const args = node.params.args;
  const fields = args?.kind === 'args' ? args.fields : {};
  const setField = (next: DraftParam) =>
    updateParam(node.uid, 'args', { kind: 'args', fields: { ...fields, [argKey]: next } });
  const mode =
    field?.kind === 'value'
      ? 'value'
      : field?.kind === 'literal' && field.type?.startsWith('Any<')
        ? 'any'
        : field?.kind === 'literal' && Array.isArray(field.value)
          ? 'list'
          : 'literal';
  const options = componentsOf('value').filter((def) => canFill(def, [argType], { types: {} }));

  return (
    <span className="tws-path-arg">
      <span>{argKey}</span>
      <select
        className="tws-input"
        value={mode}
        title="参数模式"
        onChange={(event) => {
          const next = event.target.value;
          if (next === 'any') setField({ kind: 'literal', type: `Any<${argType}>`, value: null });
          else if (next === 'list') setField({ kind: 'literal', type: `List<${argType}>`, value: [] });
          else if (next === 'literal') setField({ kind: 'literal', type: argType, value: defaultValue(argType, null) });
          else setField({ kind: 'literal', type: argType, value: defaultValue(argType, null) });
        }}
      >
        <option value="literal">具体</option>
        <option value="any">任意</option>
        {listAllowed && <option value="list">列表</option>}
        <option value="value">值组件</option>
      </select>
      {mode === 'literal' && (
        <LiteralControl
          typeId={argType}
          value={field?.kind === 'literal' ? field.value : undefined}
          mapView={mapView}
          node={node}
          paramKey="args"
          onChange={(next) => setField({ kind: 'literal', type: argType, value: next })}
        />
      )}
      {mode === 'any' && <span className="tws-sentinel">任意值</span>}
      {mode === 'list' && (
        <ListLiteralEditor
          element={argType}
          items={field?.kind === 'literal' && Array.isArray(field.value) ? field.value : []}
          onChange={(items) => setField({ kind: 'literal', type: `List<${argType}>`, value: items })}
        />
      )}
      {mode === 'value' && field?.kind === 'value' && (
        <>
          <ValueChip
            node={field.node}
            onOpen={() => setDialogOpen(true)}
            onRemove={() => setField({ kind: 'literal', type: argType, value: defaultValue(argType, null) })}
          />
          {dialogOpen && (
            <ValueDialog
              node={field.node}
              accepted={[argType]}
              onClose={() => setDialogOpen(false)}
              onReplace={(op) => replaceArgWithValue(node.uid, argKey, op)}
            />
          )}
        </>
      )}
      {mode === 'value' && field?.kind !== 'value' && (
        <select
          className="tws-input"
          value=""
          onChange={(event) => {
            if (event.target.value) replaceArgWithValue(node.uid, argKey, event.target.value);
          }}
        >
          <option value="">选择值组件…</option>
          {options.map((def) => (
            <option key={def.op} value={def.op}>
              {def.display.label}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}

function PathControl({
  node,
  paramKey,
  mapView,
  value,
  onChange,
}: {
  node: DraftComponent;
  paramKey: string;
  mapView: MapView | null;
  value: LiteralValue | undefined;
  onChange: (value: LiteralValue) => void;
}) {
  void paramKey;
  if (isDraftMacro(node) || !mapView) return null;
  const options = mapView.paths();
  const path = typeof value === 'string' ? value : String(value ?? '');
  const option = options.find((entry) => entry.value === path);
  const params = Array.isArray(option?.meta?.params) ? (option.meta!.params as string[]) : [];
  const args = node.params.args;
  const fields = args?.kind === 'args' ? args.fields : {};
  const groups = new Map<string, typeof options>();
  for (const entry of options) {
    const group = String(entry.group ?? 'global');
    const list = groups.get(group) ?? [];
    list.push(entry);
    groups.set(group, list);
  }

  return (
    <span className="tws-path">
      <select className="tws-input" value={path} onChange={(e) => onChange(e.target.value)}>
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
          field={fields[key]}
          listAllowed={!isDraftMacro(node) && (node.op === 'state_assert' || node.listFromArg === key)}
        />
      ))}
    </span>
  );
}

function SlotEditor({
  node,
  slot,
  macros,
}: {
  node: DraftComponent;
  slot: SlotDef;
  macros: MacroDef[];
}) {
  const [op, setOp] = useState('');
  const mapView = useTriggerWorkspace((s) => s.mapView);
  const { addSlotChild, addMacroSlotChild, removeNode } = useTriggerWorkspace.getState();
  void mapView;
  const current = node.slots?.[slot.name];
  const children = current ? (Array.isArray(current) ? current : [current]) : [];
  const options = componentsOf(slot.slotKind).filter((def) => def.allowedIn.includes('map'));
  const macroOptions = macros.filter(
    (macro) => macro.family === slot.slotKind && (slot.cardinality === 'list' || macro.kind === 'component'),
  );

  return (
    <div className="tws-slot">
      <div className="tws-slot-label">
        {slot.label ?? slot.name}
        {slot.optional ? '（可空）' : ''}
      </div>
      {children.map((child) => (
        <div key={child.uid} className="tws-slot-child">
          <Card node={child} />
          <button onClick={() => removeNode(child.uid)}>移除</button>
        </div>
      ))}
      <div className="tws-add-row">
        <select className="tws-input" value={op} onChange={(e) => setOp(e.target.value)}>
          <option value="">添加{slot.slotKind === 'condition' ? '条件' : '效果'}…</option>
          <optgroup label="内置">
            {options.map((def) => (
              <option key={def.op} value={def.op}>
                {def.display.label}
              </option>
            ))}
          </optgroup>
          {macroOptions.length > 0 && (
            <optgroup label="宏">
              {macroOptions.map((macro) => (
                <option key={`macro:${macro.id}@${macro.version}`} value={`macro:${macro.id}@${macro.version}`}>
                  {macro.display.label}（{macro.id}@{macro.version}）
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button
          disabled={!op}
          onClick={() => {
            if (!op) return;
            if (op.startsWith('macro:')) {
              const key = op.slice('macro:'.length);
              const macro = macroOptions.find((entry) => `${entry.id}@${entry.version}` === key);
              if (macro) addMacroSlotChild(node.uid, slot.name, macro);
            } else {
              addSlotChild(node.uid, slot.name, op);
            }
            setOp('');
          }}
        >
          ＋
        </button>
      </div>
    </div>
  );
}
