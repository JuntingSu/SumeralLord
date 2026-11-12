// 地形规则 v4 编辑器：规则列表 + 组件卡片 + 相对地块选择。
// 与地图触发器的 v4 面板共用同一份 ComponentDef / Draft 模型与校验，不再维护旧 DSL。
import { useRef, useState } from 'react';
import type {
  ComponentDef,
  LiteralValue,
  ParamDef,
  SlotDef,
  TypeId,
  TriggerDefV4,
} from '@dl/shared';
import {
  componentsOf,
  getComponent,
  getTypeDef,
  paramSelectedType,
  statePathOptions,
  typeDefault,
  validateTerrainRulesV4,
} from '@dl/shared';
import { canFill } from '../editor/trigger/registry/cascade';
import { formatLiteral } from '../editor/trigger/registry/display';
import {
  createDraftDefault,
  defOfDraft,
  fromTriggerDef,
  isDraftMacro,
  toTriggerDef,
  type DraftComponent,
  type DraftIds,
  type DraftParam,
  type DraftTrigger,
} from '../editor/trigger/model/draft';

const TERRAIN_CTX = { context: 'terrain' as const };
const ARG_NUMERIC = new Set(['seat', 'tile']);

const CARD = 'rounded border border-slate-700 bg-slate-900/70';
const INPUT = 'min-w-0 rounded border border-slate-700 bg-[#1b1e26] px-1 py-0.5 text-[11px] text-slate-200 outline-none focus:border-emerald-500';
const ROW = 'flex flex-wrap items-center gap-1 py-0.5';
const LABEL = 'w-[76px] flex-none text-[11px] text-slate-400';

function makeIds(): DraftIds {
  let uid = 1;
  let cid = 1;
  return { nextUid: () => uid++, nextCid: () => `c${cid++}` };
}

function literalTypeOf(param: ParamDef, value: DraftParam | undefined): TypeId | undefined {
  if (value?.kind === 'literal' && value.type) return value.type;
  return paramSelectedType(param);
}

function defaultLiteral(typeId: TypeId | undefined): LiteralValue {
  if (!typeId) return 0;
  return typeDefault(typeId, TERRAIN_CTX) ?? 0;
}

function patchField(node: DraftComponent, key: string): DraftParam | undefined {
  if (isDraftMacro(node)) return undefined;
  const patch = node.params.patch;
  if (patch?.kind !== 'patch') return undefined;
  return patch.fields[key];
}

function paramValue(node: DraftComponent, param: ParamDef): DraftParam | undefined {
  return param.patch ? patchField(node, param.key) : node.params[param.key];
}

function relativeLabel(value: LiteralValue): string {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const point = value as { q?: number; r?: number };
    if (point.q === 0 && point.r === 0) return '本格';
    return `(${point.q}, ${point.r})`;
  }
  return String(value);
}

function paramText(node: DraftComponent, param: ParamDef): string {
  const value = paramValue(node, param);
  if (!value) return '—';
  if (value.kind === 'modifier') return value.modifier === 'unchanged' ? '不修改' : '取反';
  if (value.kind === 'value') {
    const node = value.node;
    return isDraftMacro(node) ? `宏 ${node.macroId}@${node.version}` : node.cid ?? defOfDraft(node)?.display.label ?? '值组件';
  }
  if (value.kind === 'literal') {
    if (Array.isArray(value.value)) {
      const element = value.type ? value.type.replace(/^List<|>$/g, '') : undefined;
      return value.value.map((item) => formatLiteral(element, item)).join('、');
    }
    const typeId = literalTypeOf(param, value);
    if (typeId === 'relativeTile') return relativeLabel(value.value);
    return formatLiteral(typeId, value.value);
  }
  return Object.entries(value.fields)
    .map(([key, inner]) => `${key}=${inner.kind === 'literal' ? relativeLabel(inner.value) : '…'}`)
    .join('，');
}

function componentSummary(node: DraftComponent): string {
  if (isDraftMacro(node)) return `宏 ${node.macroId}@${node.version}`;
  const def = defOfDraft(node);
  if (!def) return node.op;
  const parts = def.params
    .filter((param) => !param.dynamicGroup)
    .map((param) => `${param.label ?? param.key} ${paramText(node, param)}`);
  return parts.length ? `${def.display.label}：${parts.join('，')}` : def.display.label;
}

