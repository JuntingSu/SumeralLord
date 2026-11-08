// 新触发器对话框：值组件、文本、行动顺序、文本/变量选择。
import { useEffect, useMemo, useState } from 'react';
import { defOf } from '../../legacy/catalog';
import StatePaths from '../../legacy/statepaths';
import * as ValueModel from '../../legacy/trigger-value-model';
import { useEditorStore } from '../../store/editorStore';
import { defaultPathArg, mapStateCtx } from '../helpers';
import { resolvePickKind } from '../pick-rules';
import { FreeValueDialog } from './FreeValueDialog';
import {
  getDraftNode,
  triggerRuntime,
  useTriggerWorkspace,
} from '../workspace-store';

const VALUE_MODES = [
  ['state', '当前值'],
  ['before', '前态值'],
  ['variable', '变量'],
  ['condition', '引用值'],
  ['list', '列表值'],
  ['assert', '条件列表值'],
  ['any', '任意'],
] as const;

function valueEditorData() {
  const map = useEditorStore.getState().map;
  const model = triggerRuntime.model;
  const ctx = mapStateCtx(map as never, model.collectTextIds, model.collectVarIds);
  return {
    statePathDefs: () => StatePaths.DEFS,
    stateKindOk: (stateKind: string, targetKind: string) => {
      const target = triggerRuntime.paramsHelper.isListRefKind(targetKind)
        ? triggerRuntime.paramsHelper.refFilterType(targetKind)
        : targetKind;
      return target ? triggerRuntime.paramsHelper.refStateKindOk(stateKind, target) : false;
    },
    filterType: (k: string) => triggerRuntime.paramsHelper.refFilterType(k),
    isListKind: (k: string) => triggerRuntime.paramsHelper.isListRefKind(k),
    conditionCandidates: (type: string) => triggerRuntime.build.conditionCandidates(type),
    conditionTypeOf: (cid: string) => {
      const node = triggerRuntime.build.collectEditorConditions().find((n: any) => n.cid === cid);
      return node ? triggerRuntime.build.editorConditionFilterType(node) : null;
    },
    vars: () => [...model.collectVarIds()],
    defaultArg: (k: string) => defaultPathArg(k, ctx),
  };
}

