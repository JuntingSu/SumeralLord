// 新触发器脚本编辑区：E 容器 + 目录驱动的组件卡片。
import { useState } from 'react';
import { CATALOG, FREE_VALUE_OPTIONS, defOf, type CatalogParam, type CatalogNode } from '../../legacy/catalog';
import StatePaths from '../../legacy/statepaths';
import { valueComponentLabel } from '../value-label';
import { resolvePickKind } from '../pick-rules';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import { useTriggerWorkspace, triggerRuntime } from '../workspace-store';
import { TriggerParamControl } from './TriggerParamControl';
import { StateValueControl } from './StateValueControl';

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

function GroupCard({ node }: { node: TriggerDraftNode }) {
  const def = defOf('condition', node.op);
  const moveNode = useTriggerWorkspace((s) => s.moveNode);
  const removeNode = useTriggerWorkspace((s) => s.removeNode);
  const setCtxMenu = useTriggerWorkspace((s) => s.setCtxMenu);
  return (
    <div className="tws-comp tws-group" data-op={node.op} data-node-uid={node.uid}>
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
        <button type="button" className="tws-mini" title="删除组件" onClick={() => removeNode(node.uid)}>
          ×
        </button>
      </div>
      <div
        className="tws-children"
        data-drop="group"
        data-group-uid={node.uid}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const uid = Number(e.dataTransfer.getData('text/plain'));
          if (Number.isInteger(uid) && uid > 0) moveNode(uid, 'group', node.children.length, node.uid);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY, nodeUid: node.uid });
        }}
      >
        {node.children.map((child) => (
          <ComponentCard key={child.uid} node={child} />
        ))}
        {node.children.length === 0 ? <span className="tws-empty">拖动条件到这里</span> : null}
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
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const openSpecialValueDialog = useTriggerWorkspace((s) => s.openSpecialValueDialog);
  const takeFreeValueSpecial = useTriggerWorkspace((s) => s.takeFreeValueSpecial);
  const setHint = useTriggerWorkspace((s) => s.setHint);
  const special = node.specialValues?.value as Record<string, unknown> | undefined;
  const tpl = StatePaths.DEFS.find((d) => d.template === node.params.path);
  const parsed = StatePaths.parse(node.params.path);
  const kind = tpl?.kind || parsed?.def.kind || 'int';
  const expectedPickKind = resolvePickKind({
    role: 'expected',
    stateKind: kind,
    path: String(node.params.path || ''),
  });
  const setLiteral = (value: string): void =>
    updateNode(node.uid, (n) => {
      n.params.value = value;
      n.params.value_mode = 'literal';
      delete n.specialValues?.value;
    });
  return (
    <span
      className="tws-row"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-trigger-free-value')) e.preventDefault();
      }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData('application/x-trigger-free-value');
        if (!raw) return;
        e.preventDefault();
        if (!takeFreeValueSpecial(Number(raw), node.uid, 'value', kind)) {
          setHint('该值组件不能作为此断言的预期值', true);
        }
      }}
    >
      {special ? (
        <button
          type="button"
          className="tws-value-chip"
          data-value-mode={String(special.mode)}
          data-value-kind={kind}
          title="点击编辑预期值组件"
          onClick={() => openSpecialValueDialog(node.uid, 'value', kind)}
        >
          {valueComponentLabel(special, kind)}
        </button>
      ) : (
        <>
          <span data-param-key="value" data-param-type="stateValue">
            <StateValueControl
              kind={kind}
              value={node.params.value}
              nullable={!!(tpl?.nullable || parsed?.def.nullable)}
              onChange={(v) => setLiteral(String(v))}
            />
          </span>
          {expectedPickKind !== 'none' ? (
            <button
              type="button"
              className="tws-pick"
              data-pick-kind={expectedPickKind}
              title="从地图/势力列表拾取预期值"
              onClick={() =>
                useTriggerWorkspace.getState().armPick(expectedPickKind, '预期值', (v) => setLiteral(String(v)))
              }
            >
              拾取
            </button>
          ) : null}
        </>
      )}
    </span>
  );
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
    <div className="tws-comp" data-op={node.op} data-node-uid={node.uid}>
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
            if (part === 'cmp') {
              return (
                <span key={i} className="tws-param">
                  <TriggerParamControl node={node} param={paramOf('cmp') as CatalogParam} />
                </span>
              );
            }
            if (part === 'value_mode') return <AssertExpectedValue key={i} node={node} />;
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
  return (
    <div
      className="tws-drop"
      data-drop={target}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const uid = Number(e.dataTransfer.getData('text/plain'));
        if (Number.isInteger(uid) && uid > 0) moveNode(uid, target, children.length);
      }}
    >
      {children.map((node) => (
        <ComponentCard key={node.uid} node={node} />
      ))}
      {children.length === 0 ? <span className="tws-empty">{label}</span> : null}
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
  const openFreeValueDialog = useTriggerWorkspace((s) => s.openFreeValueDialog);
  const removeFreeValue = useTriggerWorkspace((s) => s.removeFreeValue);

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
          onClick={() => (kind === 'value' ? addFreeValue(op) : addNode(kind, op, kind === 'condition' ? 'cond' : 'eff'))}
        >
          ＋ 添加
        </button>
      </div>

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
              const label = FREE_VALUE_OPTIONS.find((o) => o.mode === v.mode)?.label || String(v.mode);
              return (
                <span
                  key={index}
                  className="tws-free-chip"
                  draggable
                  data-free-index={index}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-trigger-free-value', String(index));
                  }}
                  onClick={() => openFreeValueDialog(index)}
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

      <p className={`tws-hint${hintError ? ' tws-error' : ''}`} id="trg-hint">
        {hint || `拖动 ⠿ 调整位置或嵌套；右键/删除按钮移除组件。`}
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
