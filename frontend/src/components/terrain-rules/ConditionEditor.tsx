// 地形规则条件树编辑器：and / or / not + 7 种群落叶子。
// 视觉沿用地图编辑器：条件组用口字型容器，叶子用紧凑组件卡。
import type { ReactNode } from 'react';
import {
  TERRAIN_COMPARE_OPS,
  TERRAIN_SOLDIER_ATTRS,
  type Phase,
  type TerrainAxialOffset,
  type TerrainCompare,
  type TerrainRuleCondition,
  type TerrainRuleForceRef,
  type TerrainSoldierAttr,
  type TerrainStateValueRef,
} from '@dl/shared';
import { RelativeTileField } from './RelativeTileField';
import { TerrainValueSlot } from './TerrainValueSlot';

const PHASE_OPTIONS: Array<{ value: Phase | 'any'; label: string }> = [
  { value: 'any', label: '任意阶段' },
  { value: 'PREPARE', label: '准备阶段' },
  { value: 'ACTION', label: '行动阶段' },
  { value: 'ADD_POINT', label: '加点阶段' },
  { value: 'END', label: '结束阶段' },
];

const CMP_LABELS: Record<TerrainCompare, string> = {
  '=': '=',
  '!=': '≠',
  '>': '>',
  '<': '<',
  '>=': '≥',
  '<=': '≤',
};

const ATTR_LABELS: Record<TerrainSoldierAttr, string> = {
  strength: '兵力',
  isLinked: '连通性',
  hasMovement: '移动力',
  counter: '反击次数',
};

const CONDITION_OPTIONS: Array<{ op: TerrainRuleCondition['op']; label: string }> = [
  { op: 'and', label: '全部满足' },
  { op: 'or', label: '任一满足' },
  { op: 'not', label: '不满足' },
  { op: 'soldier_enter', label: '任意兵进入' },
  { op: 'soldier_leave', label: '任意兵离开' },
  { op: 'turn_start', label: '回合开始' },
  { op: 'phase_start', label: '阶段开始' },
  { op: 'phase_end', label: '阶段结束' },
  { op: 'var_assert', label: '变量断言' },
  { op: 'soldier_assert', label: '兵断言' },
];

const OP_LABELS: Record<TerrainRuleCondition['op'], string> = Object.fromEntries(
  CONDITION_OPTIONS.map((item) => [item.op, item.label]),
) as Record<TerrainRuleCondition['op'], string>;

export function defaultCondition(
  op: TerrainRuleCondition['op'],
  varIds: readonly string[] = [],
): TerrainRuleCondition {
  switch (op) {
    case 'and':
    case 'or':
      return { op, items: [{ op: 'soldier_enter' }] };
    case 'not':
      return { op, item: { op: 'soldier_enter' } };
    case 'soldier_enter':
    case 'soldier_leave':
      return { op };
    case 'turn_start':
      return { op, turn: 'any' };
    case 'phase_start':
    case 'phase_end':
      return { op, force: 'any', phase: 'any', turn: 'any' };
    case 'var_assert':
      return { op, var_id: varIds[0] ?? 'v1', cmp: '=', value: 0 };
    case 'soldier_assert':
      return { op, tile: { q: 0, r: 0 }, attr: 'strength', cmp: '=', value: 1 };
  }
}

function isIntAttr(attr: TerrainSoldierAttr): boolean {
  return attr === 'strength' || attr === 'counter';
}

interface ForceRefFieldProps {
  value: TerrainRuleForceRef;
  onChange: (value: TerrainRuleForceRef) => void;
}

function ForceRefField({ value, onChange }: ForceRefFieldProps) {
  const mode = value === 'any' ? 'any' : value === 'player' ? 'player' : 'seat';
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select
        className="trg-param"
        value={mode}
        onChange={(e) => {
          if (e.target.value === 'any') onChange('any');
          else if (e.target.value === 'player') onChange('player');
          else onChange(1);
        }}
      >
        <option value="any">任意势力</option>
        <option value="player">玩家势力</option>
        <option value="seat">具体座次</option>
      </select>
      {mode === 'seat' ? (
        <input
          type="number"
          min={1}
          max={127}
          className="trg-param"
          style={{ width: 62 }}
          value={typeof value === 'number' ? value : 1}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange(Number.isInteger(n) ? Math.min(127, Math.max(1, n)) : 1);
          }}
        />
      ) : null}
    </span>
  );
}

