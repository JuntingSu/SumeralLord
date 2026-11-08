// 新触发器参数控件：按 catalog 参数类型渲染，吸附统一走 pick-rules。
import { Fragment, useMemo, useState } from 'react';
import type { CatalogParam } from '../../legacy/catalog';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import StatePaths from '../../legacy/statepaths';
import * as ValueModel from '../../legacy/trigger-value-model';
import { useEditorStore } from '../../store/editorStore';
import { TERRAIN_LABELS } from '../../core/constants';
import { resolvePickKind, type PickKind } from '../pick-rules';
import { valueComponentLabel } from '../value-label';
import { triggerRuntime, useTriggerWorkspace } from '../workspace-store';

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

function useSentinel(param: CatalogParam, value: string, set: (v: string) => void) {
  const options = useMemo(() => {
    const out: Array<[string, string]> = [];
    if (param.any) out.push(['any', '任意']);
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

function StatePathControl({
  node,
  param,
  value,
  set,
}: {
  node: TriggerDraftNode;
  param: CatalogParam;
  value: string;
  set: (v: string) => void;
}) {
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const isAssertPath = node.op === 'state_assert' && param.key === 'path';
  const parsed = StatePaths.parse(value);
  const [template, setTemplate] = useState(isAssertPath ? value : parsed?.def.template ?? '');
  const def = StatePaths.DEFS.find((d) => d.template === template) || null;

  const applyConcrete = (nextTemplate: string, args: Record<string, string>): void => {
    if (isAssertPath) {
      updateNode(node.uid, (n) => {
        n.params.path = nextTemplate;
        n.filterArgs = { ...args };
      });
      return;
    }
    set(StatePaths.fill(nextTemplate, args));
  };

  return (
    <span className="tws-path">
      <select
        className="tws-input"
        value={template}
        title={param.label}
        onChange={(e) => {
          const next = e.target.value;
          setTemplate(next);
          const nextDef = StatePaths.DEFS.find((d) => d.template === next);
          const args: Record<string, string> = {};
          for (const p of nextDef?.params || []) args[p] = '0';
          applyConcrete(next, args);
        }}
      >
        <option value="">选择变量</option>
        {StatePaths.DEFS.map((d) => (
          <option key={d.template} value={d.template}>
            {d.label}
          </option>
        ))}
      </select>
      {(def?.params || []).map((arg) => {
        const current =
          (isAssertPath
            ? (node.filterArgs?.[arg] as string | undefined)
            : parsed?.args?.[arg]) ?? '';
        const pickKind = resolvePickKind({ role: 'pathArg', key: arg });
        return (
          <Fragment key={arg}>
          <input
            className="tws-input tws-arg"
            value={String(current)}
            placeholder={arg}
            data-param-key={`${param.key}.${arg}`}
            data-param-type="pathArg"
            data-pick-kind={pickKind}
            onChange={(e) => {
              const args = { ...(isAssertPath ? node.filterArgs || {} : parsed?.args || {}) } as Record<string, string>;
              args[arg] = e.target.value;
              applyConcrete(template, args);
            }}
            onClick={() =>
              pickKind !== 'none' &&
              useTriggerWorkspace.getState().armPick(pickKind, arg, (v) => {
                const args = { ...(isAssertPath ? node.filterArgs || {} : parsed?.args || {}) } as Record<string, string>;
                args[arg] = String(v);
                applyConcrete(template, args);
              })
            }
          />
          {pickKind !== 'none' ? (
            <button
              type="button"
              className="tws-pick"
              data-pick-kind={pickKind}
              title={`从地图拾取 ${arg}`}
              onClick={() =>
                useTriggerWorkspace.getState().armPick(pickKind, arg, (v) => {
                  const args = { ...(isAssertPath ? node.filterArgs || {} : parsed?.args || {}) } as Record<string, string>;
                  args[arg] = String(v);
                  applyConcrete(template, args);
                })
              }
            >
              拾取
            </button>
          ) : null}
          </Fragment>
        );
      })}
    </span>
  );
}

export function TriggerParamControl({ node, param }: { node: TriggerDraftNode; param: CatalogParam }) {
  const map = useEditorStore((s) => s.map);
  const updateParam = useTriggerWorkspace((s) => s.updateParam);
  const openValueDialog = useTriggerWorkspace((s) => s.openValueDialog);
  const openTextDialog = useTriggerWorkspace((s) => s.openTextDialog);
  const openOrderDialog = useTriggerWorkspace((s) => s.openOrderDialog);
  const armPick = useTriggerWorkspace((s) => s.armPick);
  const takeFreeValue = useTriggerWorkspace((s) => s.takeFreeValue);
  const raw = String(node.params[param.key] ?? '');
  const set = (v: string): void => updateParam(node.uid, param.key, v);
  const { options: sentinels, isSentinel } = useSentinel(param, raw, set);
  const refKind = triggerRuntime.paramsHelper.refKindOf(node, param);
  const currentRef = node.refs?.[param.key] as Record<string, unknown> | undefined;
  const displayKind =
    currentRef && ['condition', 'list', 'assert'].includes(String(currentRef.mode))
      ? triggerRuntime.paramsHelper.refFilterType(refKind) || refKind
      : refKind;

  const placement = param.type === 'placement' ? raw.split(':')[0] : undefined;
  const pickKind = resolvePickKind({
    role: 'param',
    paramType: param.type,
    placement: placement === 'tile' ? 'tile' : placement === 'screen' ? 'screen' : undefined,
  });

  const arm = (kind: PickKind = pickKind): void => {
    if (kind === 'none') return;
    armPick(kind, param.label, (v) => set(String(v)));
  };
  const tileIndex = param.type === 'tile' ? Number(raw) : NaN;
  const tileTerrain =
    Number.isInteger(tileIndex) && raw.trim() !== ''
      ? map?.battlefield?.[tileIndex]?.[0]
      : undefined;

  const input = ((): JSX.Element => {
    switch (param.type) {
      case 'tile':
        return (
          <span className="tws-row">
            <input
              className="tws-input"
              type="text"
              value={raw}
              placeholder={param.placeholder || param.label}
              data-param-key={param.key}
              data-param-type={param.type}
              data-pick-kind={pickKind}
              title={tileTerrain !== undefined ? `地块 ${tileIndex}：${TERRAIN_LABELS[tileTerrain] || tileTerrain}` : undefined}
              onFocus={() => arm()}
              onClick={() => arm()}
              onChange={(e) => set(e.target.value)}
            />
            {tileTerrain !== undefined ? (
              <span className="tws-tile-terrain">{TERRAIN_LABELS[tileTerrain] || tileTerrain}</span>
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
            data-param-key={param.key}
            data-param-type={param.type}
            onChange={(e) => set(e.target.value)}
          />
        );
      case 'text':
        return (
          <input
            className="tws-input"
            type="text"
            value={raw}
            maxLength={param.maxLen}
            placeholder={param.placeholder || param.label}
            data-param-key={param.key}
            data-param-type={param.type}
            onChange={(e) => set(e.target.value)}
          />
        );
      case 'force':
        return (
          <span className="tws-row">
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
            <button type="button" className="tws-pick" data-pick-kind="list.force" onClick={() => arm('list.force')}>
              拾取
            </button>
          </span>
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
              ['any', '任意'],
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
          <span className="tws-row">
            <Select
              value={raw}
              onChange={set}
              options={[
                ['', '—'],
                ...(map?.triggers || []).map((t) => [t.id, t.id] as [string, string]),
                ['any', '任意'],
                ...sentinels,
              ]}
            />
            <button type="button" className="tws-pick" data-pick-kind="list.trigger" onClick={() => arm('list.trigger')}>
              拾取
            </button>
          </span>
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
            options={[...PHASES.map(([v, l]) => [v, l] as [string, string]), ['any', '任意'], ...sentinels]}
          />
        );
      case 'terrain':
        return (
          <span className="tws-row">
            <Select value={raw} onChange={set} options={TERRAIN.map(([v, l]) => [String(v), l] as [string, string])} />
            <button type="button" className="tws-pick" data-pick-kind="board.terrain" onClick={() => arm('board.terrain')}>
              拾取
            </button>
          </span>
        );
      case 'compare':
        return <Select value={raw || '='} onChange={set} options={COMPARE.map(([v, l]) => [v, l] as [string, string])} />;
      case 'tileFogMode':
        return <Select value={raw || 'fog'} onChange={set} options={FOG_MODES.map(([v, l]) => [v, l] as [string, string])} />;
      case 'position':
        return <Select value={raw} onChange={set} options={POSITIONS.map(([v, l]) => [v, l] as [string, string])} />;
      case 'placement': {
        const [mode, rest] = raw.split(':');
        return (
          <span className="tws-row">
            <Select
              value={mode || 'screen'}
              onChange={(v) => set(v === 'tile' ? `tile:0` : 'screen:top-right')}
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
                value={rest || '0'}
                data-param-key={param.key}
                data-param-type={param.type}
                data-pick-kind="board.tile"
                onFocus={() => armPick('board.tile', '绑定地块', (v) => set(`tile:${v}`))}
                onClick={() => armPick('board.tile', '绑定地块', (v) => set(`tile:${v}`))}
                onChange={(e) => set(`tile:${e.target.value}`)}
              />
            ) : (
              <Select
                value={rest || 'top-right'}
                onChange={(v) => set(`screen:${v}`)}
                options={POSITIONS.map(([v, l]) => [v, l] as [string, string])}
              />
            )}
          </span>
        );
      }
      case 'statePath':
        return <StatePathControl node={node} param={param} value={raw} set={set} />;
      case 'stateValue':
        return (
          <input
            className="tws-input"
            type="text"
            value={raw}
            data-param-key={param.key}
            data-param-type={param.type}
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
          <span className="tws-row">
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
              onChange={(e) => set(e.target.value)}
            />
            <button type="button" className="tws-pick" onClick={() => arm('list.text')}>
              拾取
            </button>
          </span>
        );
      case 'varId':
        return (
          <span className="tws-row">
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
              onChange={(e) => set(e.target.value)}
            />
            <button type="button" className="tws-pick" onClick={() => arm('list.var')}>
              拾取
            </button>
          </span>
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

  return (
    <span
      className="tws-param"
      data-param-key={param.key}
      data-param-type={param.type}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-trigger-free-value')) e.preventDefault();
      }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData('application/x-trigger-free-value');
        if (!raw) return;
        e.preventDefault();
        if (!takeFreeValue(Number(raw), node.uid, param.key)) {
          useTriggerWorkspace.getState().setHint('该值组件不能放入此参数', true);
        }
      }}
    >
      <span className="tws-label">{param.label}</span>
      {currentRef ? (
        <button
          type="button"
          className="tws-value-chip"
          data-value-mode={String(currentRef.mode)}
          data-value-kind={displayKind || ''}
          title="点击编辑值组件"
          onClick={() => openValueDialog(node.uid, param.key)}
        >
          {valueComponentLabel(currentRef, displayKind)}
        </button>
      ) : (
        <>
          <span className={isSentinel ? 'tws-disabled' : ''}>{input}</span>
          {needsSentinelSelect ? (
            <SentinelSelect
              options={sentinels}
              value={raw}
              onChange={(v) => {
                if (v) set(v);
                else set('');
              }}
            />
          ) : null}
        </>
      )}
    </span>
  );
}

export function isLiteralEmpty(value: unknown): boolean {
  return !ValueModel.isComponent(value) && (value === undefined || value === null || value === '');
}
