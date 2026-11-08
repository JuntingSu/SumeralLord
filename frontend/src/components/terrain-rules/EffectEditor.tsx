// 地形规则效果编辑器：8 种效果的字段表单；tile 一律使用相对坐标多选。
// 视觉沿用地图编辑器：每条效果是一张紧凑组件卡，参数直接内联。
import type { ReactNode } from 'react';
import {
  TERRAIN_CHANGE_OPERATORS,
  TERRAIN_FOG_MODES,
  type TerrainAxialOffset,
  type TerrainChangeOperator,
  type TerrainFogMode,
  type TerrainRelativeTile,
  type TerrainRuleEffect,
  type TerrainRuleEffectForceRef,
  type TerrainRuleSpawnForceRef,
  type TerrainStateValueRef,
} from '@dl/shared';
import { RelativeTileField } from './RelativeTileField';
import { TerrainValueSlot } from './TerrainValueSlot';

const EFFECT_OPTIONS: Array<{ op: TerrainRuleEffect['op']; label: string }> = [
  { op: 'update_soldier', label: '兵更新' },
  { op: 'spawn_soldier', label: '兵生成' },
  { op: 'remove_soldier', label: '兵消失' },
  { op: 'declare', label: '设置数字变量' },
  { op: 'change', label: '修改数字变量' },
  { op: 'set_tile_fog', label: '设置迷雾地块' },
  { op: 'clear_force', label: '势力清除' },
  { op: 'update_force', label: '势力信息修改' },
];

const FOG_LABELS: Record<TerrainFogMode, string> = {
  fog: '强制设雾',
  open: '强制开雾',
  global: '跟随全局',
  flip: '翻转',
};

type SoldierPatchKey = 'strength' | 'owner' | 'movement';
type ForcePatchKey = 'name' | 'flag' | 'team' | 'points' | 'computer';

const SOLDIER_PATCH_OPTIONS: Array<{ key: SoldierPatchKey; label: string }> = [
  { key: 'strength', label: '兵力' },
  { key: 'owner', label: '归属' },
  { key: 'movement', label: '移动力' },
];

const FORCE_PATCH_OPTIONS: Array<{ key: ForcePatchKey; label: string }> = [
  { key: 'name', label: '名称' },
  { key: 'flag', label: '旗帜' },
  { key: 'team', label: '队伍' },
  { key: 'points', label: '点数' },
  { key: 'computer', label: 'AI 难度' },
];

export function defaultEffect(op: TerrainRuleEffect['op']): TerrainRuleEffect {
  switch (op) {
    case 'update_soldier':
      return {
        op,
        tiles: [{ q: 0, r: 0 }],
        patch: { strength: 1, owner: 'unchanged', movement: 'unchanged' },
      };
    case 'spawn_soldier':
      return {
        op,
        tiles: [{ q: 0, r: 0 }],
        force: 'player',
        strength: 1,
        movement: true,
      };
    case 'remove_soldier':
      return { op, tiles: [{ q: 0, r: 0 }] };
    case 'declare':
      return { op, var_id: 'v1', init: 0 };
    case 'change':
      return { op, var_id: 'v1', operator: '+', param: 1 };
    case 'set_tile_fog':
      return { op, tiles: [{ q: 0, r: 0 }], mode: 'fog' };
    case 'clear_force':
      return { op, force: 'player' };
    case 'update_force':
      return {
        op,
        force: 'player',
        patch: {
          name: 'unchanged',
          flag: 'unchanged',
          team: 'unchanged',
          points: 0,
          computer: 'unchanged',
        },
      };
  }
}

type AnyEffectForce = TerrainRuleEffectForceRef | TerrainRuleSpawnForceRef;

interface ForceFieldProps {
  value: AnyEffectForce;
  allowNext: boolean;
  onChange: (value: AnyEffectForce) => void;
}

