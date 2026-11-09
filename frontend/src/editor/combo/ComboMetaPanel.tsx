// 第三区：组合基础信息与保存/校验状态。参数设置已移到第二区。
import type { AssetDetail } from '@dl/shared';
import { useWorkspace } from '../trigger/workspace-context';
import type { ComboMeta } from './combo-store';

interface ComboMetaPanelProps {
  author: string;
  savedAsset: AssetDetail | null;
  error: string;
  notice: string;
}

export function ComboMetaPanel({ author, savedAsset, error, notice }: ComboMetaPanelProps) {
  const meta = useWorkspace((s) => s.meta) as ComboMeta;
  const setMeta = useWorkspace((s) => s.setMeta);

  return (
    <div className="combo-meta">
      <section className="combo-meta-section">
        <h3>基础信息</h3>
        <label className="combo-field">
          <span>组合名（创意工坊展示）</span>
          <input
            className="tws-input"
            value={meta.name}
            maxLength={32}
            onChange={(e) => setMeta({ name: e.target.value })}
          />
        </label>
        <label className="combo-field">
          <span>组件名（地图编辑器使用）</span>
          <input
            className="tws-input"
            value={meta.componentName}
            maxLength={32}
            onChange={(e) => setMeta({ componentName: e.target.value })}
          />
        </label>
        <label className="combo-field">
          <span>简介</span>
          <textarea
            className="tws-input combo-textarea"
            value={meta.description}
            maxLength={500}
            rows={4}
            onChange={(e) => setMeta({ description: e.target.value })}
          />
        </label>
        <label className="combo-field">
          <span>作者</span>
          <input className="tws-input" value={author} readOnly disabled />
        </label>
        <p className="combo-muted">
          {savedAsset
            ? `v${savedAsset.version} · ${savedAsset.published ? '已发布' : '未发布'}`
            : '尚未保存'}
        </p>
      </section>

      {error || notice ? (
        <section className="combo-meta-section">
          {error ? <p className="combo-error">{error}</p> : null}
          {notice ? <p className="combo-notice">{notice}</p> : null}
        </section>
      ) : null}
    </div>
  );
}