interface TurnFieldProps {
  value: number | 'any';
  onChange: (value: number | 'any') => void;
}

function TurnField({ value, onChange }: TurnFieldProps) {
  const mode = value === 'any' ? 'any' : 'specific';
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select
        className="trg-param"
        value={mode}
        onChange={(e) => onChange(e.target.value === 'any' ? 'any' : 1)}
      >
        <option value="any">任意回合</option>
        <option value="specific">具体回合</option>
      </select>
      {mode === 'specific' ? (
        <input
          type="number"
          min={1}
          className="trg-param"
          style={{ width: 62 }}
          value={typeof value === 'number' ? value : 1}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange(Number.isInteger(n) && n >= 1 ? n : 1);
          }}
        />
      ) : null}
    </span>
  );
}

interface Props {
  value: TerrainRuleCondition;
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  varIds: readonly string[];
  onChange: (value: TerrainRuleCondition) => void;
  onRemove?: () => void;
  /** and/or 只剩一个子条件时不允许删除 */
  removeDisabled?: boolean;
}

export function ConditionEditor({
  value,
  reachIn,
  reachOut,
  varIds,
  onChange,
  onRemove,
  removeDisabled,
}: Props) {
  const changeOp = (op: TerrainRuleCondition['op']) => {
    if (op === value.op) return;
    onChange(defaultCondition(op, varIds));
  };

  const refs = value.refs ?? {};
  const setRef = (key: string, ref?: TerrainStateValueRef) => {
    const next = { ...refs };
    if (ref) next[key] = ref;
    else delete next[key];
    onChange({ ...value, refs: Object.keys(next).length ? next : undefined });
  };

  const opSelect = (
    <select
      className="trg-param"
      value={value.op}
      onChange={(e) => changeOp(e.target.value as TerrainRuleCondition['op'])}
      title="条件类型"
    >
      {CONDITION_OPTIONS.map((option) => (
        <option key={option.op} value={option.op}>
          {option.label}
        </option>
      ))}
    </select>
  );

  const removeButton = onRemove ? (
    <button
      type="button"
      disabled={removeDisabled}
      onClick={onRemove}
      className="trg-actions"
      style={{ marginLeft: 'auto' }}
      title="删除条件"
    >
      ×
    </button>
  ) : null;

  if (value.op === 'and' || value.op === 'or') {
    const op = value.op;
    const setItems = (items: TerrainRuleCondition[]) => {
      onChange(op === 'and' ? { op: 'and', items } : { op: 'or', items });
    };
    return (
      <div className="trg-comp trg-group">
        <div className="trg-group-head">
          <span className="trg-head">⠿ {OP_LABELS[value.op]}</span>
          {opSelect}
          {removeButton}
        </div>
        <div className="trg-children">
          {value.items.map((item, index) => (
            <ConditionEditor
              key={index}
              value={item}
              reachIn={reachIn}
              reachOut={reachOut}
              varIds={varIds}
              onChange={(next) => setItems(value.items.map((x, i) => (i === index ? next : x)))}
              onRemove={() => setItems(value.items.filter((_, i) => i !== index))}
              removeDisabled={value.items.length <= 1}
            />
          ))}
          <button
            type="button"
            onClick={() => setItems([...value.items, { op: 'soldier_enter' }])}
          >
            ＋ 子条件
          </button>
        </div>
      </div>
    );
  }

  if (value.op === 'not') {
    return (
      <div className="trg-comp trg-group">
        <div className="trg-group-head">
          <span className="trg-head">⠿ 不满足</span>
          {opSelect}
          {removeButton}
        </div>
        <div className="trg-children">
          <ConditionEditor
            value={value.item}
            reachIn={reachIn}
            reachOut={reachOut}
            varIds={varIds}
            onChange={(next) => onChange({ op: 'not', item: next })}
          />
        </div>
      </div>
    );
  }

  let body: ReactNode = null;
  switch (value.op) {
    case 'soldier_enter':
    case 'soldier_leave':
      body = (
        <span className="trg-label">任意玩家势力的兵{value.op === 'soldier_enter' ? '进入' : '离开'}该地形实例</span>
      );
      break;
    case 'turn_start':
      body = (
        <TerrainValueSlot
          value={refs.turn}
          kind="int"
          reachIn={reachIn}
          reachOut={reachOut}
          onChange={(ref) => setRef('turn', ref)}
        >
          <TurnField value={value.turn} onChange={(turn) => onChange({ ...value, turn })} />
        </TerrainValueSlot>
      );
      break;
    case 'phase_start':
    case 'phase_end':
      body = (
        <>
          <TerrainValueSlot
            value={refs.force}
            kind="force"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('force', ref)}
          >
            <ForceRefField value={value.force} onChange={(force) => onChange({ ...value, force })} />
          </TerrainValueSlot>
          <TerrainValueSlot
            value={refs.phase}
            kind="phase"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('phase', ref)}
          >
            <select
              className="trg-param"
              value={value.phase}
              onChange={(e) => onChange({ ...value, phase: e.target.value as Phase | 'any' })}
            >
              {PHASE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </TerrainValueSlot>
          <TerrainValueSlot
            value={refs.turn}
            kind="int"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('turn', ref)}
          >
            <TurnField value={value.turn} onChange={(turn) => onChange({ ...value, turn })} />
          </TerrainValueSlot>
        </>
      );
      break;
    case 'var_assert':
      body = (
        <>
          <span className="trg-label">变量</span>
          <input
            className="trg-param"
            style={{ width: 96 }}
            list="terrain-rule-var-ids"
            value={value.var_id}
            maxLength={32}
            placeholder="变量 id"
            onChange={(e) => onChange({ ...value, var_id: e.target.value })}
          />
          <select
            className="trg-param"
            value={value.cmp}
            onChange={(e) => onChange({ ...value, cmp: e.target.value as TerrainCompare })}
          >
            {TERRAIN_COMPARE_OPS.map((op) => (
              <option key={op} value={op}>
                {CMP_LABELS[op]}
              </option>
            ))}
          </select>
          <TerrainValueSlot
            value={refs.value}
            kind="int"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('value', ref)}
          >
            <input
              type="number"
              className="trg-param"
              value={value.value}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({ ...value, value: Number.isInteger(n) ? n : 0 });
              }}
            />
          </TerrainValueSlot>
        </>
      );
      break;
    case 'soldier_assert': {
      const intAttr = isIntAttr(value.attr);
      const setAttr = (attr: TerrainSoldierAttr) => {
        const nextRefs = { ...refs };
        delete nextRefs.value;
        onChange({
          ...value,
          attr,
          cmp: '=',
          value: isIntAttr(attr) ? 0 : true,
          refs: Object.keys(nextRefs).length ? nextRefs : undefined,
        });
      };
      const cmpOptions = intAttr ? TERRAIN_COMPARE_OPS : (['=', '!='] as const);
      body = (
        <>
          <span className="trg-label">相对地块</span>
          <RelativeTileField
            value={[value.tile]}
            reachIn={reachIn}
            reachOut={reachOut}
            multiple={false}
            onChange={(tiles) => onChange({ ...value, tile: tiles[0] ?? { q: 0, r: 0 } })}
          />
          <span className="trg-label">兵</span>
          <select
            className="trg-param"
            value={value.attr}
            onChange={(e) => setAttr(e.target.value as TerrainSoldierAttr)}
          >
            {TERRAIN_SOLDIER_ATTRS.map((attr) => (
              <option key={attr} value={attr}>
                {ATTR_LABELS[attr]}
              </option>
            ))}
          </select>
          <select
            className="trg-param"
            value={value.cmp}
            onChange={(e) => onChange({ ...value, cmp: e.target.value as TerrainCompare })}
          >
            {cmpOptions.map((op) => (
              <option key={op} value={op}>
                {CMP_LABELS[op]}
              </option>
            ))}
          </select>
          {intAttr ? (
            <TerrainValueSlot
              value={refs.value}
              kind="int"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setRef('value', ref)}
            >
              <input
                type="number"
                className="trg-param"
                value={typeof value.value === 'number' ? value.value : 0}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  onChange({ ...value, value: Number.isInteger(n) ? n : 0 });
                }}
              />
            </TerrainValueSlot>
          ) : (
            <TerrainValueSlot
              value={refs.value}
              kind="bool"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setRef('value', ref)}
            >
              <select
                className="trg-param"
                value={value.value === true ? 'true' : 'false'}
                onChange={(e) => onChange({ ...value, value: e.target.value === 'true' })}
              >
                <option value="true">是</option>
                <option value="false">否</option>
              </select>
            </TerrainValueSlot>
          )}
        </>
      );
      break;
    }
  }

  return (
    <div className="trg-comp trg-leaf">
      <span className="trg-grip">⠿</span>
      {opSelect}
      {body}
      {removeButton}
    </div>
  );
}