function ForceField({ value, allowNext, onChange }: ForceFieldProps) {
  const mode = value === 'player' ? 'player' : value === 'next_after_player' ? 'next' : 'seat';
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select
        className="trg-param"
        value={mode}
        onChange={(e) => {
          if (e.target.value === 'player') onChange('player');
          else if (e.target.value === 'next') onChange('next_after_player');
          else onChange(1);
        }}
      >
        <option value="player">玩家势力</option>
        {allowNext ? <option value="next">下一个存活势力</option> : null}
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

interface Props {
  value: TerrainRuleEffect;
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  onChange: (value: TerrainRuleEffect) => void;
  onRemove: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}

export function EffectEditor({
  value,
  reachIn,
  reachOut,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
}: Props) {
  const refs = value.refs ?? {};
  const setRef = (key: string, ref?: TerrainStateValueRef) => {
    const next = { ...refs };
    if (ref) next[key] = ref;
    else delete next[key];
    onChange({ ...value, refs: Object.keys(next).length ? next : undefined } as TerrainRuleEffect);
  };
  const withoutRefs = (keys: string[]): Record<string, TerrainStateValueRef> | undefined => {
    const next = { ...refs };
    for (const key of keys) delete next[key];
    return Object.keys(next).length ? next : undefined;
  };
  const tilesField = (tiles: readonly TerrainRelativeTile[]) => (
    <>
      <span className="trg-label">地块</span>
      <RelativeTileField
        value={tiles}
        reachIn={reachIn}
        reachOut={reachOut}
        multiple
        onChange={(next) => onChange({ ...value, tiles: next } as TerrainRuleEffect)}
      />
    </>
  );

  let body: ReactNode = null;
  switch (value.op) {
    case 'update_soldier': {
      const activeKey =
        (SOLDIER_PATCH_OPTIONS.find((o) => refs[o.key])?.key ??
          SOLDIER_PATCH_OPTIONS.find((o) => value.patch[o.key] !== 'unchanged')?.key ??
          'strength') as SoldierPatchKey;
      const setPatchRef = (key: SoldierPatchKey, ref?: TerrainStateValueRef) => {
        const next = { ...refs };
        for (const k of ['strength', 'owner', 'movement'] as const) {
          if (k !== key) delete next[k];
        }
        if (ref) next[key] = ref;
        else delete next[key];
        onChange({ ...value, refs: Object.keys(next).length ? next : undefined });
      };
      const setActive = (key: SoldierPatchKey) => {
        const patch = {
          strength: 'unchanged' as const,
          owner: 'unchanged' as const,
          movement: 'unchanged' as const,
        };
        onChange({
          ...value,
          patch:
            key === 'strength'
              ? { ...patch, strength: 1 }
              : key === 'owner'
                ? { ...patch, owner: 1 }
                : { ...patch, movement: true },
          refs: withoutRefs(['strength', 'owner', 'movement']),
        });
      };
      const activeValue = value.patch[activeKey];
      body = (
        <>
          {tilesField(value.tiles)}
          <span className="trg-label">修改</span>
          <select
            className="trg-param"
            value={activeKey}
            onChange={(e) => setActive(e.target.value as SoldierPatchKey)}
          >
            {SOLDIER_PATCH_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          {activeKey === 'strength' ? (
            <TerrainValueSlot
              value={refs.strength}
              kind="int"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef('strength', ref)}
            >
              <input
                type="number"
                min={0}
                className="trg-param"
                value={typeof activeValue === 'number' ? activeValue : 0}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  onChange({
                    ...value,
                    patch: {
                      ...value.patch,
                      strength: Number.isInteger(n) && n >= 0 ? n : 0,
                    },
                  });
                }}
              />
            </TerrainValueSlot>
          ) : activeKey === 'owner' ? (
            <TerrainValueSlot
              value={refs.owner}
              kind="int"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef('owner', ref)}
            >
              <input
                type="number"
                min={1}
                max={127}
                className="trg-param"
                value={typeof activeValue === 'number' ? activeValue : 1}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  onChange({
                    ...value,
                    patch: {
                      ...value.patch,
                      owner: Number.isInteger(n) && n >= 1 ? Math.min(127, n) : 1,
                    },
                  });
                }}
              />
            </TerrainValueSlot>
          ) : (
            <TerrainValueSlot
              value={refs.movement}
              kind="bool"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef('movement', ref)}
            >
              <select
                className="trg-param"
                value={activeValue === true ? 'true' : 'false'}
                onChange={(e) =>
                  onChange({
                    ...value,
                    patch: { ...value.patch, movement: e.target.value === 'true' },
                  })
                }
              >
                <option value="true">有</option>
                <option value="false">无</option>
              </select>
            </TerrainValueSlot>
          )}
        </>
      );
      break;
    }
    case 'spawn_soldier':
      body = (
        <>
          {tilesField(value.tiles)}
          <span className="trg-label">势力</span>
          <TerrainValueSlot
            value={refs.force}
            kind="force"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('force', ref)}
          >
            <ForceField
              value={value.force}
              allowNext
              onChange={(force) =>
                onChange({ ...value, force: force as TerrainRuleSpawnForceRef })
              }
            />
          </TerrainValueSlot>
          <span className="trg-label">兵力</span>
          <TerrainValueSlot
            value={refs.strength}
            kind="int"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('strength', ref)}
          >
            <input
              type="number"
              min={1}
              className="trg-param"
              value={value.strength}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({ ...value, strength: Number.isInteger(n) && n > 0 ? n : 1 });
              }}
            />
          </TerrainValueSlot>
          <span className="trg-label">移动</span>
          <TerrainValueSlot
            value={refs.movement}
            kind="bool"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('movement', ref)}
          >
            <select
              className="trg-param"
              value={value.movement ? 'true' : 'false'}
              onChange={(e) => onChange({ ...value, movement: e.target.value === 'true' })}
            >
              <option value="true">有</option>
              <option value="false">无</option>
            </select>
          </TerrainValueSlot>
        </>
      );
      break;
    case 'remove_soldier':
      body = tilesField(value.tiles);
      break;
    case 'declare':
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
          <span className="trg-label">=</span>
          <TerrainValueSlot
            value={refs.init}
            kind="int"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('init', ref)}
          >
            <input
              type="number"
              className="trg-param"
              value={value.init}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({ ...value, init: Number.isInteger(n) ? n : 0 });
              }}
            />
          </TerrainValueSlot>
        </>
      );
      break;
    case 'change':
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
            value={value.operator}
            onChange={(e) =>
              onChange({ ...value, operator: e.target.value as TerrainChangeOperator })
            }
          >
            {TERRAIN_CHANGE_OPERATORS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          <TerrainValueSlot
            value={refs.param}
            kind="int"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('param', ref)}
          >
            <input
              type="number"
              className="trg-param"
              value={value.param}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({ ...value, param: Number.isInteger(n) ? n : 0 });
              }}
            />
          </TerrainValueSlot>
        </>
      );
      break;
    case 'set_tile_fog':
      body = (
        <>
          {tilesField(value.tiles)}
          <span className="trg-label">模式</span>
          <select
            className="trg-param"
            value={value.mode}
            onChange={(e) => onChange({ ...value, mode: e.target.value as TerrainFogMode })}
          >
            {TERRAIN_FOG_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {FOG_LABELS[mode]}
              </option>
            ))}
          </select>
        </>
      );
      break;
    case 'clear_force':
      body = (
        <>
          <span className="trg-label">势力</span>
          <TerrainValueSlot
            value={refs.force}
            kind="force"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('force', ref)}
          >
            <ForceField
              value={value.force}
              allowNext={false}
              onChange={(force) =>
                onChange({ ...value, force: force as TerrainRuleEffectForceRef })
              }
            />
          </TerrainValueSlot>
        </>
      );
      break;
    case 'update_force': {
      const activeKey =
        (FORCE_PATCH_OPTIONS.find((o) => refs[o.key])?.key ??
          FORCE_PATCH_OPTIONS.find((o) => value.patch[o.key] !== 'unchanged')?.key ??
          'points') as ForcePatchKey;
      const setPatchRef = (key: ForcePatchKey, ref?: TerrainStateValueRef) => {
        const next = { ...refs };
        for (const k of ['name', 'flag', 'team', 'points', 'computer'] as const) {
          if (k !== key) delete next[k];
        }
        if (ref) next[key] = ref;
        else delete next[key];
        onChange({ ...value, refs: Object.keys(next).length ? next : undefined });
      };
      const setActive = (key: ForcePatchKey) => {
        const patch = {
          name: 'unchanged' as const,
          flag: 'unchanged' as const,
          team: 'unchanged' as const,
          points: 'unchanged' as const,
          computer: 'unchanged' as const,
        };
        onChange({
          ...value,
          patch:
            key === 'name'
              ? { ...patch, name: '' }
              : key === 'flag'
                ? { ...patch, flag: 0 }
                : key === 'team'
                  ? { ...patch, team: 0 }
                  : key === 'points'
                    ? { ...patch, points: 0 }
                    : { ...patch, computer: 1 },
          refs: withoutRefs(['name', 'flag', 'team', 'points', 'computer']),
        });
      };
      const activeValue = value.patch[activeKey];
      body = (
        <>
          <span className="trg-label">势力</span>
          <TerrainValueSlot
            value={refs.force}
            kind="force"
            reachIn={reachIn}
            reachOut={reachOut}
            onChange={(ref) => setRef('force', ref)}
          >
            <ForceField
              value={value.force}
              allowNext={false}
              onChange={(force) =>
                onChange({ ...value, force: force as TerrainRuleEffectForceRef })
              }
            />
          </TerrainValueSlot>          <span className="trg-label">修改</span>
          <select
            className="trg-param"
            value={activeKey}
            onChange={(e) => setActive(e.target.value as ForcePatchKey)}
          >
            {FORCE_PATCH_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          {activeKey === 'name' ? (
            <TerrainValueSlot
              value={refs.name}
              kind="text"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef('name', ref)}
            >
              <input
                className="trg-param"
                style={{ width: 110 }}
                maxLength={64}
                value={
                  typeof activeValue === 'string' && activeValue !== 'unchanged' ? activeValue : ''
                }
                onChange={(e) =>
                  onChange({ ...value, patch: { ...value.patch, name: e.target.value } })
                }
              />
            </TerrainValueSlot>
          ) : activeKey === 'computer' ? (
            <TerrainValueSlot
              value={refs.computer}
              kind="difficulty"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef('computer', ref)}
            >
              <select
                className="trg-param"
                value={String(activeValue)}
                onChange={(e) =>
                  onChange({
                    ...value,
                    patch: { ...value.patch, computer: Number(e.target.value) as 1 | 2 | 3 | 255 },
                  })
                }
              >
                <option value="1">简单</option>
                <option value="2">普通</option>
                <option value="3">困难</option>
                <option value="255">休闲</option>
              </select>
            </TerrainValueSlot>
          ) : (
            <TerrainValueSlot
              value={refs[activeKey]}
              kind="int"
              reachIn={reachIn}
              reachOut={reachOut}
              onChange={(ref) => setPatchRef(activeKey, ref)}
            >
              <input
                type="number"
                min={0}
                className="trg-param"
                value={typeof activeValue === 'number' ? activeValue : 0}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  const next = Number.isInteger(n) && n >= 0 ? n : 0;
                  onChange({
                    ...value,
                    patch: {
                      ...value.patch,
                      [activeKey]: activeKey === 'team' ? Math.min(127, next) : next,
                    },
                  });
                }}
              />
            </TerrainValueSlot>
          )}
        </>
      );
      break;
    }
  }

  return (
    <div className="trg-comp trg-effect">
      <span className="trg-grip">⠿</span>
      <select
        className="trg-param"
        value={value.op}
        onChange={(e) => onChange(defaultEffect(e.target.value as TerrainRuleEffect['op']))}
      >
        {EFFECT_OPTIONS.map((option) => (
          <option key={option.op} value={option.op}>
            {option.label}
          </option>
        ))}
      </select>
      {body}
      <span className="trg-actions">
        <button type="button" onClick={onMoveUp} disabled={!onMoveUp} title="上移">
          ↑
        </button>
        <button type="button" onClick={onMoveDown} disabled={!onMoveDown} title="下移">
          ↓
        </button>
        <button type="button" onClick={onRemove} title="删除效果">
          ×
        </button>
      </span>
    </div>
  );
}
