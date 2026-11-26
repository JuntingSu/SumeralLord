// 结构列：每一行是一个完整触发器（行内可改名）；下方属性只作用于选中的那一行。
import { useEffect, useRef, useState } from 'react';
import type { TriggerDelayV4 } from '@dl/shared';
import { Icon } from '../Icon';

export interface TriggerRowView {
  uid: string;
  localId: string;
  priority: number;
  once: boolean;
  repeatable: boolean;
  delay: TriggerDelayV4 | null;
}

export interface TriggerPropsPatch {
  localId?: string;
  priority?: number;
  once?: boolean;
  repeatable?: boolean;
  delay?: TriggerDelayV4 | null;
}

export function StructureColumn({
  rows,
  activeUid,
  onSelect,
  onAdd,
  onRemove,
  onRename,
  onProps,
  onClose,
}: {
  rows: TriggerRowView[];
  activeUid: string;
  onSelect: (uid: string) => void;
  onAdd: () => void;
  onRemove: (uid: string) => void;
  onRename: (uid: string, localId: string) => void;
  onProps: (uid: string, patch: TriggerPropsPatch) => void;
  onClose: () => void;
}) {
  const active = rows.find((row) => row.uid === activeUid) ?? rows[0];
  const index = Math.max(0, rows.findIndex((row) => row.uid === active?.uid));
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const startRename = (row: TriggerRowView): void => {
    setEditing(row.uid);
    setDraft(row.localId);
    setError('');
  };

  const commit = (row: TriggerRowView): void => {
    const next = draft.trim();
    if (!next || next === row.localId) {
      setEditing(null);
      setError('');
      return;
    }
    if (next.includes('/')) {
      setError('内部 id 不能包含「/」，它是实例前缀的分隔符。');
      return;
    }
    if (rows.some((entry) => entry.uid !== row.uid && entry.localId === next)) {
      setError(`已经有一个叫「${next}」的内部触发器了。`);
      return;
    }
    onRename(row.uid, next);
    setEditing(null);
    setError('');
  };

  return (
    <div className="u-struct" aria-label="结构与触发器属性" data-component="StructureColumn">
      <section className="u-psec">
        <div className="u-ps-head">
          <span className="cn">结构</span>
          <span className="ps-count">{rows.length}</span>
          <span className="spacer" />
          <button type="button" className="icon-btn" title="新增内部触发器" aria-label="新增内部触发器" onClick={onAdd}>
            <Icon name="plus" size={13} />
          </button>
          <button type="button" className="icon-btn" title="收起结构列" aria-label="收起结构列" onClick={onClose}>
            <Icon name="close" size={13} />
          </button>
        </div>
        <div className="u-struct-list">
          {rows.map((row, at) =>
            editing === row.uid ? (
              <div key={row.uid} className="u-struct-row is-editing">
                <span className="u-struct-id">T{at + 1}</span>
                <input
                  ref={inputRef}
                  className="tge-input u-struct-edit-input"
                  value={draft}
                  aria-label={`内部触发器 T${at + 1} 的 id`}
                  spellCheck={false}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setError('');
                  }}
                  onBlur={() => commit(row)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commit(row);
                    if (event.key === 'Escape') {
                      setEditing(null);
                      setError('');
                    }
                  }}
                />
              </div>
            ) : (
              <div key={row.uid} className={`u-struct-row${row.uid === active?.uid ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="u-struct-pick"
                  onClick={() => onSelect(row.uid)}
                  onDoubleClick={() => startRename(row)}
                  title="单击切换，双击改名"
                >
                  <span className="u-struct-id">T{at + 1}</span>
                  <span className="u-struct-main">
                    <span className="u-struct-name">
                      <span className="u-sn-text">{row.localId}</span>
                    </span>
                    <span className="u-struct-meta">{rowSummary(row)}</span>
                  </span>
                </button>
                <span className="u-struct-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="改名"
                    aria-label={`改名 ${row.localId}`}
                    onClick={() => startRename(row)}
                  >
                    <Icon name="edit" size={12} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn u-struct-trash"
                    title="删除内部触发器"
                    aria-label={`删除内部触发器 ${row.localId}`}
                    disabled={rows.length <= 1}
                    onClick={() => onRemove(row.uid)}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </span>
              </div>
            ),
          )}
        </div>
        {error && (
          <div className="u-struct-error" role="alert">
            <Icon name="warn" size={12} />
            <span>{error}</span>
          </div>
        )}
        <div className="u-psec-foot">
          每行是一个独立触发器，互不影响；双击行名或点铅笔改名。导入地图时内部 id / 文本 id / 变量 id 会自动加「实例id/」前缀。
        </div>
      </section>

      {active && (
        <section className="u-psec">
          <div className="u-ps-head">
            <span className="cn">触发器属性</span>
            <span className="spacer" />
            <span className="u-ps-tag" title="属性只作用于选中的内部触发器">
              T{index + 1} · {active.localId}
            </span>
          </div>
          <label className="u-prop">
            <span className="k">id</span>
            <span className="v">
              <input
                className="tge-input mono"
                value={active.localId}
                aria-label="内部触发器 id"
                onChange={(event) => onRename(active.uid, event.target.value)}
              />
            </span>
          </label>
          <label className="u-prop">
            <span className="k">优先级</span>
            <span className="v">
              <input
                className="tge-input u-num"
                type="number"
                value={active.priority}
                aria-label="优先级"
                onChange={(event) => onProps(active.uid, { priority: Math.round(Number(event.target.value) || 0) })}
              />
            </span>
          </label>
          <label className="u-prop">
            <span className="k">执行次数</span>
            <span className="v">
              <select
                className="tge-input tge-select"
                value={active.once ? 'once' : active.repeatable ? 'repeatable' : 'repeat'}
                aria-label="执行次数"
                onChange={(event) =>
                  onProps(active.uid, {
                    once: event.target.value === 'once',
                    repeatable: event.target.value === 'repeatable',
                  })
                }
              >
                <option value="repeat">每次</option>
                <option value="repeatable">可重复</option>
                <option value="once">一次性</option>
              </select>
            </span>
          </label>
          <label className="u-prop">
            <span className="k">延迟</span>
            <span className="v">
              <input
                className="tge-input u-num"
                type="number"
                min={0}
                value={active.delay?.amount ?? 0}
                aria-label="延迟数量"
                onChange={(event) =>
                  onProps(active.uid, {
                    delay: {
                      amount: Math.max(0, Math.round(Number(event.target.value) || 0)),
                      unit: active.delay?.unit ?? 'intent',
                    },
                  })
                }
              />
              <select
                className="tge-input tge-select"
                value={active.delay?.unit ?? 'intent'}
                aria-label="延迟单位"
                onChange={(event) =>
                  onProps(active.uid, {
                    delay: {
                      amount: active.delay?.amount ?? 0,
                      unit: event.target.value as TriggerDelayV4['unit'],
                    },
                  })
                }
              >
                <option value="intent">意图</option>
                <option value="turn">回合</option>
                <option value="round">轮次</option>
              </select>
            </span>
          </label>
          <div className="u-psec-foot">属性写在当前内部触发器上，对组合外的调用方不可见。</div>
        </section>
      )}
    </div>
  );
}

export function modeText(row: { once: boolean; repeatable: boolean }): string {
  if (row.once) return '一次性';
  if (row.repeatable) return '可重复';
  return '每次';
}

function rowSummary(row: TriggerRowView): string {
  return `${modeText(row)} · 优先级 ${row.priority} · 延迟 ${delayText(row.delay)}`;
}

export function delayText(delay: TriggerDelayV4 | null): string {
  if (!delay) return '—';
  const unit = delay.unit === 'turn' ? '回合' : delay.unit === 'round' ? '轮次' : '意图';
  return `${delay.amount} ${unit}`;
}
