// 地图工作室的通用 UI 原子：弹窗、页签、字段、开关、分隔条、外部点击。
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Icon } from '../trigger/macro-editor/Icon';

/* ---------------- 外部点击 ---------------- */
export function useOutside<T extends HTMLElement>(onClose: () => void, active = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!active) return;
    const onDown = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [active, onClose]);
  return ref;
}

/* 弹窗栈：只有最上层响应 Esc，避免尺寸弹窗 + 确认弹窗同时关闭 */
const modalStack: symbol[] = [];

/* ---------------- 弹窗 ---------------- */
export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  size = 'md',
  bodyClassName,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  bodyClassName?: string;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const tokenRef = useRef<symbol>(Symbol('modal'));
  useEffect(() => {
    const token = tokenRef.current;
    modalStack.push(token);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (modalStack[modalStack.length - 1] !== token) return;
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const index = modalStack.indexOf(token);
      if (index >= 0) modalStack.splice(index, 1);
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <div
      className="nle-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`nle-modal nle-modal-${size}${bodyClassName ? ` ${bodyClassName}` : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="nle-modal-head">
          <div className="nle-modal-title">
            <h3>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="nle-modal-body">{children}</div>
        {footer ? <div className="nle-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/* ---------------- 页签 ---------------- */
export function Tabs<T extends string>({
  value,
  items,
  onChange,
  className,
}: {
  value: T;
  items: Array<{ value: T; label: ReactNode; count?: number }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={`nle-tabs${className ? ` ${className}` : ''}`} role="tablist">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="tab"
          aria-selected={value === item.value}
          className="nle-tab"
          onClick={() => onChange(item.value)}
        >
          {item.label}
          {typeof item.count === 'number' ? <span className="nle-tab-count">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ---------------- 表单 ---------------- */
export function TextField({
  label,
  value,
  onChange,
  placeholder,
  readOnly,
  type = 'text',
  min,
  max,
  hint,
  mono,
}: {
  label: ReactNode;
  value: string | number;
  onChange: (value: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  type?: 'text' | 'number' | 'textarea';
  min?: number;
  max?: number;
  hint?: ReactNode;
  mono?: boolean;
}) {
  const [local, setLocal] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setLocal(String(value));
  }, [value]);

  const commit = (): void => {
    focused.current = false;
    if (local !== String(value)) onChange(local);
  };
  const common = {
    value: local,
    readOnly,
    placeholder,
    className: `${type === 'textarea' ? 'ta' : 'inp'}${readOnly ? ' ro' : ''}${mono ? ' mono' : ''}`,
    onFocus: () => {
      focused.current = true;
    },
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setLocal(event.target.value),
    onBlur: commit,
  };

  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {type === 'textarea' ? (
        <textarea {...common} rows={3} />
      ) : (
        <input
          {...common}
          type={type}
          min={min}
          max={max}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
      )}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className={`nle-switch-row${disabled ? ' is-disabled' : ''}`}>
      <div className="nle-switch-main">
        <span className="nle-switch-label">{label}</span>
        {hint ? <span className="nle-switch-hint">{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === 'string' ? label : undefined}
        className="nle-switch"
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </div>
  );
}

/* ---------------- 分隔条 ---------------- */
export function Resizer({
  side,
  width,
  onChange,
  min,
  max,
}: {
  side: 'left' | 'right';
  width: number;
  onChange: (width: number) => void;
  min: number;
  max: number;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const onDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      start.current = { x: event.clientX, w: width };
      const onMove = (move: PointerEvent): void => {
        if (!start.current) return;
        const delta = side === 'left' ? move.clientX - start.current.x : start.current.x - move.clientX;
        onChange(Math.max(min, Math.min(max, start.current.w + delta)));
      };
      const onUp = (): void => {
        start.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [max, min, onChange, side, width],
  );
  return (
    <div
      className={`nle-resizer nle-resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      onPointerDown={onDown}
      style={{ '--nle-resizer-side': side } as CSSProperties}
    />
  );
}

/* ---------------- 小工具 ---------------- */
export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: ReactNode; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="nle-empty">
      {icon ? <div className="nle-empty-icon">{icon}</div> : null}
      <b>{title}</b>
      {text ? <span>{text}</span> : null}
      {action}
    </div>
  );
}

/* ---------------- 确认 / 离开 ---------------- */
export function ConfirmDialog({
  title,
  body,
  confirmLabel = '继续',
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={danger ? 'btn danger' : 'btn primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="nle-dialog-text">{body}</p>
    </Modal>
  );
}

export function LeaveDialog({
  syncing,
  hasWork,
  lastSyncedAt,
  onSaveExit,
  onDiscard,
  onContinue,
}: {
  syncing: boolean;
  hasWork: boolean;
  lastSyncedAt: number | null;
  onSaveExit: () => void;
  onDiscard: () => void;
  onContinue: () => void;
}) {
  return (
    <Modal
      title="有未同步的更改"
      subtitle={
        lastSyncedAt
          ? `上次自动同步：${new Date(lastSyncedAt).toLocaleString('zh-CN')}`
          : '当前地图还没有保存到我的作品'
      }
      onClose={onContinue}
      size="sm"
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onContinue}>
            继续编辑
          </button>
          {hasWork ? (
            <button type="button" className="btn" disabled={syncing} onClick={onSaveExit}>
              <Icon name="save" size={13} />
              {syncing ? '保存中…' : '保存并退出'}
            </button>
          ) : null}
          <button type="button" className="btn danger" onClick={onDiscard}>
            放弃更改并退出
          </button>
        </>
      }
    >
      <p className="nle-dialog-text">
        退出后这些更改将丢失。{hasWork ? '也可以先同步到「我的作品」再离开。' : '建议先保存为我的作品。'}
      </p>
    </Modal>
  );
}

/* ---------------- 移动端底部面板 ---------------- */
export function MobileSheet({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return (
    <div
      className="nle-overlay nle-overlay-sheet"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nle-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="nle-sheet-handle" aria-hidden="true" />
        <div className="nle-sheet-head">
          <div>
            <h3>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="nle-sheet-body">{children}</div>
      </div>
    </div>
  );
}

export function formatTime(ts: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
