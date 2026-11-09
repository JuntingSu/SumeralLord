// 老版枚举参数控件：按钮显示当前值，点击展开合法值复选面板。
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

export interface EnumControlProps {
  value: string;
  options: Array<[string, string]>;
  title: string;
  multiple?: boolean;
  paramKey?: string;
  paramType?: string;
  pickKind?: string;
  onSelect: (value: string) => void;
  onArmPick?: () => void;
}

function splitValues(value: string): string[] {
  return String(value || '')
    .split(/[,，\s]+/)
    .filter(Boolean);
}

export function EnumControl({
  value,
  options,
  title,
  multiple = false,
  paramKey,
  paramType,
  pickKind,
  onSelect,
  onArmPick,
}: EnumControlProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  const uniqueOptions = options.filter(([v], i, arr) => arr.findIndex(([x]) => x === v) === i);
  const current = multiple ? splitValues(value) : [String(value || '')];
  const selectedLabel = multiple
    ? current.map((v) => uniqueOptions.find(([o]) => o === v)?.[1] ?? v).join(', ')
    : uniqueOptions.find(([v]) => v === current[0])?.[1] || value || '选择';

  useEffect(() => {
    if (open && !multiple) setOpen(false);
    // 值被棋盘/列表拾取或外部修改后，自动收起弹层；多选保持打开。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (popupRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleOpen = (): void => {
    if (!open && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const left = Math.max(4, Math.min(window.innerWidth - 288, rect.left));
      const top = Math.max(4, Math.min(window.innerHeight - 220, rect.bottom + 4));
      setPos({ left, top });
      onArmPick?.();
    }
    setOpen((v) => !v);
  };

  const choose = (option: string, checked: boolean): void => {
    if (multiple) {
      const set = new Set(current);
      if (checked) set.add(option);
      else set.delete(option);
      const arr = [...set].sort((a, b) => Number(a) - Number(b));
      onSelect(arr.join(', '));
      return;
    }
    if (!checked) return;
    onSelect(option);
    setOpen(false);
  };

  const pw = Math.min(6, Math.max(2, String(selectedLabel).length));
  const portalRoot = document.querySelector('.new-map-editor') || document.body;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tws-param tws-select"
        style={{ '--pw': String(pw) } as CSSProperties}
        title={title}
        data-param-key={paramKey}
        data-param-type={paramType}
        data-pick-kind={pickKind}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleOpen();
        }}
      >
        <span className="tws-val">{selectedLabel}</span>
        <span className="tws-caret">▾</span>
      </button>
      {open
        ? createPortal(
            <div ref={popupRef} className="tws-enum-pop" style={{ left: pos.left, top: pos.top }}>
              <div className="tws-enum-title">
                {title}
                {multiple ? '（可多选）' : ''}
              </div>
              {uniqueOptions.length === 0 ? <div className="tws-enum-none">没有可选值</div> : null}
              {uniqueOptions.map(([option, label]) => (
                <label key={option} className="tws-enum-opt">
                  <input
                    type="checkbox"
                    checked={current.includes(option)}
                    onChange={(e) => choose(option, e.target.checked)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>,
            portalRoot,
          )
        : null}
    </>
  );
}
