// 新触发器脚本编辑区：E 容器 + 目录驱动的组件卡片。
import { Fragment, useEffect, useState, type DragEvent } from 'react';
import { CATALOG, FREE_VALUE_OPTIONS, defOf, type CatalogParam, type CatalogNode } from '../../legacy/catalog';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import { useWorkspace, useWorkspaceRuntime } from '../workspace-context';
import { TriggerParamControl } from './TriggerParamControl';
import { AssertValueControl } from './AssertValueControl';
import { AssertCmp, AssertPathPicker } from './StatePathPicker';
import { ValueSlot } from './ValueSlot';
import { openFreeValueConfig, createFreeValue } from './valueEditorBridge';
import { ValueCompText } from './ValueCompText';
import { VALUE_REF_MIME, consumeValueDrag, readValueDrag } from './valueDrag';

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
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function dropIndexAt(event: DragEvent<HTMLElement>, container: HTMLElement): number {
  const items = [...container.querySelectorAll<HTMLElement>(':scope > .tws-comp')];
  for (let i = 0; i < items.length; i += 1) {
    const rect = items[i].getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) return i;
  }
  return items.length;
}

function GroupCard({ node, rootMode }: { node: TriggerDraftNode; rootMode?: boolean }) {
  const def = defOf('condition', node.op);
  const moveNode = useWorkspace((s) => s.moveNode);
  const removeNode = useWorkspace((s) => s.removeNode);
  const copyNode = useWorkspace((s) => s.copyNode);
  const errorCid = useWorkspace((s) => s.errorCid);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  return (
    <div
      className={`tws-comp tws-group${errorCid && node.cid === errorCid ? ' tws-error-card' : ''}`}
      data-op={node.op}
      data-node-uid={node.uid}
      title={errorCid && node.cid === errorCid ? '提交失败的位置' : undefined}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="tws-comp-head">
        <span
          className="tws-grip"
          draggable
          title="拖动调整位置/嵌套"
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(node.uid));
          }}
        >
          ⠿
        </span>
        <span className="tws-op">{def?.label || node.op}</span>
        <span className="tws-cid">{node.cid}</span>
        {rootMode ? null : (
          <>
            <button type="button" className="tws-mini" title="复制组件" onClick={() => copyNode(node.uid)}>
              ⧉
            </button>
            <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
              ×
            </button>
          </>
        )}
      </div>
      <div
        className="tws-children"
        data-drop="group"
        data-group-uid={node.uid}
        onDragOver={(e) => {
          e.preventDefault();
          setOverIndex(dropIndexAt(e, e.currentTarget));
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverIndex(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const uid = Number(e.dataTransfer.getData('text/plain'));
          const index = overIndex ?? node.children.length;
          setOverIndex(null);
          if (Number.isInteger(uid) && uid > 0) moveNode(uid, 'group', index, node.uid);
        }}
      >
        {node.children.map((child, index) => (
          <Fragment key={child.uid}>
            {overIndex === index ? <div className="tws-insert-line" /> : null}
            <ComponentCard node={child} />
          </Fragment>
        ))}
        {overIndex === node.children.length ? <div className="tws-insert-line" /> : null}
        {node.children.length === 0 && overIndex === null ? (
          <span className="tws-empty">拖动条件到这里</span>
        ) : null}
      </div>
    </div>
  );
}