/** 新建地形组件时把绝对地块默认值改成“本格”相对地块。 */
function terrainize(node: DraftComponent): DraftComponent {
  if (isDraftMacro(node)) return node;
  const def = defOfDraft(node);
  const tile = def?.params.find((param) => param.key === 'tile');
  if (tile) node.params.tile = { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } };
  return node;
}

function RelativeTilePicker({
  value,
  onChange,
}: {
  value: { q: number; r: number };
  onChange: (value: { q: number; r: number }) => void;
}) {
  const cells: Array<{ q: number; r: number } | null> = [];
  for (let r = -2; r <= 2; r += 1) {
    for (let q = -2; q <= 2; q += 1) {
      const distance = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      cells.push(distance <= 2 ? { q, r } : null);
    }
  }
  return (
    <div className="inline-flex flex-col items-center gap-1">
      <div className="grid grid-cols-5 gap-0.5">
        {cells.map((cell, index) =>
          cell ? (
            <button
              key={`${cell.q},${cell.r}`}
              type="button"
              title={`(${cell.q}, ${cell.r})`}
              onClick={() => onChange(cell)}
              className={`h-4 w-4 rounded-[2px] text-[8px] ${
                cell.q === value.q && cell.r === value.r
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
              }`}
            >
              {cell.q === 0 && cell.r === 0 ? '本' : ''}
            </button>
          ) : (
            <span key={`empty-${index}`} className="h-4 w-4" />
          ),
        )}
      </div>
      <span className="text-[10px] text-slate-500">{relativeLabel(value)}</span>
    </div>
  );
}

function LiteralInput({
  typeId,
  value,
  onChange,
}: {
  typeId: TypeId | undefined;
  value: LiteralValue | undefined;
  onChange: (value: LiteralValue) => void;
}) {
  const type = typeId ? getTypeDef(typeId) : undefined;
  if (type?.shape === 'wildcard') return <span className="text-[11px] text-slate-500">任意</span>;
  if (!type) {
    return <input className={INPUT} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  }
  if (typeId === 'relativeTile') {
    const point =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { q: number; r: number })
        : { q: 0, r: 0 };
    return <RelativeTilePicker value={point} onChange={(next) => onChange(next)} />;
  }
  if (type.widget === 'statePathPicker') {
    return (
      <select
        className={INPUT}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">选择状态路径…</option>
        {statePathOptions().map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  if (type.shape === 'list' || type.widget === 'listEditor') {
    const element = type.element ?? 'int';
    const text = Array.isArray(value) ? value.map((item) => String(item)).join(',') : '';
    return (
      <input
        className={INPUT}
        placeholder="逗号分隔"
        value={text}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean)
              .map((part) => {
                const elementType = getTypeDef(element);
                if (elementType?.runtimeType === 'number') return Number(part);
                if (elementType?.runtimeType === 'boolean') return part === 'true';
                return part;
              }),
          )
        }
      />
    );
  }
  if (type.shape === 'enum' || type.widget === 'select' || type.widget === 'positionPicker') {
    return (
      <select className={INPUT} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
        {(type.values ?? []).map((entry) => (
          <option key={String(entry.value)} value={String(entry.value)}>
            {entry.label}
          </option>
        ))}
      </select>
    );
  }
  if (type.widget === 'toggle' || type.runtimeType === 'boolean') {
    return (
      <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
    );
  }
  if (type.runtimeType === 'number') {
    return (
      <input
        className={`${INPUT} w-20`}
        type="number"
        value={typeof value === 'number' ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    );
  }
  return <input className={INPUT} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
}

interface CardProps {
  node: DraftComponent;
  ids: DraftIds;
  commit: () => void;
  onRemove?: () => void;
}

function ValueMenu({
  node,
  param,
  accepted,
  ids,
  commit,
}: {
  node: DraftComponent;
  param: ParamDef;
  accepted: TypeId[];
  ids: DraftIds;
  commit: () => void;
}) {
  if (isDraftMacro(node)) return null;
  const options = componentsOf('value').filter((def) => canFill(def, accepted, { types: {} }));
  if (options.length === 0) return null;
  return (
    <select
      className={INPUT}
      value=""
      title="改为值组件"
      onChange={(e) => {
        const def = getComponent('value', e.target.value);
        if (!def) return;
        const child = createDraftDefault(def, TERRAIN_CTX, ids);
        node.params[param.key] = { kind: 'value', node: child };
        commit();
      }}
    >
      <option value="">值组件…</option>
      {options.map((def) => (
        <option key={def.op} value={def.op}>
          {def.display.label}
        </option>
      ))}
    </select>
  );
}

