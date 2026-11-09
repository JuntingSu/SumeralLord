// 新触发器对话框：文本、行动顺序、文本/变量选择。值组件配置复用 legacy openConfig。
import { useRef, useState } from 'react';
import StatePaths from '../../legacy/statepaths';
import { defaultPathArg, mapStateCtx, relaxedStateCtx } from '../helpers';
import { resolvePickKind } from '../pick-rules';
import type { LegacyStatePathDef } from '../../legacy/statepaths';
import {
  PATH_CATEGORY_LABELS,
  PATH_CATEGORY_ORDER,
  pathCategoriesOf,
  pathShortLabel,
} from './valueEditorBridge';
import {
  useRelaxedWorkspace,
  useWorkspace,
  useWorkspaceMap,
  useWorkspaceRuntime,
  useWorkspaceStore,
} from '../workspace-context';

const TEXT_ARG_LABELS: Record<string, string> = {
  seat: '座次',
  tile: '地块',
  trigger: '触发器',
  text: '文本',
  var: '数字变量',
};

function TextEditorDialog({ uid, keyName }: { uid: number; keyName: string }) {
  const store = useWorkspaceStore();
  const runtime = useWorkspaceRuntime();
  const map = useWorkspaceMap();
  const relaxed = useRelaxedWorkspace();
  const node = runtime.model.findEntry(uid)?.node ?? null;
  const closeDialog = useWorkspace((s) => s.closeDialog);
  const updateNode = useWorkspace((s) => s.updateNode);
  const setHint = useWorkspace((s) => s.setHint);
  const initial = (() => {
    const raw = String(node?.params?.[keyName] ?? '');
    const token = /\{[^{}]*gamestate[^{}]*\}/.exec(raw);
    if (!token) return null;
    const parsed = StatePaths.parse(token[0].slice(1, -1));
    return parsed ? { template: parsed.def.template, args: parsed.args as Record<string, string> } : null;
  })();
  const [text, setText] = useState(String(node?.params?.[keyName] ?? ''));
  const [options, setOptions] = useState<string[]>(node?.choiceOptions || ['']);
  const [varTemplate, setVarTemplate] = useState(initial?.template || '');
  const [varArgs, setVarArgs] = useState<Record<string, string>>(initial?.args || {});
  const [varCategory, setVarCategory] = useState('');
  const textRef = useRef<HTMLTextAreaElement>(null);
  const optionRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lastTarget = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  if (!node) return null;
  const isChoice = node.op === 'show_choice_text';
  const varDef = StatePaths.DEFS.find((d) => d.template === varTemplate) || null;
  const argCtx = mapStateCtx(
    map as never,
    runtime.model.collectTextIds,
    runtime.model.collectVarIds,
  );
  // 和断言控件一致的三级结构：对象（分类）→ 属性（具体路径）→ 参数
  const categories = PATH_CATEGORY_ORDER.map((key) => ({
    key,
    defs: StatePaths.DEFS.filter((d) => pathCategoriesOf(d).includes(key)),
  })).filter((c) => c.defs.length);
  const currentCategory =
    varCategory ||
    (varDef ? pathCategoriesOf(varDef).find((k) => categories.some((c) => c.key === k)) : undefined) ||
    categories[0]?.key ||
    '';
  const cat = categories.find((c) => c.key === currentCategory) || null;
  const pickTemplate = (def: LegacyStatePathDef): void => {
    setVarTemplate(def.template);
    const nextArgs: Record<string, string> = {};
    for (const p of def.params || []) nextArgs[p] = defaultPathArg(p, argCtx as never);
    setVarArgs(nextArgs);
  };

  const rememberTarget = (el: HTMLTextAreaElement | HTMLInputElement | null): void => {
    if (el) lastTarget.current = el;
  };

  const insertVar = (): void => {
    if (!varDef) return setHint('请选择要插入的变量', true);
    const missing = (varDef.params || []).find((p) => !String(varArgs[p] ?? '').trim());
    if (missing) return setHint(`请填写变量参数「${missing}」`, true);
    const filled = StatePaths.fill(varDef.template, varArgs as Record<string, string>);
    const token = `{${filled}}`;
    const target = lastTarget.current || textRef.current;
    if (target === textRef.current && textRef.current) {
      const el = textRef.current;
      const start = el.selectionStart ?? text.length;
      const end = el.selectionEnd ?? start;
      setText(text.slice(0, start) + token + text.slice(end));
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else if (target) {
      const input = target as HTMLInputElement;
      const index = optionRefs.current.indexOf(input);
      if (index >= 0) {
        const value = input.value;
        const start = input.selectionStart ?? value.length;
        const end = input.selectionEnd ?? start;
        const next = value.slice(0, start) + token + value.slice(end);
        setOptions((list) => list.map((x, j) => (j === index ? next : x)));
        requestAnimationFrame(() => {
          input.focus();
          input.setSelectionRange(start + token.length, start + token.length);
        });
      } else {
        setText((t) => `${t}${token}`);
      }
    } else {
      setText((t) => `${t}${token}`);
    }
    setVarTemplate('');
    setVarArgs({});
  };

  const save = (): void => {
    if (text.length > 4000) return setHint('文本不能超过 4000 个字符', true);
    const ctx = relaxed
      ? relaxedStateCtx()
      : mapStateCtx(map as never, runtime.model.collectTextIds, runtime.model.collectVarIds);
    if (!StatePaths.validateText(text, ctx as never)) {
      setHint('文本包含未知的 gamestate 变量', true);
      return;
    }
    let cleaned: string[] | null = null;
    if (isChoice) {
      cleaned = options.map((o) => o.trim());
      if (!cleaned.length || cleaned.some((o) => !o)) return setHint('选项内容不能为空', true);
      if (cleaned.some((o) => o.length > 4000)) return setHint('单个选项不能超过 4000 个字符', true);
      for (const option of cleaned) {
        if (!StatePaths.validateText(option, ctx as never)) {
          setHint('选项包含未知的 gamestate 变量', true);
          return;
        }
      }
    }
    updateNode(uid, (n) => {
      if (cleaned) n.choiceOptions = cleaned;
      n.params[keyName] = text;
    });
    closeDialog();
  };

  return (
    <div className="tws-overlay" onClick={closeDialog}>
      <div className="tws-dialog tws-text-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tws-dialog-head">
          <strong>文本编辑器</strong>
          <button type="button" className="tws-mini" onClick={closeDialog}>×</button>
        </div>
        <div className="tws-dialog-body">
          <textarea
            ref={textRef}
            className="tws-textarea"
            rows={7}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => rememberTarget(textRef.current)}
            onClick={() => rememberTarget(textRef.current)}
            onSelect={() => rememberTarget(textRef.current)}
            onKeyUp={() => rememberTarget(textRef.current)}
          />
          <div className="tws-field tws-text-insert">
            <span>插入变量</span>
            <div className="tws-row">
              <select
                className="tws-input"
                value={currentCategory}
                onChange={(e) => {
                  const key = e.target.value;
                  setVarCategory(key);
                  const first = categories.find((c) => c.key === key)?.defs[0];
                  if (first) pickTemplate(first);
                }}
              >
                {categories.map((c) => (
                  <option key={c.key} value={c.key}>{PATH_CATEGORY_LABELS[c.key] || c.key}</option>
                ))}
              </select>
              <select
                className="tws-input"
                value={varTemplate}
                onChange={(e) => {
                  const def = (cat?.defs || []).find((d) => d.template === e.target.value);
                  if (def) pickTemplate(def);
                }}
              >
                {!cat || !cat.defs.some((d) => d.template === varTemplate) ? <option value="">选择属性</option> : null}
                {(cat?.defs || []).map((d) => (
                  <option key={d.template} value={d.template}>{pathShortLabel(d, cat?.key || '')}</option>
                ))}
              </select>
              <button type="button" className="tws-primary" onClick={insertVar}>插入</button>
            </div>
            {(varDef?.params || []).map((p) => {
              const pickKind = resolvePickKind({ role: 'pathArg', key: p });
              return (
                <div className="tws-row" key={p}>
                  <span className="tws-label">{TEXT_ARG_LABELS[p] || p}</span>
                  <input
                    className="tws-input tws-arg-text"
                    value={varArgs[p] ?? ''}
                    data-param-key={`textArg.${p}`}
                    data-pick-kind={pickKind}
                    onChange={(e) => setVarArgs((a) => ({ ...a, [p]: e.target.value }))}
                  />
                  {!relaxed && pickKind !== 'none' ? (
                    <button
                      type="button"
                      className="tws-pick"
                      data-pick-kind={pickKind}
                      onClick={() =>
                        store.getState().armPick(pickKind, p, (v) => {
                          setVarArgs((a) => ({ ...a, [p]: String(v) }));
                          store.getState().cancelPick();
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
                  <input
                    ref={(el) => {
                      optionRefs.current[i] = el;
                    }}
                    className="tws-input"
                    value={o}
                    onFocus={(e) => rememberTarget(e.currentTarget)}
                    onClick={(e) => rememberTarget(e.currentTarget)}
                    onSelect={(e) => rememberTarget(e.currentTarget)}
                    onKeyUp={(e) => rememberTarget(e.currentTarget)}
                    onChange={(e) => setOptions((list) => list.map((x, j) => (j === i ? e.target.value : x)))}
                  />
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
  const runtime = useWorkspaceRuntime();
  const map = useWorkspaceMap();
  const node = runtime.model.findEntry(uid)?.node ?? null;
  const closeDialog = useWorkspace((s) => s.closeDialog);
  const updateNode = useWorkspace((s) => s.updateNode);
  const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat).map((p) => p.seat);
  const initial = String(node?.params?.[keyName] ?? '')
    .split(/[,，\s]+/)
    .map(Number)
    .filter((n) => seats.includes(n));
  const [order, setOrder] = useState<number[]>(initial.length === seats.length ? initial : seats);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  if (!node) return null;
  const move = (index: number, delta: number): void => {
    const next = [...order];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setOrder(next);
  };
  const reorder = (from: number, to: number): void => {
    if (from === to) return;
    const next = [...order];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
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
            <div
              key={seat}
              className={`tws-order-row${dragIndex === index ? ' dragging' : ''}`}
              draggable
              onDragStart={(e) => {
                setDragIndex(index);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(index));
              }}
              onDragEnd={() => setDragIndex(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = Number(e.dataTransfer.getData('text/plain'));
                if (Number.isInteger(from)) reorder(from, index);
                setDragIndex(null);
              }}
            >
              <span className="tws-order-grip">⠿</span>
              <span className="tws-order-name">{index + 1}. P{seat}</span>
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
  const closeDialog = useWorkspace((s) => s.closeDialog);
  const pickText = useWorkspace((s) => s.pickText);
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
  const dialog = useWorkspace((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.type === 'text') return <TextEditorDialog uid={dialog.uid} keyName={dialog.key} />;
  if (dialog.type === 'order') return <OrderEditorDialog uid={dialog.uid} keyName={dialog.key} />;
  if (dialog.type === 'pickText') return <PickTextDialog title={dialog.title} items={dialog.items} />;
  return null;
}
