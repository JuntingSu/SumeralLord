// 第二区下方的参数设置：新建参数、从组件参数暴露、名称/类型/文本映射/删除。
import { useEffect, useMemo, useRef, useState } from 'react';
import { COMBO_PARAM_TYPES } from '@dl/shared';
import type { ComboParam, ComboParamMappingEntry, ComboParamType } from '@dl/shared';
import { useWorkspace, useWorkspaceStore } from '../trigger/workspace-context';
import type { ExposableSlot } from './combo-store';
import { PARAM_TYPE_LABELS } from './combo-labels';

const PARAM_TYPE_OPTIONS = COMBO_PARAM_TYPES.map(
  (type) => [type, PARAM_TYPE_LABELS[type]] as [ComboParamType, string],
);

export function ComboParamSettings() {
  const params = useWorkspace((s) => s.params) as ComboParam[];
  const version = useWorkspace((s) => s.version);
  const selectedParamId = useWorkspace((s) => s.selectedParamId);
  const store = useWorkspaceStore();
  const [showNew, setShowNew] = useState(false);
  const [showExpose, setShowExpose] = useState(false);

  const counts = useMemo(() => store.getState().getUsedParamCounts(), [version, store]);
  const slots = useMemo(
    () => store.getState().collectExposableSlots() as ExposableSlot[],
    [version, store],
  );

  return (
    <div className="combo-param-settings">
      <div className="combo-meta-head">
        <h3>对外暴露参数</h3>
        <div className="combo-meta-buttons">
          <button type="button" className="tws-mini" onClick={() => setShowNew((v) => !v)}>
            ＋ 新建参数
          </button>
          <button type="button" className="tws-mini" onClick={() => setShowExpose(true)}>
            ＋ 从组件参数暴露
          </button>
        </div>
      </div>
      {showNew ? <NewParamForm onDone={() => setShowNew(false)} /> : null}
      {params.length ? (
        <div className="combo-param-list">
          {params.map((param) => (
            <ParamRow
              key={param.id}
              param={param}
              used={counts.get(param.id) ?? 0}
              sources={slots.filter((slot) => slot.exposedParamId === param.id)}
              selected={selectedParamId === param.id}
            />
          ))}
        </div>
      ) : (
        <p className="combo-muted">还没有对外暴露参数。</p>
      )}
      {showExpose ? <ExposeSlotDialog onClose={() => setShowExpose(false)} /> : null}
    </div>
  );
}

function NewParamForm({ onDone }: { onDone: () => void }) {
  const addParam = useWorkspace((s) => s.addParam);
  const setHint = useWorkspace((s) => s.setHint);
  const [name, setName] = useState('');
  const [type, setType] = useState<ComboParamType>('int');

  const create = (): void => {
    const result = addParam(name, type);
    if (!result.ok) {
      setHint(result.error ?? '创建参数失败', true);
      return;
    }
    setName('');
    onDone();
  };

  return (
    <div className="combo-new-param">
      <input
        className="tws-input"
        value={name}
        placeholder="变量名，如 x"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') create();
        }}
        autoFocus
      />
      <select
        className="tws-input"
        value={type}
        onChange={(e) => setType(e.target.value as ComboParamType)}
      >
        {PARAM_TYPE_OPTIONS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <button type="button" className="tws-primary" onClick={create}>
        创建
      </button>
    </div>
  );
}

function ParamRow({
  param,
  used,
  sources,
  selected,
}: {
  param: ComboParam;
  used: number;
  sources: ExposableSlot[];
  selected: boolean;
}) {
  const updateParamDef = useWorkspace((s) => s.updateParamDef);
  const removeParam = useWorkspace((s) => s.removeParam);
  const setHint = useWorkspace((s) => s.setHint);
  const [name, setName] = useState(param.name);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => setName(param.name), [param.name]);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const commitName = (): void => {
    const trimmed = name.trim();
    if (trimmed === param.name) return;
    const result = updateParamDef(param.id, { name: trimmed });
    if (!result.ok) {
      setHint(result.error ?? '改名失败', true);
      setName(param.name);
    }
  };

  const changeType = (type: ComboParamType): void => {
    const result = updateParamDef(param.id, { type });
    if (!result.ok) setHint(result.error ?? '修改类型失败', true);
  };

  const remove = (): void => {
    const result = removeParam(param.id);
    if (!result.ok) setHint(result.error ?? '删除失败', true);
  };

  return (
    <div ref={ref} className={`combo-param-row${selected ? ' selected' : ''}`}>
      <div className="combo-param-main">
        <input
          className="tws-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <select
          className="tws-input"
          value={param.type}
          title={used ? '使用中的参数不能修改类型' : '参数类型'}
          onChange={(e) => changeType(e.target.value as ComboParamType)}
        >
          {PARAM_TYPE_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <span className={`combo-badge${used ? ' active' : ''}`}>
          {used ? `使用 ${used} 处` : '未使用'}
        </span>
        <button type="button" className="tws-mini" title="删除参数" onClick={remove}>
          ×
        </button>
      </div>
      <div className="combo-param-sub">
        {sources.length ? (
          <span className="combo-muted">
            来源：{sources.map((s) => `${s.cid}·${s.opLabel}·${s.label}`).join('；')}
          </span>
        ) : null}
        {param.type === 'int' || param.type === 'bool' ? <MappingEditor param={param} /> : null}
      </div>
    </div>
  );
}

