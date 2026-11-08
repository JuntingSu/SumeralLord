// 条件列表值的内嵌断言：以一条完整语句展示路径、筛选参数、比较和预期值。
import { useEffect } from 'react';
import StatePaths, { type LegacyStatePathDef } from '../../legacy/statepaths';
import { useEditorStore } from '../../store/editorStore';
import { defaultPathArg, mapStateCtx } from '../helpers';
import { triggerRuntime } from '../workspace-store';
import { StateValueControl, stateValueLabel } from './StateValueControl';

type Comp = Record<string, unknown>;

const PATH_ARG_LABELS: Record<string, string> = {
  seat: '座次',
  tile: '地块',
  trigger: '触发器',
  text: '文本',
  var: '数字变量',
};

function isListArg(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return ['any', 'condition', 'ref', 'list', 'assert'].includes(String((value as Comp).mode));
}

function defaultValue(kind: string): unknown {
  if (kind === 'bool' || kind === 'textVisible') return true;
  if (kind === 'text') return '';
  if (kind === 'phase') return 'ACTION';
  if (kind === 'terrain') return 0;
  if (kind === 'difficulty') return 1;
  return 0;
}

function typeOfArg(key: string): string | null {
  return triggerRuntime.paramsHelper.refFilterType(key) || null;
}

export function AssertStatementEditor({
  comp,
  element,
  onChange,
}: {
  comp: Comp | null | undefined;
  element?: string | null;
  onChange: (comp: Comp) => void;
}) {
  const map = useEditorStore((s) => s.map);
  const ctx = mapStateCtx(map as never, triggerRuntime.model.collectTextIds, triggerRuntime.model.collectVarIds);
  const allDefs = StatePaths.DEFS.filter((d) => (d.params || []).length > 0);
  const defs = allDefs.filter(
    (d) => !element || d.params.some((p) => typeOfArg(p) === element),
  );
  const currentPath = String(comp?.path || '');
  const currentDef =
    allDefs.find((d) => d.template === currentPath) ||
    defs[0] ||
    allDefs[0] ||
    null;

  useEffect(() => {
    if (!currentDef || comp?.mode === 'assert' && comp.path) return;
    onChange({
      ...(comp || {}),
      mode: 'assert',
      path: currentDef.template,
      cmp: '=',
      value: defaultValue(currentDef.kind),
      args: makeArgs(currentDef),
    });
    // 只在首次打开/切换到一个尚未初始化的条件列表值时补全结构。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!currentDef) return <p className="tws-hint">没有可用于条件列表值的状态路径。</p>;

  const def: LegacyStatePathDef = currentDef;
  const args = (comp?.args as Record<string, unknown>) || {};
  const cmp = String(comp?.cmp || '=');
  const value = comp?.value;
  const filterKey =
    def.params.find((p) => isListArg(args[p])) ||
    def.params.find((p) => typeOfArg(p) === (element || typeOfArg(p))) ||
    def.params.find((p) => typeOfArg(p)) ||
    null;

  function makeArgs(nextDef: LegacyStatePathDef): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    let picked = false;
    for (const p of nextDef.params) {
      if (!picked && (!element || typeOfArg(p) === element)) {
        out[p] = { mode: 'any' };
        picked = true;
      } else {
        out[p] = defaultPathArg(p, ctx as never);
      }
    }
    if (!picked) out[nextDef.params[0]] = { mode: 'any' };
    return out;
  }

  const emit = (patch: Comp): void => {
    onChange({ ...(comp || {}), mode: 'assert', path: def.template, cmp, value, args, ...patch });
  };

  const setPath = (template: string): void => {
    const nextDef = allDefs.find((d) => d.template === template);
    if (!nextDef) return;
    onChange({
      ...(comp || {}),
      mode: 'assert',
      path: nextDef.template,
      cmp: '=',
      value: defaultValue(nextDef.kind),
      args: makeArgs(nextDef),
      valueRef: undefined,
    });
  };

  const setArg = (key: string, next: unknown): void => {
    emit({ args: { ...args, [key]: next } });
  };

  const setValue = (next: unknown): void => {
    emit({ value: next, valueRef: undefined });
  };

  const filterArg = filterKey ? args[filterKey] : undefined;
  const filterLabel = !filterKey
    ? ''
    : isListArg(filterArg)
      ? (filterArg as Comp).mode === 'any'
        ? '任意'
        : '列表'
      : stateValueLabel(filterKey, filterArg);
  const expectedLabel = comp?.valueRef
    ? String(comp.valueRef)
    : stateValueLabel(def.kind, value);
  const cmpOptions = def.kind === 'int'
    ? ['=', '!=', '>', '<', '>=', '<=']
    : ['=', '!='];

  const renderLiteral = (key: string, arg: unknown) => {
    const raw = arg === null || arg === undefined ? '' : String(arg);
    if (key === 'seat') {
      const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat);
      return (
        <select
          className="tws-input"
          value={raw || (seats[0] ? String(seats[0].seat) : 'player')}
          onChange={(e) => {
            const v = e.target.value;
            setArg(key, v === 'player' ? 'player' : Number(v));
          }}
        >
          {seats.map((p) => <option key={p.seat} value={p.seat}>P{p.seat}</option>)}
          <option value="player">玩家</option>
        </select>
      );
    }
    return (
      <input
        className="tws-input"
        type={key === 'tile' ? 'number' : 'text'}
        min={key === 'tile' ? 0 : undefined}
        value={raw}
        data-param-key={`assert.${key}`}
        onChange={(e) => setArg(key, key === 'tile' ? Number(e.target.value) : e.target.value)}
      />
    );
  };

  return (
    <div className="tws-assert-editor">
      <div className="tws-assert-preview">
        断言：{def.label}：{filterLabel || '?'}{filterKey ? cmp : ''}{filterKey ? expectedLabel : ''}
      </div>
      <div className="tws-assert-statement">
        <span className="tws-label">属性</span>
        <select className="tws-input" data-assert-path value={def.template} onChange={(e) => setPath(e.target.value)}>
          {defs.map((d) => <option key={d.template} value={d.template}>{d.label}</option>)}
        </select>
      </div>
      {def.params.map((p) => {
        const isFilter = p === filterKey;
        const arg = args[p];
        return (
          <div className="tws-assert-statement" key={p}>
            <span className="tws-label">{PATH_ARG_LABELS[p] || p}</span>
            {isFilter ? (
              <>
                <select
                  className="tws-input"
                  data-assert-filter-mode
                  value={isListArg(arg) ? 'list' : 'literal'}
                  onChange={(e) => setArg(p, e.target.value === 'list' ? { mode: 'any' } : defaultPathArg(p, ctx as never))}
                >
                  <option value="list">任意</option>
                  <option value="literal">固定值</option>
                </select>
                {!isListArg(arg) ? renderLiteral(p, arg) : null}
              </>
            ) : isListArg(arg) ? (
              <span className="tws-summary">值组件</span>
            ) : (
              renderLiteral(p, arg)
            )}
          </div>
        );
      })}
      <div className="tws-assert-statement">
        <span className="tws-label">比较</span>
        <select className="tws-input" data-assert-cmp value={cmp} onChange={(e) => emit({ cmp: e.target.value })}>
          {cmpOptions.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <span className="tws-label">预期值</span>
        <span data-assert-value>
          <StateValueControl kind={def.kind} value={value} nullable={!!def.nullable} onChange={setValue} />
        </span>
      </div>
    </div>
  );
}
