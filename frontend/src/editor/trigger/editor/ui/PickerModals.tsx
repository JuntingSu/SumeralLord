// Picker 模态：按请求栈逐层渲染（栈顶在最上层），棋盘拾取期间整体临时隐藏。
import { useEffect, useState } from 'react';
import {
  RelativeHexBoard,
  type RelativeHover,
  type RelativeOffset,
} from '../../../../components/relative-hex/RelativeHexBoard';
import type { RelativeTile } from '../model/profile';
import {
  getPickerStack,
  pickersSuspended,
  resolvePicker,
  subscribePicker,
  type PickerEntry,
  type PickerRequest,
} from '../pickers/modal-service';
import { TextPickerModal } from './TextPickerModal';

type PlainRequest = Exclude<PickerRequest, { kind: 'text' }>;

function toOffset(value: RelativeTile): RelativeOffset {
  return { dq: value.q, dr: value.r };
}

function toRelative(value: RelativeOffset): RelativeTile {
  return { q: value.dq, r: value.dr };
}

function formatOffset(value: RelativeOffset): string {
  const q = value.dq > 0 ? `+${value.dq}` : String(value.dq);
  const r = value.dr > 0 ? `+${value.dr}` : String(value.dr);
  return `Δ${q}, ${r}`;
}

function distanceOf(value: RelativeOffset): number {
  return Math.max(Math.abs(value.dq), Math.abs(value.dr), Math.abs(value.dq + value.dr));
}

function titleOf(request: PlainRequest): string {
  if (request.kind === 'relative') {
    return request.title ?? (request.multiple ? '相对位置列表' : '相对位置');
  }
  if (request.kind === 'seatOrder') return request.title ?? '座次顺序';
  if (request.kind === 'offset') return request.title ?? '相对偏移';
  if (request.kind === 'choice') return request.title ?? '选择输入方式';
  return request.title;
}