function BranchDrop({
  parent,
  target,
  items,
  label,
}: {
  parent: TriggerDraftNode;
  target: 'ifThen' | 'ifElse';
  items: TriggerDraftNode[];
  label: string;
}) {
  const moveNode = useWorkspace((s) => s.moveNode);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  return (
    <div
      className="tws-children tws-if-branch-list"
      data-drop={target}
      data-group-uid={parent.uid}
      onDragOver={(e) => {
        e.preventDefault();
        setOverIndex(dropIndexAt(e, e.currentTarget));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverIndex(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const uid = Number(e.dataTransfer.getData('text/plain'));
        const index = overIndex ?? items.length;
        setOverIndex(null);
        if (Number.isInteger(uid) && uid > 0) moveNode(uid, target, index, parent.uid);
      }}
    >
      {items.map((child, index) => (
        <Fragment key={child.uid}>
          {overIndex === index ? <div className="tws-insert-line" /> : null}
          <ComponentCard node={child} />
        </Fragment>
      ))}
      {overIndex === items.length ? <div className="tws-insert-line" /> : null}
      {items.length === 0 && overIndex === null ? <span className="tws-empty">{label}</span> : null}
    </div>
  );
}

function IfCard({ node, rootMode }: { node: TriggerDraftNode; rootMode?: boolean }) {
  const def = defOf(node.kind, node.op);
  const addNode = useWorkspace((s) => s.addNode);
  const removeNode = useWorkspace((s) => s.removeNode);
  const copyNode = useWorkspace((s) => s.copyNode);
  const testParam = def?.params?.find((p) => p.key === 'test');
  const defaultOp = (CATALOG[node.kind] || []).find((d) => !d.group && !d.branches)?.op;
  const addBranch = (branch: 'ifThen' | 'ifElse'): void => {
    if (defaultOp) addNode(node.kind, defaultOp, branch, node.uid);
  };
  return (
    <div className="tws-comp tws-group tws-if" data-op="if" data-node-uid={node.uid}>
      <div className="tws-comp-head">
        <span
          className="tws-grip"
          draggable
          title="拖动调整位置/嵌套"
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(node.uid));
          }}
        >
          ⠿
        </span>
        <span className="tws-op">{def?.label || '条件分支'}</span>
        <span className="tws-cid">{node.cid}</span>
        {rootMode ? null : (
          <>
            <button type="button" className="tws-mini" title="复制组件" onClick={() => copyNode(node.uid)}>
              ⧉
            </button>
            <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
              ×
            </button>
          </>
        )}
      </div>
      <div className="tws-if-test">
        <span className="tws-if-label">如果</span>
        {testParam ? <TriggerParamControl node={node} param={testParam} /> : null}
      </div>
      <div className="tws-if-branches">
        <div className="tws-if-branch">
          <div className="tws-if-branch-head">
            <span>则</span>
            <button type="button" className="tws-mini" title="添加分支组件" onClick={() => addBranch('ifThen')}>
              ＋
            </button>
          </div>
          <BranchDrop
            parent={node}
            target="ifThen"
            items={node.children || []}
            label={node.kind === 'condition' ? '拖动条件到这里' : '拖动效果到这里'}
          />
        </div>
        <div className="tws-if-branch">
          <div className="tws-if-branch-head">
            <span>否则</span>
            <button type="button" className="tws-mini" title="添加分支组件" onClick={() => addBranch('ifElse')}>
              ＋
            </button>
          </div>
          <BranchDrop
            parent={node}
            target="ifElse"
            items={node.elseChildren || []}
            label={node.kind === 'condition' ? '拖动条件到这里' : '拖动效果到这里'}
          />
        </div>
      </div>
    </div>
  );
}

function PatchControl({ node, def }: { node: TriggerDraftNode; def: CatalogNode }) {
  const setPatchKey = useWorkspace((s) => s.setPatchKey);
  const patchParams = (def.params || []).filter((p) => p.patch);
  const key = node.patchKey || patchParams[0]?.key;
  const active = patchParams.find((p) => p.key === key) || patchParams[0];
  if (!active) return null;
  return (
    <span className="tws-row">
      <Select
        value={active.key}
        onChange={(v) => setPatchKey(node.uid, v)}
        options={patchParams.map((p) => [p.key, p.label] as [string, string])}
      />
      <TriggerParamControl node={node} param={active} />
    </span>
  );
}

function AssertExpectedValue({ node }: { node: TriggerDraftNode }) {
  return <AssertValueControl node={node} />;
}

/**
 * 数字变量的值：默认字面量；要读 gamestate 就把「当前值」值组件拖进来
 * （不再提供「字面量 / gamestate」下拉）。
 */
function VarValueControl({ node, op }: { node: TriggerDraftNode; op: 'declare' | 'change' }) {
  const updateParam = useWorkspace((s) => s.updateParam);
  const setNodeRef = useWorkspace((s) => s.setNodeRef);
  const valueKey = op === 'declare' ? 'init' : 'param';
  const raw = String(node.params[valueKey] ?? '');
  return (
    <span
      className="tws-param"
      data-param-key={valueKey}
      data-param-type="int"
      data-label="值"
      title="值"
    >
      <ValueSlot
        value={node.refs?.[valueKey] as Record<string, unknown> | undefined}
        kind="int"
        allowed={['state', 'variable']}
        literal={
          <input
            className="tws-input"
            type="number"
            value={raw}
            onChange={(e) => updateParam(node.uid, valueKey, e.target.value)}
          />
        }
        onChange={(comp) => setNodeRef(node.uid, valueKey, comp)}
      />
    </span>
  );
}

