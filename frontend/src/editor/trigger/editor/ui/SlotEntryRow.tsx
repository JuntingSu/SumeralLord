// 插槽占位行：整段条件或整条效果由调用方提供。
import { Icon } from '../../../../components/Icon';

export function SlotEntryRow({
  label,
  name,
  cond = false,
  meta,
  disabled,
  onRemove,
}: {
  label: string;
  name: string;
  cond?: boolean;
  meta?: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  return (
    <div className={`tge-slot-entry${cond ? ' cond' : ''}`}>
      <Icon name="slot" size={13} />
      <span className="tge-slot-entry-main">
        <span className="tge-slot-entry-label">调用方提供：{label}</span>
        <span className="tge-slot-entry-meta">{meta ?? name}</span>
      </span>
      <button
        type="button"
        className="tge-mini"
        title="移除插槽占位"
        aria-label={`移除插槽占位 ${label}`}
        disabled={disabled}
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  );
}