function ParamRow({ node, param, ids, commit }: CardProps & { param: ParamDef }) {
  if (isDraftMacro(node)) return null;
  const current = paramValue(node, param);
  const set = (value: DraftParam) => {
    if (param.patch) {
      if (node.params.patch?.kind !== 'patch') node.params.patch = { kind: 'patch', fields: {} };
      (node.params.patch as { fields: Record<string, DraftParam> }).fields[param.key] = value;
    } else {
      node.params[param.key] = value;
    }
    commit();
  };

  if (param.patch) {
    const unchanged = !current || (current.kind === 'modifier' && current.modifier === 'unchanged');
    const typeId = literalTypeOf(param, current);
    return (
      <div className={ROW}>
        <span className={LABEL}>{param.label ?? param.key}</span>
        <label className="flex items-center gap-1 text-[11px] text-slate-400">
          <input
            type="checkbox"
            checked={unchanged}
            onChange={(e) =>
              set(
                e.target.checked
                  ? { kind: 'modifier', modifier: 'unchanged' }
                  : { kind: 'literal', type: typeId, value: defaultLiteral(typeId) },
              )
            }
          />
          不修改
        </label>
        {!unchanged && current?.kind === 'literal' && (
          <LiteralInput
            typeId={typeId}
            value={current.value}
            onChange={(value) => set({ kind: 'literal', type: typeId, value })}
          />
        )}
      </div>
    );
  }

  if (current?.kind === 'value') {
    return (
      <div className={ROW}>
        <span className={LABEL}>{param.label ?? param.key}</span>
        <div className="min-w-0 flex-1">
          <Card node={current.node} ids={ids} commit={commit} onRemove={() => {
            node.params[param.key] = { kind: 'literal', type: literalTypeOf(param, undefined), value: defaultLiteral(literalTypeOf(param, undefined)) };
            commit();
          }} />
        </div>
        <button
          type="button"
          className="rounded border border-slate-600 px-1 text-[10px] text-slate-300"
          onClick={() =>
            set({
              kind: 'literal',
              type: literalTypeOf(param, undefined),
              value: defaultLiteral(literalTypeOf(param, undefined)),
            })
          }
        >
          改字面量
        </button>
      </div>
    );
  }

  const accepted = param.type.kind === 'static' ? param.type.accepted : [];
  const typeId = accepted.length > 1 ? literalTypeOf(param, current) : accepted[0];
  return (
    <div className={ROW}>
      <span className={LABEL}>{param.label ?? param.key}</span>
      {accepted.length > 1 && (
        <select
          className={INPUT}
          value={typeId ?? ''}
          onChange={(e) => set({ kind: 'literal', type: e.target.value, value: defaultLiteral(e.target.value) })}
        >
          {accepted.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      )}
      {current?.kind !== 'modifier' && (
        <LiteralInput
          typeId={typeId}
          value={current?.kind === 'literal' ? current.value : undefined}
          onChange={(value) => set({ kind: 'literal', type: typeId, value })}
        />
      )}
      <ValueMenu node={node} param={param} accepted={accepted.length ? accepted : ['int']} ids={ids} commit={commit} />
    </div>
  );
}

function ArgsRow({ node, commit }: CardProps) {
  if (isDraftMacro(node)) return null;
  const path = node.params.path;
  if (path?.kind !== 'literal' || typeof path.value !== 'string') return null;
  const option = statePathOptions().find((entry) => entry.value === path.value);
  const keys = Array.isArray(option?.meta?.params) ? (option.meta!.params as string[]) : [];
  if (keys.length === 0) return null;
  if (node.params.args?.kind !== 'args') node.params.args = { kind: 'args', fields: {} };
  const args = node.params.args as { fields: Record<string, DraftParam> };
  return (
    <>
      {keys.map((key) => {
        const field = args.fields[key];
        const value = field?.kind === 'literal' ? field.value : ARG_NUMERIC.has(key) ? 0 : '';
        return (
          <div className={ROW} key={key}>
            <span className={LABEL}>{key}</span>
            <input
              className={INPUT}
              type={ARG_NUMERIC.has(key) ? 'number' : 'text'}
              value={String(value)}
              onChange={(e) => {
                args.fields[key] = {
                  kind: 'literal',
                  value: ARG_NUMERIC.has(key) ? Number(e.target.value) : e.target.value,
                };
                commit();
              }}
            />
          </div>
        );
      })}
    </>
  );
}

function SlotRows({ node, slot, ids, commit }: CardProps & { slot: SlotDef }) {
  if (isDraftMacro(node)) return null;
  const current = node.slots?.[slot.name];
  const children = current ? (Array.isArray(current) ? current : [current]) : [];
  const options = componentsOf(slot.slotKind).filter((def) => def.allowedIn.includes('terrain'));
  const add = (op: string) => {
    const def = getComponent(slot.slotKind, op);
    if (!def) return;
    const child = terrainize(createDraftDefault(def, TERRAIN_CTX, ids));
    if (!node.slots) node.slots = {};
    node.slots[slot.name] = slot.cardinality === 'list' ? [...children, child] : child;
    commit();
  };
  return (
    <div className="mt-1 rounded border border-dashed border-slate-700 p-1">
      <div className="mb-0.5 text-[10px] text-slate-500">
        {slot.label ?? slot.name}
        {slot.optional ? '（可空）' : ''}
      </div>
      {children.map((child, index) => (
        <div key={child.uid} className="mb-1">
          <Card
            node={child}
            ids={ids}
            commit={commit}
            onRemove={() => {
              const next = children.filter((_, i) => i !== index);
              if (next.length === 0) delete node.slots?.[slot.name];
              else node.slots![slot.name] = slot.cardinality === 'list' ? next : next[0];
              commit();
            }}
          />
        </div>
      ))}
      <select
        className={INPUT}
        value=""
        onChange={(e) => {
          if (e.target.value) add(e.target.value);
        }}
      >
        <option value="">添加{slot.slotKind === 'condition' ? '条件' : '效果'}…</option>
        {options.map((def) => (
          <option key={def.op} value={def.op}>
            {def.display.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Card({ node, ids, commit, onRemove }: CardProps) {
  const def = defOfDraft(node);
  if (isDraftMacro(node) || !def) {
    return <div className={`${CARD} p-1 text-[11px] text-slate-400`}>不支持的组件</div>;
  }
  return (
    <div className={`${CARD} p-1.5`}>
      <div className="mb-1 flex items-start gap-1">
        <span className="text-[11px] font-medium text-slate-200">{def.display.label}</span>
        <span className="min-w-0 flex-1 text-[10px] leading-snug text-slate-500">{componentSummary(node)}</span>
        {onRemove && (
          <button
            type="button"
            className="flex-none rounded border border-slate-600 px-1 text-[10px] text-slate-300 hover:bg-slate-700"
            onClick={onRemove}
          >
            ×
          </button>
        )}
      </div>
      {def.params
        .filter((param) => !param.dynamicGroup)
        .map((param) => (
          <ParamRow key={param.key} node={node} param={param} ids={ids} commit={commit} />
        ))}
      <ArgsRow node={node} ids={ids} commit={commit} />
      {(def.slots ?? []).map((slot) => (
        <SlotRows key={slot.name} node={node} slot={slot} ids={ids} commit={commit} />
      ))}
    </div>
  );
}

function RuleCard({
  rule,
  ids,
  commit,
  onRemove,
}: {
  rule: DraftTrigger;
  ids: DraftIds;
  commit: () => void;
  onRemove: () => void;
}) {
  const [effectOp, setEffectOp] = useState('spawn_soldier');
  return (
    <div className="rounded border border-slate-700 bg-slate-900/60 p-2">
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <strong className="text-[11px] text-slate-200">{rule.id}</strong>
        <label className="flex items-center gap-1 text-[10px] text-slate-400">
          优先级
          <input
            className={`${INPUT} w-14`}
            type="number"
            value={rule.priority}
            onChange={(e) => {
              rule.priority = Number(e.target.value);
              commit();
            }}
          />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-slate-400">
          <input
            type="checkbox"
            checked={rule.once}
            onChange={(e) => {
              rule.once = e.target.checked;
              commit();
            }}
          />
          一次性
        </label>
        <label className="flex items-center gap-1 text-[10px] text-slate-400">
          延迟
          <input
            className={`${INPUT} w-14`}
            type="number"
            min={0}
            value={rule.delay?.amount ?? 0}
            onChange={(e) => {
              const amount = Number(e.target.value);
              if (amount > 0) rule.delay = { amount, unit: rule.delay?.unit ?? 'intent' };
              else delete rule.delay;
              commit();
            }}
          />
          <select
            className={INPUT}
            value={rule.delay?.unit ?? 'intent'}
            onChange={(e) => {
              if (!rule.delay) return;
              rule.delay = { ...rule.delay, unit: e.target.value as 'intent' | 'turn' | 'round' };
              commit();
            }}
          >
            <option value="intent">意图</option>
            <option value="turn">回合</option>
            <option value="round">轮次</option>
          </select>
        </label>
        <button
          type="button"
          className="ml-auto rounded border border-slate-600 px-1.5 text-[10px] text-slate-300 hover:bg-slate-700"
          onClick={onRemove}
        >
          删除规则
        </button>
      </div>

      <div className="mb-1 text-[10px] font-medium text-emerald-400">当</div>
      <Card node={rule.when} ids={ids} commit={commit} />

      <div className="mb-1 mt-2 text-[10px] font-medium text-amber-400">则</div>
      {rule.effects.map((effect, index) => (
        <div key={effect.uid} className="mb-1">
          <Card
            node={effect}
            ids={ids}
            commit={commit}
            onRemove={() => {
              rule.effects = rule.effects.filter((_, i) => i !== index);
              commit();
            }}
          />
        </div>
      ))}
      <div className="flex items-center gap-1">
        <select className={INPUT} value={effectOp} onChange={(e) => setEffectOp(e.target.value)}>
          {componentsOf('effect')
            .filter((def) => def.allowedIn.includes('terrain'))
            .map((def) => (
              <option key={def.op} value={def.op}>
                {def.display.label}
              </option>
            ))}
        </select>
        <button
          type="button"
          className="rounded border border-slate-600 px-1.5 text-[10px] text-slate-200 hover:bg-slate-700"
          onClick={() => {
            const def = getComponent('effect', effectOp);
            if (!def) return;
            rule.effects = [...rule.effects, terrainize(createDraftDefault(def, TERRAIN_CTX, ids))];
            commit();
          }}
        >
          ＋ 添加效果
        </button>
      </div>
    </div>
  );
}

export function TerrainRulesPanel({
  rules,
  onChange,
  readOnly = false,
}: {
  rules: TriggerDefV4[];
  onChange: (rules: TriggerDefV4[]) => void;
  readOnly?: boolean;
}) {
  const idsRef = useRef<DraftIds>(makeIds());
  const [drafts] = useState<DraftTrigger[]>(() => rules.map((rule) => fromTriggerDef(rule, idsRef.current)));
  const [, force] = useState(0);
  const ids = idsRef.current;
  const commit = () => {
    force((value) => value + 1);
    onChange(drafts.map((rule) => toTriggerDef(rule)));
  };
  const issues = validateTerrainRulesV4(drafts.map((rule) => toTriggerDef(rule)));
  const firstError = issues.find((issue) => issue.severity === 'error');

  const addRule = () => {
    let index = drafts.length + 1;
    while (drafts.some((rule) => rule.id === `rule_${index}`)) index += 1;
    const when = terrainize(
      createDraftDefault(getComponent('condition', 'soldier_enter') as ComponentDef, TERRAIN_CTX, ids),
    );
    const spawn = createDraftDefault(getComponent('effect', 'spawn_soldier') as ComponentDef, TERRAIN_CTX, ids);
    if (!isDraftMacro(spawn)) {
      spawn.params.tile = { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } };
      spawn.params.force = { kind: 'literal', type: 'seat', value: 1 };
      spawn.params.strength = { kind: 'literal', type: 'int', value: 1 };
    }
    drafts.push({
      id: `rule_${index}`,
      priority: 0,
      once: true,
      repeatable: false,
      when,
      effects: [spawn],
      components: [],
    });
    commit();
  };

  if (readOnly) {
    return (
      <div className="p-2 text-[11px] text-slate-400">
        {drafts.length === 0 ? '没有地形规则' : `共 ${drafts.length} 条地形规则（只读）`}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-2 overflow-y-auto p-2">
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-slate-400">地形规则（v4）</span>
        <button
          type="button"
          className="rounded border border-slate-600 px-1.5 text-[10px] text-slate-200 hover:bg-slate-700"
          onClick={addRule}
        >
          ＋ 新建规则
        </button>
      </div>
      {firstError && <div className="rounded bg-rose-950/60 px-2 py-1 text-[10px] text-rose-300">{firstError.message}</div>}
      {drafts.length === 0 && (
        <div className="rounded border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500">
          还没有规则。新建规则后，兵进入/离开地形格时可执行 v4 效果。
        </div>
      )}
      {drafts.map((rule, index) => (
        <RuleCard
          key={rule.id}
          rule={rule}
          ids={ids}
          commit={commit}
          onRemove={() => {
            drafts.splice(index, 1);
            commit();
          }}
        />
      ))}
    </div>
  );
}
