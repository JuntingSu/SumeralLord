// 第四区：组合附图（4:3）。展示当前预览图，上传后弹窗裁切。
interface ComboAttachmentPanelProps {
  src: string | null;
  onEdit: () => void;
}

export function ComboAttachmentPanel({ src, onEdit }: ComboAttachmentPanelProps) {
  return (
    <section className="combo-area combo-area-attachment">
      <div className="combo-area-head">
        第四区 · 附图 <span>4:3</span>
      </div>
      <div className="combo-area-body combo-attachment-body">
        <div className="combo-attachment-preview">
          {src ? (
            <img src={src} alt="组合附图" />
          ) : (
            <span className="combo-muted">暂无附图</span>
          )}
        </div>
        <button type="button" className="tws-primary combo-attachment-upload" onClick={onEdit}>
          上传 / 裁切附图
        </button>
      </div>
    </section>
  );
}
