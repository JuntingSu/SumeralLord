// 新触发器参数控件：按 catalog 参数类型渲染，吸附统一走 pick-rules。
import { useMemo, useRef } from 'react';
import type { CatalogParam } from '../../legacy/catalog';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import * as ValueModel from '../../legacy/trigger-value-model';
import { terrainLabel, terrainOrder } from '../../core/terrain-display';
import { resolvePickKind, type PickKind } from '../pick-rules';
import {
  useRelaxedWorkspace,
  useWorkspace,
  useWorkspaceMap,
  useWorkspaceRuntime,
  useWorkspaceTerrainMeta,
} from '../workspace-context';
import { EnumControl } from './EnumControl';
import { StatePathControl as LegacyStatePathControl } from './StatePathPicker';
import { ValueSlot } from './ValueSlot';

const PHASES = [
  ['PREPARE', '准备阶段'],
  ['ACTION', '行动阶段'],
  ['ADD_POINT', '加点阶段'],
  ['END', '结束阶段'],
] as const;
const DIFFICULTY = [
  [1, '简单'],
  [2, '普通'],
  [3, '困难'],
  [255, '休闲'],
] as const;
const TERRAIN = [
  [0, '平原'],
  [1, '据点'],
  [3, '海洋'],
  [4, '山地'],
  [5, '虚空'],
] as const;
const COMPARE = [
  ['=', '='],
  ['!=', '!='],
  ['>', '>'],
  ['<', '<'],
  ['>=', '>='],
  ['<=', '<='],
  ['changed', '变化'],
] as const;
const FOG_MODES = [
  ['fog', '强制迷雾'],
  ['open', '强制开放'],
  ['global', '跟随全局'],
  ['flip', '取反'],
] as const;
const POSITIONS = [
  ['top', '上'],
  ['center', '中'],
  ['bottom', '下'],
  ['left', '左'],
  ['right', '右'],
  ['top-left', '左上'],
  ['top-right', '右上'],
  ['bottom-left', '左下'],
  ['bottom-right', '右下'],
] as const;