export function ComponentCard({ node, rootMode }: { node: TriggerDraftNode; rootMode?: boolean }) {
  const def = defOf(node.kind, node.op);
  const runtime = useWorkspaceRuntime();
  const removeNode = useWorkspace((s) => s.removeNode);
  const copyNode = useWorkspace((s) => s.copyNode);
  const errorCid = useWorkspace((s) => s.errorCid);
  if (!def) return null;
  if (def.branches) return <IfCard node={node} rootMode={rootMode} />;
  if (def.group) return <GroupCard node={node} rootMode={rootMode} />;
  const isErrorCard = !!errorCid && node.cid === errorCid;

  const params = def.params || [];
  const specialSkip = new Set<string>();
  if (node.op === 'state_assert') {
    specialSkip.add('cmp');
    specialSkip.add('value_mode');
    specialSkip.add('value');
    specialSkip.add('value_ref');
  }
  if (node.op === 'declare' || node.op === 'change') {
    specialSkip.add('init_mode');
    specialSkip.add('init_ref');
    specialSkip.add('param_mode');
    specialSkip.add('param_ref');
    specialSkip.add('init');
    specialSkip.add('param');
  }
  const patchParams = params.filter((p) => p.patch);
  if (patchParams.length) patchParams.forEach((p) => specialSkip.add(p.key));

  const parts = String(def.text || def.label).split(/\{(\w+)\}/g);
  const paramOf = (key: string): CatalogParam | undefined => params.find((p) => p.key === key);
  const reuseText =
    node.op === 'show_text'
      ? !!runtime.model.findTextDefinition(node.params.text_id, node)
      : node.op === 'show_choice_text'
        ? !!runtime.model.findChoiceTextDefinition(node.params.text_id, node)
        : false;
  const textIdIndex = reuseText ? parts.indexOf('text_id') : -1;

  return (
    <div
      className={`tws-comp${isErrorCard ? ' tws-error-card' : ''}`}
      data-op={node.op}
      data-node-uid={node.uid}
      title={isErrorCard ? '提交失败的位置' : undefined}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="tws-comp-line">
        <span
          className="tws-grip"
          draggable
          title="拖动调整位置/嵌套"
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(node.uid));
          }}
        >
          ⠿
        </span>
        {parts.map((part, i) => {
          if (reuseText && i > textIdIndex) return null;
          if (i % 2 === 0) return part ? <span key={i}>{part}</span> : null;
          if ((node.op === 'update_soldier' || node.op === 'update_force') && (part === 'patch_key' || part === 'patch_value')) {
            return part === 'patch_key' ? <PatchControl key={i} node={node} def={def} /> : null;
          }
          if (node.op === 'state_assert') {
            if (part === 'path') return <AssertPathPicker key={i} node={node} />;
            if (part === 'cmp') return <AssertCmp key={i} node={node} />;
            if (part === 'value_mode') {
              if (String(node.params.cmp) === 'changed') return null;
              return <AssertExpectedValue key={i} node={node} />;
            }
            if (part === 'value' || part === 'value_ref') return null;
          }
          if (node.op === 'declare' || node.op === 'change') {
            if (part === 'init_mode' || part === 'param_mode') {
              return <VarValueControl key={i} node={node} op={node.op} />;
            }
            if (part === 'init' || part === 'init_ref' || part === 'param' || part === 'param_ref') return null;
          }
          const param = paramOf(part);
          return param ? <TriggerParamControl key={i} node={node} param={param} /> : null;
        })}
        {reuseText ? <span className="tws-summary">（引用已有文本）</span> : null}
        <span className="tws-cid">{node.cid}</span>
        {rootMode ? null : (
          <>
            <button type="button" className="tws-mini" title="复制组件" onClick={() => copyNode(node.uid)}>
              ⧉
            </button>
            <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
              ×
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function DropRow({
  target,
  children,
  label,
}: {
  target: 'cond' | 'eff' | 'free';
  children: TriggerDraftNode[];
  label: string;
}) {
  const moveNode = useWorkspace((s) => s.moveNode);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  return (
    <div
      className="tws-drop"
      data-drop={target}
      onDragOver={(e) => {
        e.preventDefault();
        setOverIndex(dropIndexAt(e, e.currentTarget));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverIndex(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const uid = Number(e.dataTransfer.getData('text/plain'));
        const index = overIndex ?? children.length;
        setOverIndex(null);
        if (Number.isInteger(uid) && uid > 0) moveNode(uid, target, index);
      }}
    >
      {children.map((node, index) => (
        <Fragment key={node.uid}>
          {overIndex === index ? <div className="tws-insert-line" /> : null}
          <ComponentCard node={node} />
        </Fragment>
      ))}
      {overIndex === children.length ? <div className="tws-insert-line" /> : null}
      {children.length === 0 && overIndex === null ? <span className="tws-empty">{label}</span> : null}
    </div>
  );
}

export function TriggerScriptPanel() {
  const version = useWorkspace((s) => s.version);
  void version;
  const editing = useWorkspace((s) => s.editing);
  const cond = useWorkspace((s) => s.cond);
  const eff = useWorkspace((s) => s.eff);
  const free = useWorkspace((s) => s.free);
  const hint = useWorkspace((s) => s.hint);
  const hintError = useWorkspace((s) => s.hintError);
  const addNode = useWorkspace((s) => s.addNode);
  const cancelEdit = useWorkspace((s) => s.cancelEdit);
  const submit = useWorkspace((s) => s.submit);
  const setEditingMeta = useWorkspace((s) => s.setEditingMeta);
  const [kind, setKind] = useState<'condition' | 'effect' | 'value'>('condition');
  const [op, setOp] = useState(CATALOG.condition[0].op);
  const freeValues = useWorkspace((s) => s.freeValues);
  const addFreeValue = useWorkspace((s) => s.addFreeValue);
  const removeFreeValue = useWorkspace((s) => s.removeFreeValue);
  const updateFreeValue = useWorkspace((s) => s.updateFreeValue);
  const duplicateFreeValue = useWorkspace((s) => s.duplicateFreeValue);

  useEffect(() => {
    if (!editing) return;
    setKind('condition');
    setOp(CATALOG.condition[0].op);
  }, [editing?.id]);

  if (!editing) {
    return <p className="tws-hint" id="trg-empty">在右侧触发器页新建或点击「编辑」，回到这里搭建条件与效果。</p>;
  }

  const opOptions =
    kind === 'value'
      ? FREE_VALUE_OPTIONS.map((o) => [o.mode, o.label] as [string, string])
      : (CATALOG[kind] || []).map((d) => [d.op, d.label] as [string, string]);

  return (
    <div className="tws-script" data-editing={editing.id}>
      <div className="tws-editing">正在编辑「{editing.id}」</div>
      <div className="tws-toolbar">
        <select
          id="trg-kind"
          className="tws-input"
          value={kind}
          onChange={(e) => {
            const next = e.target.value as 'condition' | 'effect' | 'value';
            setKind(next);
            setOp(next === 'value' ? FREE_VALUE_OPTIONS[0].mode : CATALOG[next][0].op);
          }}
        >
          <option value="condition">条件</option>
          <option value="effect">效果</option>
          <option value="value">值</option>
        </select>
        <select id="trg-op" className="tws-input" value={op} onChange={(e) => setOp(e.target.value)}>
          {opOptions.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          id="btn-trg-add"
          className="tws-primary"
          onClick={() => {
            if (kind === 'value') {
              const comp = createFreeValue(op);
              if (!comp) return;
              // 新建后不再自动弹配置窗：游离值 chip 建好即止，点击 chip 才展开。
              addFreeValue(comp);
              return;
            }
            addNode(kind, op, kind === 'condition' ? 'cond' : 'eff');
          }}
        >
          ＋ 添加
        </button>
      </div>

      <div className="tws-scroll">
        <div className="tws-arms">
          <div className="tws-arm">
            <div className="tws-arm-label">当</div>
            <DropRow target="cond" children={cond} label="拖入条件组件" />
          </div>
          <div className="tws-arm">
            <div className="tws-arm-head">
              <span className="tws-arm-label">则</span>
              <select
                className="tws-input"
                value={editing.onceMode}
                onChange={(e) => setEditingMeta({ onceMode: e.target.value as 'once' | 'repeat' })}
              >
                <option value="once">一次性</option>
                <option value="repeat">可重复使用</option>
              </select>
              <span className="tws-delay-label">延迟</span>
              <select
                className="tws-input"
                value={editing.delay?.unit ?? ''}
                onChange={(e) =>
                  setEditingMeta({
                    delay: e.target.value
                      ? { amount: editing.delay?.amount || 1, unit: e.target.value as 'intent' | 'turn' | 'round' }
                      : null,
                  })
                }
              >
                <option value="">无延迟</option>
                <option value="intent">意图</option>
                <option value="turn">回合</option>
                <option value="round">轮次</option>
              </select>
              <input
                className="tws-input tws-num"
                type="number"
                min={1}
                value={editing.delay?.amount ?? 1}
                disabled={!editing.delay}
                onChange={(e) =>
                  setEditingMeta({
                    delay: editing.delay ? { ...editing.delay, amount: Number(e.target.value) || 1 } : null,
                  })
                }
              />
            </div>
            <DropRow target="eff" children={eff} label="拖入效果组件" />
          </div>
        </div>

        {free.length ? (
          <div className="tws-free">
            <div className="tws-arm-label">游离组件</div>
            <DropRow target="free" children={free} label="拖入组件" />
          </div>
        ) : null}

        <div className="tws-free">
          <div className="tws-arm-label">游离值组件</div>
          {/* 始终留作拖放目标：参数槽里的值组件可以直接拖回这里 */}
          <div
            className="tws-free-values"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(VALUE_REF_MIME)) e.preventDefault();
            }}
            onDrop={(e) => {
              const dragged = readValueDrag(e.nativeEvent);
              if (!dragged) return;
              e.preventDefault();
              consumeValueDrag(dragged.token);
              addFreeValue(JSON.parse(JSON.stringify(dragged.comp)) as Record<string, unknown>);
            }}
          >
            {freeValues.length ? null : (
              <span className="tws-free-empty">把参数槽里的值组件拖到这里</span>
            )}
            {freeValues.map((v, index) => {
              const comp = v as Record<string, unknown>;
              return (
                <span
                  key={index}
                  className="tws-free-chip"
                  draggable
                  data-free-index={index}
                  onDragStart={(e) => {
                    const origin = e.target as Element;
                    // 从参数框的输入控件里拖：不拖动整颗 chip
                    if (origin.closest('input, select, textarea')) {
                      e.preventDefault();
                      return;
                    }
                    // 内嵌的值组件会自己发起拖拽，别覆盖它的负载
                    const nested = origin.closest('.tws-value-chip, .tws-free-chip');
                    if (nested && nested !== e.currentTarget) return;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-trigger-free-value', String(index));
                    e.dataTransfer.setData('text/plain', `ve:${index}`);
                  }}
                  onClick={(e) => {
                    if ((e.target as Element).closest('[data-arg-box]')) return;
                    openFreeValueConfig(index);
                  }}
                  title="拖到参数槽使用；点击配置"
                >
                  <ValueCompText
                    comp={comp}
                    onArgChange={(arg, next) =>
                      updateFreeValue(index, {
                        ...comp,
                        args: { ...((comp.args as Record<string, unknown>) || {}), [arg]: next },
                      })
                    }
                  />
                  <button
                    type="button"
                    className="tws-mini"
                    title="复制值组件"
                    onClick={(e) => {
                      e.stopPropagation();
                      duplicateFreeValue(index);
                    }}
                  >
                    ⧉
                  </button>
                  <button
                    type="button"
                    className="tws-mini"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFreeValue(index);
                    }}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      </div>

      <p className={`tws-hint${hintError ? ' tws-error' : ''}`} id="trg-hint">
        {hint || `拖动 ⠿ 调整位置或嵌套；点击 ⧉ 复制、× 删除组件。`}
      </p>
      <div className="tws-footer">
        <button type="button" id="btn-trg-cancel" onClick={cancelEdit}>
          取消
        </button>
        <button type="button" id="btn-trg-submit" className="tws-primary" onClick={() => submit()}>
          提交
        </button>
      </div>
    </div>
  );
}
