// 游离值组件配置：从顶部“值”类别创建后可拖入参数槽。
import { useMemo, useState } from 'react';
import StatePaths from '../../legacy/statepaths';
import { FREE_VALUE_OPTIONS } from '../../legacy/catalog';
import { triggerRuntime, useTriggerWorkspace } from '../workspace-store';
import { resolvePickKind } from '../pick-rules';

export function FreeValueDialog({ index }: { index: number }) {
  const comp = useTriggerWorkspace((s) => s.freeValues[index]) as Record<string, unknown> | undefined;
  const closeDialog = useTriggerWorkspace((s) => s.closeDialog);
  const updateFreeValue = useTriggerWorkspace((s) => s.updateFreeValue);
  const [mode, setMode] = useState(String(comp?.mode || 'state'));
  const [path, setPath] = useState(String(comp?.path || ''));
  const [args, setArgs] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries((comp?.args as Record<string, unknown>) || {}).map(([k, v]) => [k, String(v)])),
  );
  const [varId, setVarId] = useState(String(comp?.varId || ''));
  const [cid, setCid] = useState(String(comp?.cid || ''));
  const [listText, setListText] = useState(
    Array.isArray(comp?.items) ? comp.items.map(String).join(', ') : '0',
  );
  const [assertPath, setAssertPath] = useState(String(comp?.path || ''));
  const def = StatePaths.DEFS.find((d) => d.template === path);
  const vars = [...triggerRuntime.model.collectVarIds()];
  const conditions = useMemo(() => triggerRuntime.build.conditionCandidates('tile'), []);

  const save = (): void => {
    let next: Record<string, unknown> = { mode };
    if (mode === 'state' || mode === 'before') {
      if (!path) return;
      next = { mode, path, args: { ...args } };
    } else if (mode === 'variable') {
      if (!varId) return;
      next = { mode, varId };
    } else if (mode === 'condition') {
      if (!cid) return;
      next = { mode, cid };
    } else if (mode === 'list') {
      next = {
        mode,
        items: listText
          .split(/[,，\s]+/)
          .filter(Boolean)
          .map((v) => Number(v)),
      };
    } else if (mode === 'assert') {
      if (!assertPath) return;
      const tpl = StatePaths.DEFS.find((d) => d.template === assertPath);
      if (!tpl) return;
      const nextArgs: Record<string, unknown> = {};
      let picked = false;
      for (const p of tpl.params) {
        if (!picked) {
          nextArgs[p] = { mode: 'any' };
          picked = true;
        } else nextArgs[p] = args[p] ?? '0';
      }
      next = { mode, path: tpl.template, cmp: '=', value: 0, args: nextArgs };
    }
    updateFreeValue(index, next);
    closeDialog();
  };

  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>游离值组件</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>×</button>
        </div>
        <div className="tws-dialog-body">
          <label className="tws-field">
            <span>来源</span>
            <select className="tws-input" value={mode} onChange={(e) => setMode(e.target.value)}>
              {FREE_VALUE_OPTIONS.map((o) => (
                <option key={o.mode} value={o.mode}>{o.label}</option>
              ))}
            </select>
          </label>
          {(mode === 'state' || mode === 'before') && (
            <>
              <label className="tws-field">
                <span>变量</span>
                <select className="tws-input" value={path} onChange={(e) => { setPath(e.target.value); setArgs({}); }}>
                  <option value="">选择变量</option>
                  {StatePaths.DEFS.map((d) => (
                    <option key={d.template} value={d.template}>{d.label}</option>
                  ))}
                </select>
              </label>
              {(def?.params || []).map((p) => {
                const pickKind = resolvePickKind({ role: 'pathArg', key: p });
                return (
                  <label className="tws-field" key={p}>
                    <span>{p}</span>
                    <div className="tws-row">
                      <input
                        className="tws-input"
                        value={args[p] ?? '0'}
                        data-param-key={`freeArg.${p}`}
                        data-pick-kind={pickKind}
                        onChange={(e) => setArgs((a) => ({ ...a, [p]: e.target.value }))}
                      />
                      {pickKind !== 'none' ? (
                        <button
                          type="button"
                          className="tws-pick"
                          data-pick-kind={pickKind}
                          onClick={() =>
                            useTriggerWorkspace.getState().armPick(pickKind, p, (v) => {
                              setArgs((a) => ({ ...a, [p]: String(v) }));
                              useTriggerWorkspace.getState().cancelPick();
                            })
                          }
                        >
                          拾取
                        </button>
                      ) : null}
                    </div>
                  </label>
                );
              })}
            </>
          )}
          {mode === 'variable' && (
            <label className="tws-field">
              <span>数字变量</span>
              <select className="tws-input" value={varId} onChange={(e) => setVarId(e.target.value)}>
                <option value="">选择变量</option>
                {vars.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
          )}
          {mode === 'condition' && (
            <label className="tws-field">
              <span>引用条件</span>
              <select className="tws-input" value={cid} onChange={(e) => setCid(e.target.value)}>
                <option value="">选择条件</option>
                {conditions.map((c: any) => <option key={c.cid} value={c.cid}>{c.cid} · {c.op}</option>)}
              </select>
            </label>
          )}
          {mode === 'list' && (
            <label className="tws-field">
              <span>列表项</span>
              <input className="tws-input" value={listText} onChange={(e) => setListText(e.target.value)} placeholder="1, 2, 3" />
            </label>
          )}
          {mode === 'assert' && (
            <label className="tws-field">
              <span>条件列表</span>
              <select className="tws-input" value={assertPath} onChange={(e) => setAssertPath(e.target.value)}>
                <option value="">选择模板</option>
                {StatePaths.DEFS.filter((d) => d.params.length > 0).map((d) => (
                  <option key={d.template} value={d.template}>{d.label}</option>
                ))}
              </select>
            </label>
          )}
          {mode === 'any' && <p className="tws-hint">任意（无约束）</p>}
        </div>
        <div className="tws-dialog-foot">
          <button type="button" className="tws-mini" onClick={() => { updateFreeValue(index, { mode: 'any' }); closeDialog(); }}>
            设为任意
          </button>
          <button type="button" className="tws-primary" onClick={save}>确定</button>
        </div>
      </div>
    </div>
  );
}
