// 新触发器脚本编辑区：E 容器 + 目录驱动的组件卡片。
import { Fragment, useEffect, useState, type DragEvent } from 'react';
import { CATALOG, FREE_VALUE_OPTIONS, defOf, type CatalogParam, type CatalogNode } from '../../legacy/catalog';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import { useTriggerWorkspace, triggerRuntime } from '../workspace-store';
import { TriggerParamControl } from './TriggerParamControl';
import { AssertValueControl } from './AssertValueControl';
import { AssertCmp, AssertPathPicker } from './StatePathPicker';
import { openFreeValueConfig, createFreeValue, valueSummary } from './valueEditorBridge';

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

function GroupCard({ node }: { node: TriggerDraftNode }) {
  const def = defOf('condition', node.op);
  const moveNode = useTriggerWorkspace((s) => s.moveNode);
  const removeNode = useTriggerWorkspace((s) => s.removeNode);
  const copyNode = useTriggerWorkspace((s) => s.copyNode);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  return (
    <div
      className="tws-comp tws-group"
      data-op={node.op}
      data-node-uid={node.uid}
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
        <button type="button" className="tws-mini" title="复制组件" onClick={() => copyNode(node.uid)}>
          ⧉
        </button>
        <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
          ×
        </button>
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

function PatchControl({ node, def }: { node: TriggerDraftNode; def: CatalogNode }) {
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const patchParams = (def.params || []).filter((p) => p.patch);
  const key = node.patchKey || patchParams[0]?.key;
  const active = patchParams.find((p) => p.key === key) || patchParams[0];
  if (!active) return null;
  return (
    <span className="tws-row">
      <Select
        value={active.key}
        onChange={(v) => updateNode(node.uid, (n) => { n.patchKey = v; })}
        options={patchParams.map((p) => [p.key, p.label] as [string, string])}
      />
      <TriggerParamControl node={node} param={active} />
    </span>
  );
}

function AssertExpectedValue({ node }: { node: TriggerDraftNode }) {
  return <AssertValueControl node={node} />;
}

function VarValueControls({ node, op }: { node: TriggerDraftNode; op: 'declare' | 'change' }) {
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const modeKey = op === 'declare' ? 'init_mode' : 'param_mode';
  const mode = String(node.params[modeKey] || 'literal');
  const valueParam: CatalogParam = { key: op === 'declare' ? 'init' : 'param', type: 'int', label: '值' };
  const refParam: CatalogParam = {
    key: op === 'declare' ? 'init_ref' : 'param_ref',
    type: 'statePath',
    label: '变量',
  };
  return (
    <span className="tws-row">
      <Select
        value={mode}
        onChange={(v) => updateNode(node.uid, (n) => { n.params[modeKey] = v; })}
        options={[
          ['literal', '字面量'],
          ['gamestate', 'gamestate'],
        ]}
      />
      {mode === 'gamestate' ? (
        <TriggerParamControl node={node} param={refParam} />
      ) : (
        <TriggerParamControl node={node} param={valueParam} />
      )}
    </span>
  );
}

export function ComponentCard({ node }: { node: TriggerDraftNode }) {
  const def = defOf(node.kind, node.op);
  const removeNode = useTriggerWorkspace((s) => s.removeNode);
  const copyNode = useTriggerWorkspace((s) => s.copyNode);
  if (!def) return null;
  if (def.group) return <GroupCard node={node} />;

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
      ? !!triggerRuntime.model.findTextDefinition(node.params.text_id, node)
      : node.op === 'show_choice_text'
        ? !!triggerRuntime.model.findChoiceTextDefinition(node.params.text_id, node)
        : false;
  const textIdIndex = reuseText ? parts.indexOf('text_id') : -1;

  return (
    <div
      className="tws-comp"
      data-op={node.op}
      data-node-uid={node.uid}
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
              return <VarValueControls key={i} node={node} op={node.op} />;
            }
            if (part === 'init' || part === 'init_ref' || part === 'param' || part === 'param_ref') return null;
          }
          const param = paramOf(part);
          return param ? <TriggerParamControl key={i} node={node} param={param} /> : null;
        })}
        {reuseText ? <span className="tws-summary">（引用已有文本）</span> : null}
        <span className="tws-cid">{node.cid}</span>
        <button type="button" className="tws-mini" title="复制组件" onClick={() => copyNode(node.uid)}>
          ⧉
        </button>
        <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
          ×
        </button>
      </div>
    </div>
  );
}

function DropRow({
  target,
  children,
  label,
}: {
  target: 'cond' | 'eff' | 'free';
  children: TriggerDraftNode[];
  label: string;
}) {
  const moveNode = useTriggerWorkspace((s) => s.moveNode);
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
  const version = useTriggerWorkspace((s) => s.version);
  void version;
  const editing = useTriggerWorkspace((s) => s.editing);
  const cond = useTriggerWorkspace((s) => s.cond);
  const eff = useTriggerWorkspace((s) => s.eff);
  const free = useTriggerWorkspace((s) => s.free);
  const hint = useTriggerWorkspace((s) => s.hint);
  const hintError = useTriggerWorkspace((s) => s.hintError);
  const addNode = useTriggerWorkspace((s) => s.addNode);
  const cancelEdit = useTriggerWorkspace((s) => s.cancelEdit);
  const submit = useTriggerWorkspace((s) => s.submit);
  const setEditingMeta = useTriggerWorkspace((s) => s.setEditingMeta);
  const [kind, setKind] = useState<'condition' | 'effect' | 'value'>('condition');
  const [op, setOp] = useState(CATALOG.condition[0].op);
  const freeValues = useTriggerWorkspace((s) => s.freeValues);
  const addFreeValue = useTriggerWorkspace((s) => s.addFreeValue);
  const removeFreeValue = useTriggerWorkspace((s) => s.removeFreeValue);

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
              const index = useTriggerWorkspace.getState().freeValues.length;
              addFreeValue(comp);
              openFreeValueConfig(index);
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

        {freeValues.length ? (
          <div className="tws-free">
            <div className="tws-arm-label">游离值组件</div>
            <div className="tws-free-values">
              {freeValues.map((v, index) => {
                const label = valueSummary(v as Record<string, unknown>);
                return (
                  <span
                    key={index}
                    className="tws-free-chip"
                    draggable
                    data-free-index={index}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('application/x-trigger-free-value', String(index));
                      e.dataTransfer.setData('text/plain', `ve:${index}`);
                    }}
                    onClick={() => openFreeValueConfig(index)}
                    title="拖到参数槽使用；点击配置"
                  >
                    {label}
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
        ) : null}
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
