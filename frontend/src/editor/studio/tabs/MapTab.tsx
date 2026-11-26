// 右栏「地图」页签：身份、标签、规则、限时，尾部只保留上次编辑时间。
import { useState } from 'react';
import type { MapFileData } from '@dl/shared';
import { useEditorStore } from '../../store/editorStore';
import { Icon } from '../../trigger/macro-editor/Icon';
import { Switch, TextField } from '../ui';

const ALL_TAGS = ['含触发器', '多人', '单人', 'PVE', 'PVP', '大图', '小图', '有剧情', '无剧情'];

export function MapTab({ map }: { map: MapFileData | null }) {
  const commit = useEditorStore((state) => state.commit);
  const [tagText, setTagText] = useState('');
  if (!map) return null;

  const triggers = map.triggers ?? [];
  const hasStory = triggers.some(
    (trigger) =>
      'effects' in trigger &&
      Array.isArray(trigger.effects) &&
      trigger.effects.some((effect) => {
        const record = effect as unknown as Record<string, unknown>;
        return record.op === 'show_text' || record.op === 'show_choice_text';
      }),
  );
  const area = (Number(map.row) || 0) * (Number(map.column) || 0);
  const recommended = new Set<string>();
  if (triggers.length > 0) recommended.add('含触发器');
  recommended.add((Number(map.player_num) || 1) >= 2 ? '多人' : '单人');
  recommended.add(triggers.length > 0 ? 'PVE' : 'PVP');
  recommended.add(area >= 900 ? '大图' : '小图');
  recommended.add(hasStory ? '有剧情' : '无剧情');
  const current = new Set((map.tags ?? []).map(String));

  const toggleTag = (tag: string): void => {
    commit((doc) => {
      const tags = Array.isArray(doc.tags) ? [...doc.tags] : [];
      const index = tags.indexOf(tag);
      if (index >= 0) tags.splice(index, 1);
      else tags.push(tag);
      doc.tags = tags;
    });
  };

  const addTag = (): void => {
    const tag = tagText.trim();
    if (!tag) return;
    if (!current.has(tag)) {
      commit((doc) => {
        doc.tags = [...(doc.tags ?? []), tag];
      });
    }
    setTagText('');
  };

  const timing = map.online_time_settings ?? { total_time: 0, round_time: 0, time_bonus: 0 };

  return (
    <div className="nle-tab-page">
      <section className="nle-sec">
        <div className="nle-sec-head">
          <span className="cn">身份</span>
          <span className="line" />
        </div>
        <TextField
          label="标题"
          value={map.title}
          onChange={(value) => commit((doc) => { doc.title = value.trim() || doc.title; })}
        />
        <div className="field">
          <span className="field-label">作者</span>
          <div className="nle-readonly">
            <span className="nle-avatar" aria-hidden="true">{Array.from(map.author || '—')[0]}</span>
            <span>{map.author || '未署名'}</span>
            <span className="spacer" />
            <Icon name="lock" size={11} />
          </div>
          <span className="field-hint">取自当前登录账号，不可手动修改</span>
        </div>
        <TextField
          label="描述"
          type="textarea"
          value={map.description ?? ''}
          placeholder="一两句话说明玩法、出生点或剧情钩子"
          onChange={(value) => commit((doc) => { doc.description = value; })}
        />
      </section>

      <section className="nle-sec">
        <div className="nle-sec-head">
          <span className="cn">标签</span>
          <span className="line" />
          <span className="panel-count">{current.size}</span>
        </div>
        {current.size > 0 ? (
          <div className="tagline">
            {[...current].map((tag) => (
              <span className="tag" key={tag}>
                {tag}
                <button type="button" aria-label={`移除标签 ${tag}`} onClick={() => toggleTag(tag)}>
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="field-hint">还没有标签。推荐标签可以直接点选。</p>
        )}
        <div className="field-row">
          <input
            className="inp"
            value={tagText}
            maxLength={16}
            placeholder="添加标签后回车"
            onChange={(event) => setTagText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addTag();
              }
            }}
          />
          <button type="button" className="btn sm" onClick={addTag}>
            <Icon name="plus" size={12} />添加
          </button>
        </div>
        <div className="nle-suggest">
          <span className="field-hint">推荐</span>
          {ALL_TAGS.filter((tag) => !current.has(tag)).map((tag) => (
            <button
              key={tag}
              type="button"
              className={`nle-suggest-chip${recommended.has(tag) ? ' is-rec' : ''}`}
              title={recommended.has(tag) ? '系统推荐' : '可选标签'}
              onClick={() => toggleTag(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      </section>

      <section className="nle-sec">
        <div className="nle-sec-head">
          <span className="cn">规则</span>
          <span className="line" />
        </div>
        <Switch
          label="随机分配势力"
          checked={!!map.random_spawn}
          onChange={(next) => commit((doc) => { doc.random_spawn = next; })}
        />
        <Switch
          label="滚筒地图"
          checked={!!map.cylindrical_map}
          onChange={(next) => commit((doc) => { doc.cylindrical_map = next; })}
        />
        <Switch
          label="迷雾模式"
          checked={!!map.fog_mode}
          onChange={(next) => commit((doc) => { doc.fog_mode = next; })}
        />
      </section>

      <section className="nle-sec">
        <div className="nle-sec-head">
          <span className="cn">限时</span>
          <span className="line" />
          <span className="panel-count">秒</span>
        </div>
        <div className="nle-grid-3">
          <TextField
            label="总时长"
            type="number"
            min={0}
            value={timing.total_time ?? 0}
            onChange={(value) => commit((doc) => {
              doc.online_time_settings = { ...doc.online_time_settings, total_time: Math.max(0, Number(value) || 0) };
            })}
          />
          <TextField
            label="回合"
            type="number"
            min={0}
            value={timing.round_time ?? 0}
            onChange={(value) => commit((doc) => {
              doc.online_time_settings = { ...doc.online_time_settings, round_time: Math.max(0, Number(value) || 0) };
            })}
          />
          <TextField
            label="加时"
            type="number"
            min={0}
            value={timing.time_bonus ?? 0}
            onChange={(value) => commit((doc) => {
              doc.online_time_settings = { ...doc.online_time_settings, time_bonus: Math.max(0, Number(value) || 0) };
            })}
          />
        </div>
      </section>

      <div className="nle-map-foot">
        <Icon name="clock" size={12} />
        <span>上次编辑</span>
        <span className="mono">{map.timestamp?.slice(0, 16) || '—'}</span>
      </div>
    </div>
  );
}
