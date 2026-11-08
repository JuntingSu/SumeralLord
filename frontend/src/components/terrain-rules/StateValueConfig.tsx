// 当前值配置：从 gamestate 白名单路径中选择标量；地块有关路径参数使用 qr。
import { useMemo, useState } from 'react';
import {
  STATE_PATH_DEFS,
  parseStatePath,
  stateKindCompatibleWithTerrainParam,
  type TerrainAxialOffset,
  type TerrainParamKind,
  type TerrainPathArg,
  type TerrainRelativeTile,
  type TerrainStateValueRef,
} from '@dl/shared';
import { RelativeTileField } from './RelativeTileField';

const GROUP_ORDER = ['global', 'force', 'tile', 'fog', 'trigger', 'text', 'var'] as const;
const GROUP_LABELS: Record<string, string> = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};
const ARG_LABELS: Record<string, string> = {
  seat: '座次',
  tile: '地块',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

const SEAT_OPTIONS = Array.from({ length: 8 }, (_, i) => i + 1);

function shortLabel(label: string, group: string): string {
  if (group === 'force') return label.replace(/^势力\s*/, '');
  if (group === 'tile') return label.replace(/^地块守军/, '').replace(/^地块/, '');
  return label;
}

function defaultArg(param: string): TerrainPathArg {
  if (param === 'tile') return { q: 0, r: 0 };
  if (param === 'seat') return 1;
  return '';
}

function defaultsFor(def: (typeof STATE_PATH_DEFS)[number]): Record<string, TerrainPathArg> {
  const args: Record<string, TerrainPathArg> = {};
  for (const p of def.params) args[p] = defaultArg(p);
  return args;
}

function pathLabel(gamestate: string): string {
  const def =
    STATE_PATH_DEFS.find((item) => item.template === gamestate) ??
    parseStatePath(gamestate)?.def;
  return def ? def.label : gamestate;
}

interface Props {
  initial?: TerrainStateValueRef;
  kind: TerrainParamKind;
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  onConfirm: (ref: TerrainStateValueRef) => void;
  onCancel: () => void;
}

export function StateValueConfig({
  initial,
  kind,
  reachIn,
  reachOut,
  onConfirm,
  onCancel,
}: Props) {
  const defs = useMemo(
    () =>
      STATE_PATH_DEFS.filter((def) => stateKindCompatibleWithTerrainParam(def.kind, kind)),
    [kind],
  );

  const initialParsed = initial ? parseStatePath(initial.gamestate) : null;
  const initialDef =
    (initial
      ? (defs.find((def) => def.template === initial.gamestate) ??
        (initialParsed ? defs.find((def) => def.template === initialParsed.def.template) : null))
      : null) ?? defs[0] ?? null;

  const [template, setTemplate] = useState(initialDef?.template ?? '');
  const [args, setArgs] = useState<Record<string, TerrainPathArg>>(() => {
    if (!initialDef) return {};
    if (initial?.args) return { ...defaultsFor(initialDef), ...initial.args };
    return defaultsFor(initialDef);
  });

  const categories = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        defs: defs.filter((def) => def.group === group),
      })).filter((item) => item.defs.length > 0),
    [defs],
  );
  const currentDef = defs.find((def) => def.template === template) ?? null;
  const currentGroup = currentDef?.group ?? categories[0]?.group ?? '';
  const categoryDefs =
    categories.find((item) => item.group === currentGroup)?.defs ?? categories[0]?.defs ?? [];

  const selectDef = (group: string, nextTemplate: string) => {
    // 先按目标分组过滤再匹配模板：对象切换时不能命中旧分组的第一条路径
    const groupDefs = categories.find((item) => item.group === group)?.defs ?? [];
    const next =
      groupDefs.find((def) => def.template === nextTemplate) ?? groupDefs[0] ?? null;
    if (!next) return;
    setTemplate(next.template);
    setArgs(defaultsFor(next));
  };

  const setArg = (param: string, value: TerrainPathArg) => {
    setArgs((prev) => ({ ...prev, [param]: value }));
  };

  const confirm = () => {
    if (!currentDef) return;
    const ref: TerrainStateValueRef = {
      gamestate: currentDef.template,
      ...(currentDef.params.length > 0 ? { args } : {}),
    };
    onConfirm(ref);
  };

  return (
    <div
      className="terrain-rule-editor trg-picker-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="当前值配置"
    >
      <div className="trg-picker-panel trg-config-panel">
        <div className="trg-picker-head">
          <strong>当前值</strong>
          <span>读取当前 gamestate；地块路径参数使用 qr</span>
        </div>

        {defs.length === 0 || !currentDef ? (
          <p className="trg-hint err">没有与当前参数类型匹配的 gamestate 变量。</p>
        ) : (
          <div className="trg-config-body">
            <div className="trg-config-row">
              <label>对象</label>
              <select
                className="trg-param"
                value={currentGroup}
                onChange={(e) => selectDef(e.target.value, categoryDefs[0]?.template ?? '')}
              >
                {categories.map((item) => (
                  <option key={item.group} value={item.group}>
                    {GROUP_LABELS[item.group] ?? item.group}
                  </option>
                ))}
              </select>
            </div>
            <div className="trg-config-row">
              <label>属性</label>
              <select
                className="trg-param"
                value={template}
                onChange={(e) => selectDef(currentGroup, e.target.value)}
              >
                {categoryDefs.map((def) => (
                  <option key={def.template} value={def.template}>
                    {shortLabel(def.label, def.group)}
                  </option>
                ))}
              </select>
            </div>

            {currentDef.params.map((param) => (
              <div className="trg-config-row" key={param}>
                <label>{ARG_LABELS[param] ?? param}</label>
                {param === 'tile' ? (
                  <RelativeTileField
                    value={[(args.tile as TerrainRelativeTile | undefined) ?? { q: 0, r: 0 }]}
                    reachIn={reachIn}
                    reachOut={reachOut}
                    multiple={false}
                    onChange={(tiles) => setArg('tile', tiles[0] ?? { q: 0, r: 0 })}
                  />
                ) : param === 'seat' ? (
                  <select
                    className="trg-param"
                    value={args.seat === 'player' ? 'player' : String(args.seat ?? 1)}
                    onChange={(e) =>
                      setArg('seat', e.target.value === 'player' ? 'player' : Number(e.target.value))
                    }
                  >
                    {SEAT_OPTIONS.map((seat) => (
                      <option key={seat} value={seat}>
                        P{seat}
                      </option>
                    ))}
                    <option value="player">玩家</option>
                  </select>
                ) : (
                  <input
                    className="trg-param"
                    style={{ width: 140 }}
                    value={typeof args[param] === 'string' ? (args[param] as string) : ''}
                    placeholder={ARG_LABELS[param] ?? param}
                    onChange={(e) => setArg(param, e.target.value)}
                  />
                )}
              </div>
            ))}

            <p className="trg-hint">
              当前选择：{pathLabel(template)}
              {currentDef.params.length > 0
                ? ` · ${currentDef.params
                    .map((p) => {
                      const value = args[p];
                      if (p === 'tile' && value && typeof value === 'object') {
                        return `(${value.q},${value.r})`;
                      }
                      return String(value ?? '');
                    })
                    .join(' · ')}`
                : ''}
            </p>
          </div>
        )}

        <div className="trg-picker-foot">
          <span />
          <div className="flex flex-none items-center gap-2">
            <button type="button" onClick={onCancel}>
              取消
            </button>
            <button type="button" className="primary" onClick={confirm} disabled={!currentDef}>
              确认
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
