// 基础信息栏：封面、素材名、宏 id、展示名、说明、标签。组件宏与触发器组合共用。
import { useState } from 'react';
import type { ComponentFamily } from '@dl/shared';
import { Icon } from './Icon';

export type InfoFamily = ComponentFamily | 'trigger';

const FAMILY_ICON = {
  condition: 'condition',
  effect: 'effect',
  value: 'value',
  trigger: 'spark',
} as const;

export function InfoPanel({
  family,
  kindText,
  version,
  macroId,
  setMacroId,
  label,
  setLabel,
  assetName,
  setAssetName,
  description,
  setDescription,
  tags,
  setTags,
  cover,
  onPickCover,
  onRemoveCover,
  onClose,
}: {
  family: InfoFamily;
  /** 形态文字，如「效果宏」「触发器组合」 */
  kindText: string;
  version: number;
  macroId: string;
  setMacroId: (id: string) => void;
  label: string;
  setLabel: (label: string) => void;
  assetName: string;
  setAssetName: (name: string) => void;
  description: string;
  setDescription: (text: string) => void;
  tags: string[];
  setTags: (tags: string[]) => void;
  cover: string | null;
  onPickCover: () => void;
  onRemoveCover: () => void;
  onClose: () => void;
}) {
  const [tagDraft, setTagDraft] = useState('');
  const addTag = (): void => {
    const value = tagDraft.trim().slice(0, 12);
    if (!value || tags.includes(value) || tags.length >= 5) {
      setTagDraft('');
      return;
    }
    setTags([...tags, value]);
    setTagDraft('');
  };

  return (
    <aside className="info panel" aria-label="基础信息" data-component="InfoPanel">
      <div className="panel-head">
        <span className="panel-title"><span className="cn">基础信息</span></span>
        <span className="panel-count">v{version}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="收起基础信息" title="收起基础信息" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="panel-scroll">
        <section className="sec">
          <div className="sec-head">
            <span className="cn">预览图</span>
            <span className="line" />
            <span className="panel-count">4:3</span>
          </div>
          <div className="sec-body">
            <div className="cover" data-family={family === 'trigger' ? undefined : family}>
              {cover ? (
                <img src={cover} alt="宏预览图" />
              ) : (
                <div className="cover-art" aria-hidden="true">
                  <span className="cover-glyph">
                    <Icon name={FAMILY_ICON[family]} size={22} />
                  </span>
                  <span className="cover-name">{assetName || '未命名宏'}</span>
                  <span className="cover-sub">{kindText} · v{version}</span>
                </div>
              )}
              <button
                type="button"
                className="cover-upload"
                title={cover ? '更换预览图' : '上传预览图'}
                onClick={onPickCover}
              >
                <Icon name="image" size={13} />
                {cover ? '更换' : '上传预览图'}
              </button>
              {cover && (
                <button
                  type="button"
                  className="cover-remove"
                  aria-label="移除预览图"
                  title="移除预览图"
                  onClick={onRemoveCover}
                >
                  <Icon name="trash" size={12} />
                </button>
              )}
            </div>
            <span className="field-hint">素材库与宏选择器使用 4:3 封面；保存时随版本上传。</span>
          </div>
        </section>

        <section className="sec">
          <div className="sec-head">
            <span className="cn">名称与说明</span>
            <span className="line" />
          </div>
          <div className="sec-body">
            <div className="field">
              <label htmlFor="fAssetName">素材名</label>
              <input
                id="fAssetName"
                className="inp"
                value={assetName}
                maxLength={32}
                autoComplete="off"
                placeholder="例如：据点告急"
                onChange={(event) => setAssetName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="fMacroId">宏 id</label>
              <input
                id="fMacroId"
                className="inp mono"
                value={macroId}
                maxLength={48}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setMacroId(event.target.value)}
              />
              <span className="field-hint">资产与版本引用的稳定键；发布后不要修改。</span>
            </div>
            <div className="field">
              <label htmlFor="fLabel">展示名</label>
              <input
                id="fLabel"
                className="inp"
                value={label}
                maxLength={32}
                autoComplete="off"
                onChange={(event) => setLabel(event.target.value)}
              />
              <span className="field-hint">展示名出现在句子卡片和宏选择器里。</span>
            </div>
            <div className="field">
              <label htmlFor="fDesc">说明</label>
              <textarea
                id="fDesc"
                className="ta"
                value={description}
                maxLength={500}
                placeholder="说明这个宏做什么、什么时候用"
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="field">
              <span className="field-label">标签</span>
              <div className="tagline">
                {tags.map((tag) => (
                  <span className="tag" key={tag}>
                    {tag}
                    <button
                      type="button"
                      aria-label={`移除标签 ${tag}`}
                      onClick={() => setTags(tags.filter((entry) => entry !== tag))}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </span>
                ))}
                <input
                  className="tag-add"
                  value={tagDraft}
                  maxLength={12}
                  placeholder="＋ 标签"
                  aria-label="添加标签"
                  autoComplete="off"
                  onChange={(event) => setTagDraft(event.target.value)}
                  onBlur={addTag}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',') {
                      event.preventDefault();
                      addTag();
                    }
                  }}
                />
              </div>
              <span className="field-hint">最多 5 个标签，每个不超过 12 字。</span>
            </div>
          </div>
        </section>
      </div>
      <div className="info-foot">
        宏是地图无关资产。地块、势力、地形、文本等值由调用方的地图决定；这里只编辑固定值、参数与值组件。
      </div>
    </aside>
  );
}