function Select({
  value,
  onChange,
  options,
  title,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Array<[string, string]>;
  title?: string;
}) {
  return (
    <select className="tws-input" value={value} title={title} onChange={(e) => onChange(e.target.value)}>
      {options.filter(([v], i, arr) => arr.findIndex(([x]) => x === v) === i).map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

interface EnumMap {
  player_list?: Array<{ seat: number; name?: string; team: number }>;
  triggers?: Array<{ id: string }>;
}

function enumOptionsOf(
  param: CatalogParam,
  map: EnumMap | null,
  sentinels: Array<[string, string]>,
  terrainOptions?: Array<[string, string]>,
): Array<[string, string]> | null {
  const seats = (map?.player_list || []).map(
    (p) => [String(p.seat), `P${p.seat}${p.name ? ` ${p.name}` : ''}`] as [string, string],
  );
  switch (param.type) {
    case 'force':
      return [
        ...seats,
        ['player', '当前玩家'],
        ...(param.spawn ? ([['next_after_player', '行动顺序下一势力']] as Array<[string, string]>) : []),
        ...sentinels,
      ];
    case 'seat':
      return [...seats, ...sentinels];
    case 'owner':
      return [...seats, ['player', '当前玩家'], ['null', '无主/中立'], ...sentinels];
    case 'team':
      return [
        ...[...new Set((map?.player_list || []).map((p) => p.team))].sort((a, b) => a - b).map(
          (t) => [String(t), `队 ${t}`] as [string, string],
        ),
        ...sentinels,
      ];
    case 'difficulty':
      return [
        ...(param.values
          ? param.values.map((v) => [String(v), String(v)] as [string, string])
          : DIFFICULTY.map(([v, l]) => [String(v), l] as [string, string])),
        ...sentinels,
      ];
    case 'trigger':
      return [
        ['', '—'],
        ...(map?.triggers || []).map((t) => [t.id, t.id] as [string, string]),
        ...sentinels,
      ];
    case 'bool':
      return [['true', '是'], ['false', '否'], ...sentinels];
    case 'phase':
      return [...PHASES.map(([v, l]) => [v, l] as [string, string]), ...sentinels];
    case 'terrain':
      return terrainOptions ?? TERRAIN.map(([v, l]) => [String(v), l] as [string, string]);
    case 'compare':
      return COMPARE.map(([v, l]) => [v, l] as [string, string]);
    case 'tileFogMode':
      return FOG_MODES.map(([v, l]) => [v, l] as [string, string]);
    case 'position':
      return POSITIONS.map(([v, l]) => [v, l] as [string, string]);
    case 'operator':
      return ['+', '-', '*', '/', '='].map((v) => [v, v] as [string, string]);
    case 'valueMode':
    case 'varValueMode':
      return [['literal', '字面量'], ['gamestate', 'gamestate']];
    case 'seatList':
      return seats;
    default:
      return null;
  }
}

function useSentinel(param: CatalogParam, value: string, set: (v: string) => void) {
  const options = useMemo(() => {
    // 「任意」不放进普通下拉：参数只要接住顶部「值 → 任意」组件即可（allowAny）。
    const out: Array<[string, string]> = [];
    if (param.unchanged) out.push(['unchanged', '不修改']);
    if (param.auto) out.push(['auto', '自动']);
    if (param.flipped) out.push(['flipped', '取反']);
    return out;
  }, [param]);
  const isSentinel = options.some(([v]) => v === value);
  return { options, isSentinel, set };
}

function SentinelSelect({ options, value, onChange }: { options: Array<[string, string]>; value: string; onChange: (v: string) => void }) {
  if (!options.length) return null;
  return (
    <select
      className="tws-sentinel"
      value={options.some(([v]) => v === value) ? value : ''}
      onChange={(e) => onChange(e.target.value)}
      title="特殊值"
    >
      <option value="">值</option>
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function TriggerParamControl({ node, param }: { node: TriggerDraftNode; param: CatalogParam }) {
  const map = useWorkspaceMap();
  const terrainMeta = useWorkspaceTerrainMeta();
  const runtime = useWorkspaceRuntime();
  const relaxed = useRelaxedWorkspace();
  const terrainOptions = useMemo(
    () =>
      terrainOrder(map).map(
        (t) => [String(t), `${terrainLabel(t, terrainMeta)}（${t}）`] as [string, string],
      ),
    [map, terrainMeta],
  );
  const updateParam = useWorkspace((s) => s.updateParam);
  const setNodeRef = useWorkspace((s) => s.setNodeRef);
  const openTextDialog = useWorkspace((s) => s.openTextDialog);
  const openOrderDialog = useWorkspace((s) => s.openOrderDialog);
  const armPick = useWorkspace((s) => s.armPick);
  const cancelPick = useWorkspace((s) => s.cancelPick);
  const placementLast = useRef<{ screen?: string; tile?: string }>({});
  const raw = String(node.params[param.key] ?? '');
  const set = (v: string): void => updateParam(node.uid, param.key, v);
  const { options: sentinels, isSentinel } = useSentinel(param, raw, set);
  const refKind = runtime.paramsHelper.refKindOf(node, param);
  const currentRef = node.refs?.[param.key] as Record<string, unknown> | undefined;
  const hasOtherList = Object.entries(node.refs || {}).some(
    ([key, ref]) => key !== param.key && ValueModel.isList(ref),
  );
  const allowList =
    !hasOtherList && !!runtime.paramsHelper.refFilterType(refKind);

  const placement = param.type === 'placement' ? raw.split(':')[0] : undefined;
  const pickKind = resolvePickKind({
    role: 'param',
    paramType: param.type,
    placement: placement === 'tile' ? 'tile' : placement === 'screen' ? 'screen' : undefined,
  });

  const arm = (kind: PickKind = pickKind): void => {
    if (relaxed || kind === 'none') return;
    armPick(kind, param.label, (v) => set(String(v)));
  };
  const tileIndex = param.type === 'tile' ? Number(raw) : NaN;
  const tileTerrain =
    Number.isInteger(tileIndex) && raw.trim() !== ''
      ? map?.battlefield?.[tileIndex]?.[0]
      : undefined;

  const input = ((): JSX.Element => {
    const enumOptions = relaxed ? null : enumOptionsOf(param, map, sentinels, terrainOptions);
    if (relaxed && ['force', 'seat', 'owner', 'team', 'trigger'].includes(param.type)) {
      return (
        <input
          className="tws-input"
          type="text"
          value={raw}
          disabled={isSentinel}
          placeholder={param.placeholder || param.label}
          data-param-key={param.key}
          data-param-type={param.type}
          onFocus={() => cancelPick()}
          onChange={(e) => set(e.target.value)}
        />
      );
    }
    if (enumOptions) {
      return (
        <EnumControl
          value={raw}
          options={enumOptions}
          multiple={param.type === 'seatList'}
          title={`${param.label}：点击展开所有合法值${
            pickKind !== 'none' ? '；也可直接点棋盘/列表拾取' : ''
          }`}
          paramKey={param.key}
          paramType={param.type}
          pickKind={pickKind !== 'none' ? pickKind : undefined}
          onSelect={(v) => {
            set(v);
            if (param.type !== 'seatList') cancelPick();
          }}
          onArmPick={pickKind !== 'none' ? () => arm(pickKind) : undefined}
        />
      );
    }
    switch (param.type) {
      case 'tile':
        return (
          <span className="tws-row">
            <input
              className="tws-input"
              type="text"
              value={raw}
              disabled={isSentinel}
              placeholder={param.placeholder || param.label}
              data-param-key={param.key}
              data-param-type={param.type}
              data-pick-kind={pickKind}
              title={tileTerrain !== undefined ? `地块 ${tileIndex}：${terrainLabel(tileTerrain, terrainMeta)}` : undefined}
              onFocus={() => arm()}
              onClick={() => arm()}
              onChange={(e) => {
                set(e.target.value);
                cancelPick();
              }}
            />
            {tileTerrain !== undefined ? (
              <span className="tws-tile-terrain">{terrainLabel(tileTerrain, terrainMeta)}</span>
            ) : null}
          </span>
        );
      case 'int':
      case 'flag':
        return (
          <input
            className="tws-input"
            type="number"
            min={param.min}
            max={param.max}
            value={raw}
            disabled={isSentinel}
            data-param-key={param.key}
            data-param-type={param.type}
            onFocus={() => cancelPick()}
            onChange={(e) => set(e.target.value)}
          />
        );
      case 'text':
        return (
          <input
            className="tws-input"
            type="text"
            value={raw}
            disabled={isSentinel}
            maxLength={param.maxLen}
            placeholder={param.placeholder || param.label}
            data-param-key={param.key}
            data-param-type={param.type}
            onChange={(e) => set(e.target.value)}
          />
        );
      case 'force':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ...(map?.player_list || []).map((p) => [String(p.seat), `P${p.seat} ${p.name}`] as [string, string]),
              ['player', '当前玩家'],
              ...(param.spawn ? ([['next_after_player', '行动顺序下一势力']] as Array<[string, string]>) : []),
              ...sentinels,
            ]}
          />
        );
      case 'seat':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ...(map?.player_list || []).map((p) => [String(p.seat), `P${p.seat}`] as [string, string]),
              ...sentinels,
            ]}
          />
        );
      case 'owner':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ...(map?.player_list || []).map((p) => [String(p.seat), `P${p.seat}`] as [string, string]),
              ['player', '当前玩家'],
              ['null', '无主/中立'],
              ...sentinels,
            ]}
          />
        );
      case 'team':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ...[...new Set((map?.player_list || []).map((p) => p.team))].sort((a, b) => a - b).map((t) => [String(t), `队 ${t}`] as [string, string]),
              ...sentinels,
            ]}
          />
        );
      case 'difficulty':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[...(param.values ? param.values.map((v) => [String(v), String(v)] as [string, string]) : DIFFICULTY.map(([v, l]) => [String(v), l] as [string, string])), ...sentinels]}
          />
        );
      case 'trigger':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ['', '—'],
              ...(map?.triggers || []).map((t) => [t.id, t.id] as [string, string]),
              ...sentinels,
            ]}
          />
        );
      case 'bool':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[
              ['true', '是'],
              ['false', '否'],
              ...sentinels,
            ]}
          />
        );
      case 'phase':
        return (
          <Select
            value={raw}
            onChange={set}
            options={[...PHASES.map(([v, l]) => [v, l] as [string, string]), ...sentinels]}
          />
        );
      case 'terrain':
        return (
          <Select value={raw} onChange={set} options={terrainOptions} />
        );
      case 'compare':
        return <Select value={raw || '='} onChange={set} options={COMPARE.map(([v, l]) => [v, l] as [string, string])} />;
      case 'tileFogMode':
        return <Select value={raw || 'fog'} onChange={set} options={FOG_MODES.map(([v, l]) => [v, l] as [string, string])} />;
      case 'position':
        return <Select value={raw} onChange={set} options={POSITIONS.map(([v, l]) => [v, l] as [string, string])} />;
      case 'placement': {
        const [mode, rest] = raw.split(':');
        if (mode === 'screen' && rest) placementLast.current.screen = rest;
        if (mode === 'tile' && rest) placementLast.current.tile = rest;
        const lastScreen = placementLast.current.screen || 'top-right';
        const lastTile = placementLast.current.tile || '0';
        return (
          <span className="tws-row">
            <Select
              value={mode || 'screen'}
              onChange={(v) =>
                set(v === 'tile' ? `tile:${lastTile}` : `screen:${lastScreen}`)
              }
              options={[
                ['screen', '屏幕方位'],
                ['tile', '绑定地块'],
              ]}
            />
            {mode === 'tile' ? (
              <input
                className="tws-input"
                type="number"
                min={0}
                value={rest || lastTile}
                data-param-key={param.key}
                data-param-type={param.type}
                data-pick-kind="board.tile"
                onFocus={() => armPick('board.tile', '绑定地块', (v) => set(`tile:${v}`))}
                onClick={() => armPick('board.tile', '绑定地块', (v) => set(`tile:${v}`))}
                onChange={(e) => set(`tile:${e.target.value}`)}
              />
            ) : (
              <Select
                value={rest || lastScreen}
                onChange={(v) => set(`screen:${v}`)}
                options={POSITIONS.map(([v, l]) => [v, l] as [string, string])}
              />
            )}
          </span>
        );
      }
      case 'statePath':
        return <LegacyStatePathControl param={param} value={raw} set={set} />;
      case 'stateValue':
        return (
          <input
            className="tws-input"
            type="text"
            value={raw}
            disabled={isSentinel}
            data-param-key={param.key}
            data-param-type={param.type}
            onFocus={() => cancelPick()}
            onChange={(e) => set(e.target.value)}
          />
        );
      case 'valueMode':
      case 'varValueMode':
        return (
          <Select
            value={raw || 'literal'}
            onChange={set}
            options={[
              ['literal', '字面量'],
              ['gamestate', 'gamestate'],
            ]}
          />
        );
      case 'operator':
        return <Select value={raw || '+'} onChange={set} options={['+', '-', '*', '/', '='].map((v) => [v, v] as [string, string])} />;
      case 'textId':
        return (
          <input
            className="tws-input"
            value={raw}
            maxLength={param.maxLen}
            placeholder={param.placeholder || param.label}
            data-param-key={param.key}
            data-param-type={param.type}
            data-pick-kind="list.text"
            onFocus={() => arm('list.text')}
            onClick={() => arm('list.text')}
            onChange={(e) => {
              set(e.target.value);
              cancelPick();
            }}
          />
        );
      case 'varId':
        return (
          <input
            className="tws-input"
            value={raw}
            maxLength={param.maxLen}
            placeholder={param.placeholder || param.label}
            data-param-key={param.key}
            data-param-type={param.type}
            data-pick-kind="list.var"
            onFocus={() => arm('list.var')}
            onClick={() => arm('list.var')}
            onChange={(e) => {
              set(e.target.value);
              cancelPick();
            }}
          />
        );
      case 'textEditor':
        return (
          <span className="tws-row">
            <button type="button" className="tws-pick" data-param-key={param.key} onClick={() => openTextDialog(node.uid, param.key)}>
              编辑文本…
            </button>
            <span className="tws-summary">{raw ? raw.slice(0, 24) : '（空）'}</span>
          </span>
        );
      case 'orderEditor':
        if (relaxed) {
          return (
            <input
              className="tws-input"
              value={raw}
              placeholder="逗号分隔的座次顺序"
              data-param-key={param.key}
              data-param-type={param.type}
              onChange={(e) => set(e.target.value)}
            />
          );
        }
        return (
          <span className="tws-row">
            <button type="button" className="tws-pick" data-param-key={param.key} onClick={() => openOrderDialog(node.uid, param.key)}>
              编辑顺序…
            </button>
            <span className="tws-summary">{raw || '—'}</span>
          </span>
        );
      case 'tileList':
      case 'seatList':
        return (
          <input
            className="tws-input"
            value={raw}
            disabled={isSentinel}
            placeholder="逗号分隔"
            data-param-key={param.key}
            data-param-type={param.type}
            onChange={(e) => set(e.target.value)}
          />
        );
      default:
        return (
          <input
            className="tws-input"
            value={raw}
            disabled={isSentinel}
            placeholder={param.placeholder || param.label}
            data-param-key={param.key}
            data-param-type={param.type}
            onChange={(e) => set(e.target.value)}
          />
        );
    }
  })();

  const needsSentinelSelect =
    sentinels.length > 0 &&
    !['force', 'seat', 'owner', 'team', 'difficulty', 'trigger', 'bool', 'phase'].includes(param.type);

  // 「任意」不再出现在下拉里：字面值 any 统一显示为顶部「值 → 任意」组件那样的 chip，
  // 点开可切换成其它值组件，移除 chip 则回到未填状态。
  const anyLiteral = !!param.any && raw === 'any';
  const literalAny = !currentRef && anyLiteral;

  // 拾取按钮放在值槽外面：任意 chip 顶掉字面量时仍可点「拾取」选具体值；
  // 已挂值组件时不显示（此时按钮只会改到字面量，用户看不到效果）。
  const needsPickButton =
    !relaxed &&
    !currentRef &&
    ['force', 'trigger', 'terrain', 'textId', 'varId'].includes(param.type);

  return (
    <span
      className="tws-param"
      data-param-key={param.key}
      data-param-type={param.type}
      data-label={param.label}
      title={param.label}
    >
      <ValueSlot
        value={currentRef || (literalAny ? { mode: 'any' } : undefined)}
        kind={refKind || param.type}
        allowed={null}
        allowAny={!!param.any}
        allowList={allowList}
        owner={{ kind: 'node', uid: node.uid, key: param.key }}
        literal={
          <>
            <span className={isSentinel ? 'tws-disabled' : ''}>{input}</span>
            {needsSentinelSelect ? (
              <SentinelSelect
                options={sentinels}
                value={raw}
                onChange={(v) => {
                  set(v);
                  if (v) cancelPick();
                }}
              />
            ) : null}
          </>
        }
        onChange={(comp) => {
          setNodeRef(node.uid, param.key, comp);
          if (!comp && anyLiteral) set('');
        }}
      />
      {needsPickButton ? (
        <button type="button" className="tws-pick" data-pick-kind={pickKind} onClick={() => arm()}>
          拾取
        </button>
      ) : null}
    </span>
  );
}

export function isLiteralEmpty(value: unknown): boolean {
  return !ValueModel.isComponent(value) && (value === undefined || value === null || value === '');
}
