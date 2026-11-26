// 结构列：内部触发器列表 + 当前触发器的执行属性（仅触发器组合有）。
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
          {rows.map((row, at) => (
            <div key={row.uid} className={`u-struct-row${row.uid === active?.uid ? ' is-active' : ''}`}>
              <button type="button" className="u-struct-pick" onClick={() => onSelect(row.uid)}>
                <span className="u-struct-id">T{at + 1}</span>
                <span className="u-struct-main">
                  <span className="u-struct-name">
                    <span className="u-sn-text">{row.localId}</span>
                  </span>
                  <span className="u-struct-meta">
                    <span className={row.once ? 'u-mode-once' : undefined}>{row.once ? '一次性' : '每次'}</span>
                    {' · '}优先级 {row.priority} · 延迟 {delayText(row.delay)}
                  </span>
                </span>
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
            </div>
          ))}
        </div>
        <div className="u-psec-foot">导入地图时，内部 id / 文本 id / 变量 id 会自动加「实例id/」前缀。</div>
      </section>

      {active && (
        <section className="u-psec">
          <div className="u-ps-head">
            <span className="cn">触发器属性</span>
            <span className="spacer" />
            <span className="ps-count">T{index + 1}</span>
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
                value={active.once ? 'once' : 'repeat'}
                aria-label="执行次数"
                onChange={(event) => onProps(active.uid, { once: event.target.value === 'once' })}
              >
                <option value="repeat">每次</option>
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

export function delayText(delay: TriggerDelayV4 | null): string {
  if (!delay) return '—';
  const unit = delay.unit === 'turn' ? '回合' : delay.unit === 'round' ? '轮次' : '意图';
  return `${delay.amount} ${unit}`;
}
