// P6 宏设计器：元数据、slots、body 参数（literal/hole/slotRef）与展示摘要。
import { useState } from 'react';
import type { LiteralValue, MacroDef, ParamDef, SlotDef, TypeId } from '@dl/shared';
import {
  componentsOf,
  getComponent,
  getTypeDef,
  paramSelectedType,
  typeDefault,
  validateMacroDef,
} from '@dl/shared';
import {
  fromMacro,
  toMacro,
  type MacroDraft,
  type MacroDraftNode,
  type MacroDraftParam,
  type MacroDraftSlot,
} from './draft';

interface Props {
  initial: MacroDef;
  onChange: (macro: MacroDef) => void;
}

export function MacroDesigner({ initial, onChange }: Props) {
  const [draft, setDraft] = useState<MacroDraft>(() => fromMacro(initial));
  const [addOp, setAddOp] = useState('show_text');

  const update = (next: MacroDraft): void => {
    setDraft(next);
    onChange(toMacro(next));
  };
  const macro = toMacro(draft);
  const issues = validateMacroDef(macro);
  const familyOptions = componentsOf(draft.family);

  const updateNode = (index: number, node: MacroDraftNode): void => {
    const body = [...draft.body];
    body[index] = node;
    update({ ...draft, body });
  };

  return (
    <div className="space-y-4 text-sm text-slate-200">
      <div className="grid grid-cols-2 gap-3">
        <label>
          宏 id
          <input
            className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={draft.id}
            onChange={(event) => update({ ...draft, id: event.target.value })}
          />
        </label>
        <label>
          展示名称
          <input
            className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={draft.displayLabel}
            onChange={(event) => update({ ...draft, displayLabel: event.target.value })}
          />
        </label>
        <label>
          形态
          <select
            className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={draft.kind}
            onChange={(event) => update({ ...draft, kind: event.target.value as MacroDraft['kind'] })}
          >
            <option value="component">单根宏</option>
            <option value="fragment">片段宏</option>
          </select>
        </label>
        <label>
          组件族
          <select
            className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={draft.family}
            onChange={(event) => update({ ...draft, family: event.target.value as MacroDraft['family'] })}
          >
            <option value="condition">条件</option>
            <option value="effect">效果</option>
            <option value="value">值</option>
          </select>
        </label>
      </div>

      <SlotList draft={draft} update={update} />

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">Body</h3>
          <div className="flex gap-2">
            <select
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
              value={addOp}
              onChange={(event) => setAddOp(event.target.value)}
            >
              {familyOptions.map((def) => (
                <option key={def.op} value={def.op}>
                  {def.display.label}
                </option>
              ))}
            </select>
            <button
              className="rounded bg-sky-600 px-3 py-1 text-white"
              onClick={() => {
                const node: MacroDraftNode = { uid: Date.now(), op: addOp, params: {}, slots: {} };
                const body = draft.kind === 'component' ? [node] : [...draft.body, node];
                update({ ...draft, body });
              }}
            >
              {draft.kind === 'component' ? '替换根节点' : '＋ 添加'}
            </button>
          </div>
        </div>
        {draft.body.map((node, index) => (
          <NodeEditor
            key={node.uid}
            node={node}
            family={draft.family}
            slots={draft.slots}
            onChange={(next) => updateNode(index, next)}
            onRemove={() => update({ ...draft, body: draft.body.filter((_, i) => i !== index) })}
          />
        ))}
      </section>

      {issues.length > 0 && (
        <ul className="space-y-1 text-xs text-red-400">
          {issues.map((issue) => (
            <li key={`${issue.code}:${issue.path ?? ''}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SlotList({ draft, update }: { draft: MacroDraft; update: (next: MacroDraft) => void }) {
  const add = (): void => {
    update({
      ...draft,
      slots: [
        ...draft.slots,
        { name: `slot${draft.slots.length + 1}`, slotKind: 'condition', cardinality: 'single' },
      ],
    });
  };
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">Slots</h3>
        <button className="rounded bg-slate-700 px-3 py-1" onClick={add}>
          ＋ slot
        </button>
      </div>
      {draft.slots.map((slot, index) => (
        <div key={index} className="grid grid-cols-5 gap-2">
          <input
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={slot.name}
            onChange={(event) => replaceSlot(draft, update, index, { ...slot, name: event.target.value })}
          />
          <select
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={slot.slotKind}
            onChange={(event) =>
              replaceSlot(draft, update, index, { ...slot, slotKind: event.target.value as SlotDef['slotKind'] })
            }
          >
            <option value="condition">条件</option>
            <option value="effect">效果</option>
          </select>
          <select
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
            value={slot.cardinality}
            onChange={(event) =>
              replaceSlot(draft, update, index, {
                ...slot,
                cardinality: event.target.value as SlotDef['cardinality'],
              })
            }
          >
            <option value="single">单组件</option>
            <option value="list">列表</option>
          </select>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={slot.optional === true}
              onChange={(event) =>
                replaceSlot(draft, update, index, { ...slot, optional: event.target.checked })
              }
            />
            可空
          </label>
          <button
            className="rounded bg-slate-700 px-2 py-1"
            onClick={() => update({ ...draft, slots: draft.slots.filter((_, i) => i !== index) })}
          >
            删除
          </button>
        </div>
      ))}
    </section>
  );
}

function replaceSlot(
  draft: MacroDraft,
  update: (next: MacroDraft) => void,
  index: number,
  slot: SlotDef,
): void {
  const slots = [...draft.slots];
  slots[index] = slot;
  update({ ...draft, slots });
}

function NodeEditor({
  node,
  family,
  slots,
  onChange,
  onRemove,
}: {
  node: MacroDraftNode;
  family: MacroDraft['family'];
  slots: SlotDef[];
  onChange: (node: MacroDraftNode) => void;
  onRemove: () => void;
}) {
  const def = getComponent(family, node.op) ?? getComponent('value', node.op);
  if (!def) {
    return <div className="rounded border border-red-700 p-2 text-red-400">未知组件 {node.op}</div>;
  }
  const setParam = (key: string, value: MacroDraftParam | null): void => {
    const params = { ...node.params };
    if (value) params[key] = value;
    else delete params[key];
    onChange({ ...node, params });
  };
  const setSlot = (key: string, value: MacroDraftSlot): void => {
    onChange({ ...node, slots: { ...node.slots, [key]: value } });
  };

  return (
    <div className="space-y-2 rounded border border-slate-700 bg-slate-900/40 p-3">
      <div className="flex items-center justify-between">
        <strong>{def.display.label}</strong>
        <button className="text-slate-400 hover:text-slate-200" onClick={onRemove}>
          ×
        </button>
      </div>
      {def.params
        .filter((param) => !param.dynamicGroup)
        .map((param) => (
          <ParamEditor
            key={param.key}
            param={param}
            value={node.params[param.key]}
            slots={slots}
            onChange={(value) => setParam(param.key, value)}
          />
        ))}
      {(def.slots ?? []).map((slot) => {
        const current = node.slots[slot.name];
        return (
          <div key={slot.name} className="flex items-center gap-2 text-xs">
            <span className="w-24 text-slate-400">{slot.label ?? slot.name}</span>
            <select
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
              value={current?.kind === 'slotRef' ? current.name : ''}
              onChange={(event) =>
                setSlot(
                  slot.name,
                  event.target.value
                    ? { kind: 'slotRef', name: event.target.value }
                    : { kind: 'none' },
                )
              }
            >
              <option value="">不填</option>
              {slots
                .filter((entry) => entry.slotKind === slot.slotKind)
                .map((entry) => (
                  <option key={entry.name} value={entry.name}>
                    {entry.name}
                  </option>
                ))}
            </select>
          </div>
        );
      })}
    </div>
  );
}

function ParamEditor({
  param,
  value,
  slots,
  onChange,
}: {
  param: ParamDef;
  value: MacroDraftParam | undefined;
  slots: SlotDef[];
  onChange: (value: MacroDraftParam | null) => void;
}) {
  const mode = value?.kind ?? 'none';
  const typeId = value?.kind === 'literal' ? value.type ?? paramSelectedType(param) : paramSelectedType(param);
  const accepted = param.type.kind === 'static' ? param.type.accepted : [];
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="w-24 text-slate-400">{param.label ?? param.key}</span>
      <select
        className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
        value={mode}
        onChange={(event) => {
          const next = event.target.value;
          if (next === 'none') onChange(null);
          else if (next === 'hole') onChange({ kind: 'hole', name: param.key });
          else if (next === 'slotRef') onChange({ kind: 'slotRef', name: slots[0]?.name ?? '' });
          else if (next === 'literal') {
            onChange({
              kind: 'literal',
              type: typeId,
              value: typeDefault(typeId ?? 'int', { context: 'map' }) ?? 0,
            });
          } else onChange({ kind: 'modifier', modifier: next as 'unchanged' | 'flipped' });
        }}
      >
        <option value="none">未填</option>
        <option value="literal">字面量</option>
        <option value="hole">hole</option>
        {slots.length > 0 && <option value="slotRef">slotRef</option>}
        {(param.modifiers?.allowed ?? []).map((modifier) => (
          <option key={modifier} value={modifier}>
            {modifier === 'flipped' ? '取反' : '不修改'}
          </option>
        ))}
      </select>
      {mode === 'literal' && (
        <LiteralEditor
          typeId={typeId}
          accepted={accepted}
          value={value?.kind === 'literal' ? value.value : undefined}
          onChange={(next, nextType) => onChange({ kind: 'literal', type: nextType, value: next })}
        />
      )}
      {mode === 'hole' && value?.kind === 'hole' && (
        <input
          className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
          value={value.name}
          onChange={(event) => onChange({ kind: 'hole', name: event.target.value })}
        />
      )}
      {mode === 'slotRef' && value?.kind === 'slotRef' && (
        <select
          className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
          value={value.name}
          onChange={(event) => onChange({ kind: 'slotRef', name: event.target.value })}
        >
          {slots.map((slot) => (
            <option key={slot.name} value={slot.name}>
              {slot.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function LiteralEditor({
  typeId,
  accepted,
  value,
  onChange,
}: {
  typeId: TypeId | undefined;
  accepted: readonly TypeId[];
  value: LiteralValue | undefined;
  onChange: (value: LiteralValue, type: TypeId | undefined) => void;
}) {
  const def = typeId ? getTypeDef(typeId) : undefined;
  const typeSelect =
    accepted.length > 1 ? (
      <select
        className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
        value={typeId ?? ''}
        onChange={(event) =>
          onChange(typeDefault(event.target.value, { context: 'map' }) ?? 0, event.target.value)
        }
      >
        {accepted.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </select>
    ) : null;
  if (def?.shape === 'enum' || def?.widget === 'select') {
    return (
      <span className="flex gap-1">
        {typeSelect}
        <select
          className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
          value={String(value ?? '')}
          onChange={(event) => onChange(Number.isNaN(Number(event.target.value)) ? event.target.value : Number(event.target.value), typeId)}
        >
          {(def.values ?? []).map((entry) => (
            <option key={String(entry.value)} value={String(entry.value)}>
              {entry.label}
            </option>
          ))}
        </select>
      </span>
    );
  }
  if (def?.runtimeType === 'boolean') {
    return <input type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked, typeId)} />;
  }
  if (def?.runtimeType === 'number') {
    return (
      <input
        type="number"
        className="w-20 rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
        value={typeof value === 'number' ? value : 0}
        onChange={(event) => onChange(Number(event.target.value), typeId)}
      />
    );
  }
  return (
    <input
      className="w-32 rounded border border-slate-700 bg-slate-900 px-1 py-0.5"
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value, typeId)}
    />
  );
}

export type { MacroDraft };