function ValueEditorDialog({ uid, keyName, special = false, specialKind }: { uid: number; keyName: string; special?: boolean; specialKind?: string }) {
  const node = getDraftNode(uid);
  const closeDialog = useTriggerWorkspace((s) => s.closeDialog);
  const setNodeRef = useTriggerWorkspace((s) => s.setNodeRef);
  const setSpecialValue = useTriggerWorkspace((s) => s.setSpecialValue);
  const setHint = useTriggerWorkspace((s) => s.setHint);
  const actualParam = useMemo(
    () =>
      special
        ? { key: keyName, type: 'stateValue', label: '预期值' }
        : node
          ? defOf(node.kind, node.op)?.params?.find((p) => p.key === keyName) || null
          : null,
    [node, keyName, special],
  );
  const [mode, setMode] = useState<string>('state');
  const [path, setPath] = useState('');
  const [args, setArgs] = useState<Record<string, string>>({});
  const [varId, setVarId] = useState('');
  const [cid, setCid] = useState('');
  const [listText, setListText] = useState('0');
  const [assertTemplate, setAssertTemplate] = useState('');
  const [assertKey, setAssertKey] = useState('');

  useEffect(() => {
    if (!node || !actualParam) return;
    const kind = special ? specialKind : triggerRuntime.paramsHelper.refKindOf(node, actualParam);
    if (!kind) return;
    const comp = ((special ? node.specialValues?.[keyName] : node.refs?.[keyName]) || null) as Record<string, unknown> | null;
    if (comp) {
      setMode(String(comp.mode || 'state'));
      setPath(String(comp.path || ''));
      setArgs(Object.fromEntries(Object.entries(comp.args || {}).map(([k, v]) => [k, String(v)])));
      setVarId(String(comp.varId || ''));
      setCid(String(comp.cid || ''));
      setListText(Array.isArray(comp.items) ? comp.items.map(String).join(', ') : '0');
      setAssertTemplate(String(comp.path || ''));
    }
  }, [node, keyName, actualParam, special, specialKind]);

  if (!node || !actualParam) return null;
  const kind = special ? specialKind : triggerRuntime.paramsHelper.refKindOf(node, actualParam);
  if (!kind) return null;
  const data = valueEditorData();
  const filter = triggerRuntime.paramsHelper.refFilterType(kind);
  const targetKind = triggerRuntime.paramsHelper.isListRefKind(kind)
    ? triggerRuntime.paramsHelper.refFilterType(kind) || kind
    : kind;
  const defs = StatePaths.DEFS.filter((d) => triggerRuntime.paramsHelper.refStateKindOk(d.kind, targetKind));
  const currentDef = StatePaths.DEFS.find((d) => d.template === path);
  const variables = [...triggerRuntime.model.collectVarIds()];
  const conditions = triggerRuntime.build.conditionCandidates(filter || '');
  const assertDef = StatePaths.DEFS.find((d) => d.template === assertTemplate);
  const assertFilterKey =
    assertKey ||
    assertDef?.params.find((p) => triggerRuntime.paramsHelper.refFilterType(p) === filter) ||
    assertDef?.params[0] ||
    '';

  const save = (): void => {
    let comp: Record<string, unknown> | null = null;
    if (mode === 'state' || mode === 'before') {
      if (!path) return setHint('请选择变量', true);
      comp = { mode, path, args: { ...args } };
    } else if (mode === 'variable') {
      if (!varId) return setHint('请选择变量', true);
      comp = { mode: 'variable', varId };
    } else if (mode === 'condition') {
      if (!cid) return setHint('请选择引用条件', true);
      comp = { mode: 'condition', cid };
    } else if (mode === 'list') {
      const items = listText
        .split(/[,，\s]+/)
        .filter(Boolean)
        .map((v) => (filter === 'tile' || filter === 'seat' || filter === 'int' ? Number(v) : v));
      comp = { mode: 'list', items };
    } else if (mode === 'assert') {
      if (!assertTemplate) return setHint('请选择条件列表', true);
      const tpl = StatePaths.DEFS.find((d) => d.template === assertTemplate);
      if (!tpl) return;
      const nextArgs: Record<string, unknown> = {};
      for (const p of tpl.params) nextArgs[p] = p === assertFilterKey ? { mode: 'any' } : args[p] ?? '0';
      comp = { mode: 'assert', path: tpl.template, cmp: '=', value: 0, args: nextArgs };
    } else if (mode === 'any') {
      comp = { mode: 'any' };
    }
    if (comp && !ValueModel.canUse(comp, kind, { depth: 0, allowAny: actualParam.any, allowList: true, allowed: null }, data)) {
      setHint('该值组件与该参数类型不兼容', true);
      return;
    }
    if (special) setSpecialValue(uid, keyName, comp || undefined);
    else setNodeRef(uid, keyName, comp || undefined);
    closeDialog();
  };

  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>值组件 · {actualParam.label}</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>
            ×
          </button>
        </div>
        <div className="tws-dialog-body">
          <label className="tws-field">
            <span>来源</span>
            <select className="tws-input" value={mode} onChange={(e) => setMode(e.target.value)}>
              {VALUE_MODES.map(([v, l]) => (
                <option key={v} value={v} disabled={special ? !['state', 'before', 'variable'].includes(v) : !ValueModel.availableTypes(kind, { depth: 0, allowAny: actualParam.any, allowList: true }, data).includes(v)}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {(mode === 'state' || mode === 'before') && (
            <>
              <label className="tws-field">
                <span>变量</span>
                <select className="tws-input" value={path} onChange={(e) => { setPath(e.target.value); setArgs({}); }}>
                  <option value="">选择变量</option>
                  {defs.map((d) => (
                    <option key={d.template} value={d.template}>{d.label}</option>
                  ))}
                </select>
              </label>
              {(currentDef?.params || []).map((p) => {
                const pickKind = resolvePickKind({ role: 'pathArg', key: p });
                return (
                  <label className="tws-field" key={p}>
                    <span>{p}</span>
                    <div className="tws-row">
                      <input
                        className="tws-input"
                        value={args[p] ?? ''}
                        data-param-key={`valueArg.${p}`}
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
                {variables.map((v) => <option key={v} value={v}>{v}</option>)}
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
            <>
              <label className="tws-field">
                <span>条件列表</span>
                <select className="tws-input" value={assertTemplate} onChange={(e) => { setAssertTemplate(e.target.value); setAssertKey(''); }}>
                  <option value="">选择模板</option>
                  {StatePaths.DEFS.filter((d) => d.params.length > 0).map((d) => (
                    <option key={d.template} value={d.template}>{d.label}</option>
                  ))}
                </select>
              </label>
              <label className="tws-field">
                <span>筛选参数</span>
                <select className="tws-input" value={assertFilterKey} onChange={(e) => setAssertKey(e.target.value)}>
                  {(assertDef?.params || []).map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </>
          )}
          {mode === 'any' && <p className="tws-hint">任意（无约束）</p>}
        </div>
        <div className="tws-dialog-foot">
          <button type="button" className="tws-mini" onClick={() => { if (special) setSpecialValue(uid, keyName, undefined); else setNodeRef(uid, keyName, undefined); closeDialog(); }}>
            清除
          </button>
          <button type="button" className="tws-primary" onClick={save}>确定</button>
        </div>
      </div>
    </div>
  );
}

function TextEditorDialog({ uid, keyName }: { uid: number; keyName: string }) {
  const node = getDraftNode(uid);
  const closeDialog = useTriggerWorkspace((s) => s.closeDialog);
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const setHint = useTriggerWorkspace((s) => s.setHint);
  const map = useEditorStore((s) => s.map);
  const [text, setText] = useState(String(node?.params?.[keyName] ?? ''));
  const [options, setOptions] = useState<string[]>(node?.choiceOptions || ['']);
  const [varTemplate, setVarTemplate] = useState('');
  const [varArgs, setVarArgs] = useState<Record<string, string>>({});
  if (!node) return null;
  const isChoice = node.op === 'show_choice_text';
  const varDef = StatePaths.DEFS.find((d) => d.template === varTemplate) || null;
  const argCtx = mapStateCtx(map as never, triggerRuntime.model.collectTextIds, triggerRuntime.model.collectVarIds);

  const insertVar = (): void => {
    if (!varDef) return setHint('请选择要插入的变量', true);
    const missing = (varDef.params || []).find((p) => !String(varArgs[p] ?? '').trim());
    if (missing) return setHint(`请填写变量参数「${missing}」`, true);
    const filled = StatePaths.fill(varDef.template, varArgs as Record<string, string>);
    setText((t) => `${t}{${filled}}`);
    setVarTemplate('');
    setVarArgs({});
  };

  const save = (): void => {
    if (text.length > 4000) return setHint('文本不能超过 4000 个字符', true);
    if (isChoice) {
      const cleaned = options.map((o) => o.trim());
      if (!cleaned.length || cleaned.some((o) => !o)) return setHint('选项内容不能为空', true);
      if (cleaned.some((o) => o.length > 4000)) return setHint('单个选项不能超过 4000 个字符', true);
      updateNode(uid, (n) => { n.choiceOptions = cleaned; });
    }
    const ctx = mapStateCtx(map as never, triggerRuntime.model.collectTextIds, triggerRuntime.model.collectVarIds);
    if (!StatePaths.validateText(text, ctx as never)) {
      setHint('文本包含未知的 gamestate 变量', true);
      return;
    }
    updateNode(uid, (n) => { n.params[keyName] = text; });
    closeDialog();
  };

  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>文本编辑器</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>×</button>
        </div>
        <div className="tws-dialog-body">
          <textarea className="tws-textarea" rows={7} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="tws-field">
            <span>插入变量</span>
            <div className="tws-row">
              <select
                className="tws-input"
                value={varTemplate}
                onChange={(e) => {
                  const next = e.target.value;
                  setVarTemplate(next);
                  const d = StatePaths.DEFS.find((x) => x.template === next);
                  const nextArgs: Record<string, string> = {};
                  for (const p of d?.params || []) nextArgs[p] = defaultPathArg(p, argCtx as never);
                  setVarArgs(nextArgs);
                }}
              >
                <option value="">选择 gamestate 变量</option>
                {StatePaths.DEFS.map((d) => <option key={d.template} value={d.template}>{d.label}</option>)}
              </select>
              <button type="button" className="tws-primary" onClick={insertVar}>插入</button>
            </div>
            {(varDef?.params || []).map((p) => {
              const pickKind = resolvePickKind({ role: 'pathArg', key: p });
              return (
                <div className="tws-row" key={p}>
                  <span className="tws-label">{p}</span>
                  <input
                    className="tws-input"
                    value={varArgs[p] ?? ''}
                    data-param-key={`textArg.${p}`}
                    data-pick-kind={pickKind}
                    onChange={(e) => setVarArgs((a) => ({ ...a, [p]: e.target.value }))}
                  />
                  {pickKind !== 'none' ? (
                    <button
                      type="button"
                      className="tws-pick"
                      data-pick-kind={pickKind}
                      onClick={() =>
                        useTriggerWorkspace.getState().armPick(pickKind, p, (v) => {
                          setVarArgs((a) => ({ ...a, [p]: String(v) }));
                          useTriggerWorkspace.getState().cancelPick();
                        })
                      }
                    >
                      拾取
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
          {isChoice && (
            <div className="tws-field tws-choice-editor">
              <span>选项</span>
              {options.map((o, i) => (
                <div key={i} className="tws-row">
                  <input className="tws-input" value={o} onChange={(e) => setOptions((list) => list.map((x, j) => (j === i ? e.target.value : x)))} />
                  {i > 0 ? <button type="button" className="tws-mini" onClick={() => setOptions((list) => list.filter((_, j) => j !== i))}>×</button> : null}
                </div>
              ))}
              <button type="button" className="tws-mini" onClick={() => setOptions((list) => [...list, ''])}>＋ 添加选项</button>
            </div>
          )}
        </div>
        <div className="tws-dialog-foot">
          <button type="button" className="tws-mini" onClick={closeDialog}>取消</button>
          <button type="button" className="tws-primary" onClick={save}>提交</button>
        </div>
      </div>
    </div>
  );
}

function OrderEditorDialog({ uid, keyName }: { uid: number; keyName: string }) {
  const node = getDraftNode(uid);
  const map = useEditorStore((s) => s.map);
  const closeDialog = useTriggerWorkspace((s) => s.closeDialog);
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat).map((p) => p.seat);
  const initial = String(node?.params?.[keyName] ?? '')
    .split(/[,，\s]+/)
    .map(Number)
    .filter((n) => seats.includes(n));
  const [order, setOrder] = useState<number[]>(initial.length === seats.length ? initial : seats);
  if (!node) return null;
  const move = (index: number, delta: number): void => {
    const next = [...order];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setOrder(next);
  };
  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>设置行动顺序</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>×</button>
        </div>
        <div className="tws-dialog-body">
          {order.map((seat, index) => (
            <div key={seat} className="tws-row">
              <span>{index + 1}. P{seat}</span>
              <button type="button" className="tws-mini" onClick={() => move(index, -1)}>↑</button>
              <button type="button" className="tws-mini" onClick={() => move(index, 1)}>↓</button>
            </div>
          ))}
        </div>
        <div className="tws-dialog-foot">
          <button type="button" className="tws-mini" onClick={closeDialog}>取消</button>
          <button
            type="button"
            className="tws-primary"
            onClick={() => {
              updateNode(uid, (n) => { n.params[keyName] = order.join(', '); });
              closeDialog();
            }}
          >
            提交
          </button>
        </div>
      </div>
    </div>
  );
}

function PickTextDialog({ title, items }: { title: string; items: Array<{ id: string; label: string }> }) {
  const closeDialog = useTriggerWorkspace((s) => s.closeDialog);
  const pickText = useTriggerWorkspace((s) => s.pickText);
  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>{title}</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>×</button>
        </div>
        <div className="tws-dialog-body">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="tws-pick-item"
              onClick={() => pickText(item.id)}
            >
              <span>{item.id}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TriggerDialogs() {
  const dialog = useTriggerWorkspace((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.type === 'value') return <ValueEditorDialog uid={dialog.uid} keyName={dialog.key} special={dialog.special} specialKind={dialog.specialKind} />;
  if (dialog.type === 'text') return <TextEditorDialog uid={dialog.uid} keyName={dialog.key} />;
  if (dialog.type === 'order') return <OrderEditorDialog uid={dialog.uid} keyName={dialog.key} />;
  if (dialog.type === 'pickText') return <PickTextDialog title={dialog.title} items={dialog.items} />;
  if (dialog.type === 'freeValue') return <FreeValueDialog index={dialog.index} />;
  return null;
}
