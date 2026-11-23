// Picker 模态：相对坐标棋盘 / 座次排序 / 列表选择。
import { useEffect, useState } from 'react';
import type { RelativeTile } from '../model/profile';
import { getPickerRequest, resolvePicker, subscribePicker, type PickerRequest } from '../pickers/modal-service';

export function PickerModals() {
  const [, force] = useState(0);
  const [relative, setRelative] = useState<RelativeTile | null>(null);
  const [seats, setSeats] = useState<number[]>([]);
  const [listValue, setListValue] = useState('');

  useEffect(() => subscribePicker(() => force((value) => value + 1)), []);

  const request = getPickerRequest();
  useEffect(() => {
    if (!request) return;
    if (request.kind === 'relative') setRelative(request.value ?? { q: 0, r: 0 });
    if (request.kind === 'seatOrder') {
      setSeats(request.value && request.value.length > 0 ? request.value : [...request.seats]);
    }
    if (request.kind === 'list') setListValue(request.value ?? request.options[0]?.value ?? '');
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        resolvePicker(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  if (!request) return null;

  return (
    <div className="tge-modal-backdrop" onClick={() => resolvePicker(null)}>
      <div className="tge-modal" onClick={(event) => event.stopPropagation()}>
        <div className="tge-modal-head">
          <strong>{request.kind === 'relative' ? request.title ?? '相对坐标' : request.kind === 'seatOrder' ? request.title ?? '座次顺序' : request.title}</strong>
        </div>
        <div className="tge-modal-body">
          {request.kind === 'relative' && relative && (
            <RelativeGrid value={relative} radius={request.radius ?? 4} onChange={setRelative} />
          )}
          {request.kind === 'seatOrder' && (
            <SeatOrder seats={seats} onChange={setSeats} />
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
          <button type="button" className="tge-mini" onClick={() => resolvePicker(null)}>
            取消
          </button>
          <button
            type="button"
            className="tge-submit"
            onClick={() => resolvePicker(confirmValue(request, relative, seats, listValue))}
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

function confirmValue(
  request: PickerRequest,
  relative: RelativeTile | null,
  seats: number[],
  listValue: string,
): unknown {
  if (request.kind === 'relative') return relative;
  if (request.kind === 'seatOrder') return seats;
  return listValue;
}

function RelativeGrid({
  value,
  radius,
  onChange,
}: {
  value: RelativeTile;
  radius: number;
  onChange(next: RelativeTile): void;
}) {
  const rows: number[] = [];
  for (let r = -radius; r <= radius; r += 1) rows.push(r);
  return (
    <div className="tge-hex-grid">
      {rows.map((r) => {
        const cols: number[] = [];
        for (let q = -radius; q <= radius; q += 1) cols.push(q);
        return (
          <div className="tge-hex-row" key={r}>
            {cols.map((q) => {
              const on = value.q === q && value.r === r;
              return (
                <button
                  key={q}
                  type="button"
                  className={`tge-hex${on ? ' tge-hex-on' : ''}${q === 0 && r === 0 ? ' tge-hex-center' : ''}`}
                  onClick={() => onChange({ q, r })}
                >
                  {q === 0 && r === 0 ? '●' : `${q},${r}`}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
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