export function PickerModals() {
  const [, force] = useState(0);
  useEffect(() => subscribePicker(() => force((value) => value + 1)), []);

  const layers = getPickerStack();
  const suspended = pickersSuspended();
  const topId = layers.length > 0 ? layers[layers.length - 1].id : undefined;

  useEffect(() => {
    if (topId === undefined) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // 棋盘拾取中：Esc 交给拾取器自己取消
      if (pickersSuspended()) return;
      // 参数槽的 "…" 菜单自己处理 Esc，避免连带关掉整个弹窗
      if (document.querySelector('.tge-slot-menu')) return;
      event.preventDefault();
      resolvePicker(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [topId]);

  if (layers.length === 0) return null;

  return (
    <>
      {layers.map((entry) => (
        <PickerLayer key={entry.id} entry={entry} suspended={suspended} />
      ))}
    </>
  );
}

function PickerLayer({ entry, suspended }: { entry: PickerEntry; suspended: boolean }) {
  const { request } = entry;
  if (request.kind === 'text') {
    return (
      <TextPickerModal
        request={request}
        suspended={suspended}
        onCancel={() => resolvePicker(null)}
        onConfirm={(text) => resolvePicker(text)}
      />
    );
  }
  return <SimplePickerLayer request={request} suspended={suspended} />;
}

function SimplePickerLayer({
  request,
  suspended,
}: {
  request: PlainRequest;
  suspended: boolean;
}) {
  const [relative, setRelative] = useState<RelativeTile | RelativeTile[] | null>(() => {
    if (request.kind !== 'relative') return null;
    if (request.multiple) return Array.isArray(request.value) ? request.value : [];
    return request.value && !Array.isArray(request.value) ? request.value : { q: 0, r: 0 };
  });
  const [hover, setHover] = useState<RelativeHover | null>(null);
  const [seats, setSeats] = useState<number[]>(() =>
    request.kind === 'seatOrder'
      ? request.value && request.value.length > 0
        ? request.value
        : [...request.seats]
      : [],
  );
  const [listValue, setListValue] = useState<string>(() =>
    request.kind === 'list' ? (request.value ?? request.options[0]?.value ?? '') : '',
  );
  const [offset, setOffset] = useState<{ q: number; r: number } | null>(() => {
    if (request.kind !== 'offset') return null;
    const current = request.value && !Array.isArray(request.value) ? request.value : null;
    return { q: current?.q ?? 0, r: current?.r ?? 0 };
  });

  const relativeSingle = relative && !Array.isArray(relative) ? relative : null;
  const relativeMulti = Array.isArray(relative) ? relative : [];
  const selectedOffsets =
    request.kind === 'relative'
      ? request.multiple
        ? relativeMulti.map(toOffset)
        : relativeSingle
          ? [toOffset(relativeSingle)]
          : []
      : [];

  return (
    <div
      className={`tge-modal-backdrop${suspended ? ' tge-modal-suspended' : ''}`}
      onClick={() => resolvePicker(null)}
    >
      <div
        className={`tge-modal${request.kind === 'relative' ? ' rhb-picker-modal' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={titleOf(request)}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="tge-modal-head">
          <div className="tge-modal-titles">
            <strong>{titleOf(request)}</strong>
          </div>
          <button
            type="button"
            className="tge-modal-x"
            aria-label="关闭"
            onClick={() => resolvePicker(null)}
          >
            ✕
          </button>
        </div>
        <div className="tge-modal-body">
          {request.kind === 'relative' && (
            <div className="rhb-picker-layout">
              <div className="rhb-picker-board">
                {request.multiple ? (
                  <RelativeHexBoard
                    mode="multi"
                    radius={request.radius ?? 6}
                    centerTexture={request.centerTexture ?? null}
                    centerColor="#2b3a51"
                    value={relativeMulti.map(toOffset)}
                    onChange={(next: RelativeOffset[]) => setRelative(next.map(toRelative))}
                    onHover={setHover}
                  />
                ) : (
                  <RelativeHexBoard
                    mode="single"
                    radius={request.radius ?? 6}
                    centerTexture={request.centerTexture ?? null}
                    centerColor="#2b3a51"
                    value={relativeSingle ? toOffset(relativeSingle) : null}
                    onChange={(next: RelativeOffset | null) =>
                      setRelative(next ? toRelative(next) : null)
                    }
                    onHover={setHover}
                  />
                )}
              </div>
              <aside className="rhb-picker-side">
                <div className="rhb-picker-readout">
                  <div className="rhb-picker-big">
                    {request.multiple
                      ? `${selectedOffsets.length} 个位置`
                      : relativeSingle
                        ? formatOffset(toOffset(relativeSingle))
                        : 'Δ—'}
                  </div>
                  <div className="rhb-picker-cap">
                    {request.anchor !== undefined
                      ? `锚点 #${request.anchor} · 相对偏移`
                      : '相对本地块 (0,0)'}
                  </div>
                  {hover && (
                    <div className="rhb-picker-dist">
                      悬停 {formatOffset({ dq: hover.dq, dr: hover.dr })} · 距离 {hover.dist}
                    </div>
                  )}
                  {!hover && !request.multiple && relativeSingle && (
                    <div className="rhb-picker-dist">
                      距离 {distanceOf(toOffset(relativeSingle))}
                    </div>
                  )}
                </div>
                <div className="rhb-picker-selected">
                  <div className="rhb-picker-selected-head">
                    <span>已选</span>
                    <b>{selectedOffsets.length}</b>
                  </div>
                  <div className="rhb-picker-chips">
                    {selectedOffsets.length === 0 && (
                      <span className="rhb-picker-empty">点击盘面选择相对偏移</span>
                    )}
                    {selectedOffsets.map((offsetValue, index) => (
                      <span className="rhb-picker-chip" key={`${offsetValue.dq},${offsetValue.dr}`}>
                        {formatOffset(offsetValue)}
                        <button
                          type="button"
                          aria-label={`移除 ${formatOffset(offsetValue)}`}
                          onClick={() => {
                            if (request.multiple) {
                              setRelative(relativeMulti.filter((_, i) => i !== index));
                            } else {
                              setRelative(null);
                            }
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="rhb-picker-help">
                  邻接关系存 <span className="mono">dq/dr</span>；触发器存 <span className="mono">q/r</span>。
                  实际地图按锚点换算绝对坐标，水平环绕地图会显示等价表示。
                </div>
              </aside>
            </div>
          )}
          {request.kind === 'seatOrder' && <SeatOrder seats={seats} onChange={setSeats} />}
          {request.kind === 'offset' && offset && (
            <div className="tge-offset-input">
              <label>
                <span>Δq</span>
                <input
                  className="tge-input"
                  type="number"
                  autoFocus
                  value={offset.q}
                  onChange={(event) => setOffset({ ...offset, q: Number(event.target.value) })}
                />
              </label>
              <label>
                <span>Δr</span>
                <input
                  className="tge-input"
                  type="number"
                  value={offset.r}
                  onChange={(event) => setOffset({ ...offset, r: Number(event.target.value) })}
                />
              </label>
              <span className="rhb-picker-cap">
                {request.anchor !== undefined ? `锚点 #${request.anchor} · 相对偏移` : '相对本地块 (0,0)'}
              </span>
            </div>
          )}
          {request.kind === 'choice' && (
            <div className="tge-picker-choice">
              {request.options.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`tge-picker-choice-item${request.value === option.id ? ' tge-picker-choice-current' : ''}`}
                  onClick={() => resolvePicker(option.id)}
                >
                  <span className="tge-picker-choice-label">{option.label}</span>
                  {option.hint && <span className="tge-picker-choice-hint">{option.hint}</span>}
                </button>
              ))}
            </div>
          )}
          {request.kind === 'list' && (
            <select
              className="tge-input tge-select"
              value={listValue}
              onChange={(event) => setListValue(event.target.value)}
            >
              {request.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="tge-modal-foot">
          {request.kind === 'relative' && (
            <span className="rhb-picker-hint">
              {request.multiple ? '多选模式 · 点击或拖动多格' : '单选模式 · 点击一格'}
            </span>
          )}
          <span className="tge-spacer" />
          <button type="button" className="tge-mini" onClick={() => resolvePicker(null)}>
            取消
          </button>
          {request.kind !== 'choice' && (
            <button
              type="button"
              className="tge-submit"
              disabled={request.kind === 'relative' && selectedOffsets.length === 0}
              onClick={() => resolvePicker(confirmValue(request, relative, seats, listValue, offset))}
            >
              确定
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function confirmValue(
  request: PlainRequest,
  relative: RelativeTile | RelativeTile[] | null,
  seats: number[],
  listValue: string,
  offset: { q: number; r: number } | null,
): unknown {
  if (request.kind === 'relative') return relative;
  if (request.kind === 'seatOrder') return seats;
  if (request.kind === 'offset') return offset;
  return listValue;
}

function SeatOrder({ seats, onChange }: { seats: number[]; onChange(next: number[]): void }) {
  const move = (index: number, delta: number): void => {
    const target = index + delta;
    if (target < 0 || target >= seats.length) return;
    const next = [...seats];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChange(next);
  };
  return (
    <div className="tge-seat-order">
      {seats.map((seat, index) => (
        <div className="tge-seat-row" key={`${seat}-${index}`}>
          <span>座次 {seat}</span>
          <button type="button" className="tge-mini" onClick={() => move(index, -1)}>
            ↑
          </button>
          <button type="button" className="tge-mini" onClick={() => move(index, 1)}>
            ↓
          </button>
        </div>
      ))}
    </div>
  );
}