function MappingEditor({ param }: { param: ComboParam }) {
  const setParamMapping = useWorkspace((s) => s.setParamMapping);
  const setHint = useWorkspace((s) => s.setHint);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<{ label: string; value: string }>>(() =>
    (param.mapping ?? []).map((m) => ({ label: m.label, value: String(m.value) })),
  );

  useEffect(() => {
    setRows((param.mapping ?? []).map((m) => ({ label: m.label, value: String(m.value) })));
  }, [param.mapping]);

  const save = (): void => {
    const mapping: ComboParamMappingEntry[] = rows.map((row) => ({
      label: row.label.trim(),
      value: param.type === 'bool' ? row.value === 'true' : Number(row.value),
    }));
    const result = setParamMapping(param.id, mapping);
    if (!result.ok) setHint(result.error ?? '保存映射失败', true);
  };

  return (
    <span className="combo-mapping">
      <button type="button" className="tws-mini" onClick={() => setOpen((v) => !v)}>
        文本映射{param.mapping?.length ? `（${param.mapping.length}）` : ''}
      </button>
      {open ? (
        <div className="combo-mapping-editor">
          {rows.map((row, index) => (
            <div key={index} className="tws-row">
              <input
                className="tws-input"
                value={row.label}
                placeholder="展示标签"
                onChange={(e) =>
                  setRows((list) =>
                    list.map((item, i) => (i === index ? { ...item, label: e.target.value } : item)),
                  )
                }
              />
              {param.type === 'bool' ? (
                <select
                  className="tws-input"
                  value={row.value}
                  onChange={(e) =>
                    setRows((list) =>
                      list.map((item, i) =>
                        i === index ? { ...item, value: e.target.value } : item,
                      ),
                    )
                  }
                >
                  <option value="true">是</option>
                  <option value="false">否</option>
                </select>
              ) : (
                <input
                  className="tws-input"
                  type="number"
                  value={row.value}
                  onChange={(e) =>
                    setRows((list) =>
                      list.map((item, i) =>
                        i === index ? { ...item, value: e.target.value } : item,
                      ),
                    )
                  }
                />
              )}
              <button
                type="button"
                className="tws-mini"
                onClick={() => setRows((list) => list.filter((_, i) => i !== index))}
              >
                ×
              </button>
            </div>
          ))}
          <div className="tws-row">
            <button
              type="button"
              className="tws-mini"
              onClick={() =>
                setRows((list) => [
                  ...list,
                  { label: '', value: param.type === 'bool' ? 'true' : '0' },
                ])
              }
            >
              ＋ 添加选项
            </button>
            <button type="button" className="tws-primary" onClick={save}>
              保存映射
            </button>
            <button
              type="button"
              className="tws-mini"
              onClick={() => {
                const result = setParamMapping(param.id, undefined);
                if (!result.ok) setHint(result.error ?? '清空映射失败', true);
                else setRows([]);
              }}
            >
              清空
            </button>
          </div>
        </div>
      ) : null}
    </span>
  );
}

function ExposeSlotDialog({ onClose }: { onClose: () => void }) {
  const version = useWorkspace((s) => s.version);
  const params = useWorkspace((s) => s.params) as ComboParam[];
  const setHint = useWorkspace((s) => s.setHint);
  const store = useWorkspaceStore();
  const [selected, setSelected] = useState<ExposableSlot | null>(null);
  const [name, setName] = useState('');

  const slots = useMemo(
    () => store.getState().collectExposableSlots() as ExposableSlot[],
    [version, store],
  );
  const groups = useMemo(() => {
    const map = new Map<string, ExposableSlot[]>();
    for (const slot of slots) {
      const key = `${slot.cid} · ${slot.opLabel}`;
      const list = map.get(key);
      if (list) list.push(slot);
      else map.set(key, [slot]);
    }
    return [...map.entries()];
  }, [slots]);

  const expose = (): void => {
    if (!selected) return;
    const result = store.getState().exposeSlot(selected.ref, name);
    if (!result.ok) {
      setHint(result.error ?? '暴露失败', true);
      return;
    }
    setSelected(null);
    setName('');
  };

  return (
    <div className="combo-overlay" onClick={onClose}>
      <div className="combo-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="combo-dialog-head">
          <strong>从组件参数暴露</strong>
          <button type="button" className="tws-mini" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="combo-dialog-body">
          {slots.length === 0 ? (
            <p className="combo-muted">第一区还没有可暴露的参数槽。</p>
          ) : (
            groups.map(([key, list]) => (
              <div key={key} className="combo-slot-group">
                <div className="combo-slot-group-head">{key}</div>
                {list.map((slot) => {
                  const param = slot.exposedParamId
                    ? params.find((p) => p.id === slot.exposedParamId)
                    : null;
                  return (
                    <button
                      key={slot.slotKey}
                      type="button"
                      className={`combo-slot-row${
                        selected?.slotKey === slot.slotKey ? ' selected' : ''
                      }`}
                      disabled={!!slot.exposedParamId}
                      onClick={() => {
                        setSelected(slot);
                        setName(slot.label.replace(/^参数\s*/, '') || '参数');
                      }}
                    >
                      <span>{slot.label}</span>
                      <span className="combo-muted">{PARAM_TYPE_LABELS[slot.type]}</span>
                      <span className="combo-muted">当前：{slot.current}</span>
                      {param ? (
                        <span className="combo-badge active">已暴露为 {param.name}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}

          {selected ? (
            <div className="combo-expose-form">
              <input
                className="tws-input"
                value={name}
                placeholder="参数名"
                autoFocus
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') expose();
                }}
              />
              <span className="combo-muted">类型：{PARAM_TYPE_LABELS[selected.type]}</span>
              <button type="button" className="tws-primary" onClick={expose}>
                暴露
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
