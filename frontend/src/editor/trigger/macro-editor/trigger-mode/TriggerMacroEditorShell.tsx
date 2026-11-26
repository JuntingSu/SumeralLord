// 触发器组合宏编辑器：左侧内部触发器列表、中间五区、右侧展示模板 / 槽 / 参数洞 / 校验。
import { useMemo } from 'react';
import type { DisplaySegment, SlotDef } from '@dl/shared';
import type { EditorIssue } from '../../editor/model/types';
import { createMacroPickerHost } from '../../editor/pickers/macro-picker-host';
import { TriggerEditor } from '../../editor/ui/TriggerEditor';
import '../../editor/ui/editor.css';
import '../../editor/pickers/builtin-inputs';
import { createTriggerBodyProfile } from './profile';
import { buildTriggerMacroDraft, type TriggerMacroApi } from './session';
import { Icon, IconSprite } from '../Icon';
import type { ToastState } from '../MacroEditorShell';
import '../macro-editor.css';

export function TriggerMacroEditorShell({
  api,
  assetId,
  assetName,
  setAssetName,
  description,
  setDescription,
  tags,
  setTags,
  dirty: _dirty,
  busy,
  onBack,
  onSave,
  onPublish,
  toast,
}: {
  api: TriggerMacroApi;
  assetId: string | null;
  assetName: string;
  setAssetName: (name: string) => void;
  description: string;
  setDescription: (text: string) => void;
  tags: string[];
  setTags: (tags: string[]) => void;
  dirty: boolean;
  busy: boolean;
  onBack: () => void;
  onSave: () => void;
  onPublish: () => void;
  toast: ToastState | null;
}) {
  const pickers = useMemo(() => createMacroPickerHost(), []);
  const profile = useMemo(
    () =>
      createTriggerBodyProfile({
        pickers,
        localId: api.activeBody.localId,
        buildMacro: (doc) => {
          try {
            return buildTriggerMacroDraft(api.draft, [], doc);
          } catch {
            return null;
          }
        },
        buildError: api.buildError,
      }),
    [pickers, api.activeBody.localId, api.draft, api.buildError],
  );

  const issues = api.bodyIssues;
  const errors = issues.filter((issue) => issue.severity === 'error');

  const header = (
    <>
      <strong>{api.activeBody.localId}</strong>
      <label>
        id
        <input
          className="tge-input"
          style={{ width: 90 }}
          value={api.activeBody.localId}
          onChange={(event) =>
            api.setDraft((draft) => ({
              ...draft,
              triggers: draft.triggers.map((body) =>
                body.uid === draft.activeUid ? { ...body, localId: event.target.value } : body,
              ),
            }))
          }
        />
      </label>
      <label>
        优先级
        <input
          className="tge-input"
          style={{ width: 52 }}
          type="number"
          value={api.activeBody.priority}
          onChange={(event) =>
            api.setDraft((draft) => ({
              ...draft,
              triggers: draft.triggers.map((body) =>
                body.uid === draft.activeUid
                  ? { ...body, priority: Math.round(Number(event.target.value) || 0) }
                  : body,
              ),
            }))
          }
        />
      </label>
      <select
        className="tge-input tge-select"
        value={api.activeBody.once ? 'once' : 'repeat'}
        onChange={(event) =>
          api.setDraft((draft) => ({
            ...draft,
            triggers: draft.triggers.map((body) =>
              body.uid === draft.activeUid ? { ...body, once: event.target.value === 'once' } : body,
            ),
          }))
        }
      >
        <option value="once">一次性</option>
        <option value="repeat">可重复</option>
      </select>
      <label>
        延迟
        <input
          className="tge-input"
          style={{ width: 48 }}
          type="number"
          min={0}
          value={api.activeBody.delay?.amount ?? 0}
          onChange={(event) =>
            api.setDraft((draft) => ({
              ...draft,
              triggers: draft.triggers.map((body) =>
                body.uid === draft.activeUid
                  ? {
                      ...body,
                      delay: {
                        amount: Math.max(0, Math.round(Number(event.target.value) || 0)),
                        unit: body.delay?.unit ?? 'intent',
                      },
                    }
                  : body,
              ),
            }))
          }
        />
        <select
          className="tge-input tge-select"
          value={api.activeBody.delay?.unit ?? 'intent'}
          onChange={(event) =>
            api.setDraft((draft) => ({
              ...draft,
              triggers: draft.triggers.map((body) =>
                body.uid === draft.activeUid
                  ? {
                      ...body,
                      delay: {
                        amount: body.delay?.amount ?? 0,
                        unit: event.target.value as 'intent' | 'turn' | 'round',
                      },
                    }
                  : body,
              ),
            }))
          }
        >
          <option value="intent">意图</option>
          <option value="turn">回合</option>
          <option value="round">轮次</option>
        </select>
      </label>
    </>
  );

  return (
    <div className="mxe-app tmx-app">
      <IconSprite />
      <div className="mxe-topbar">
        <button type="button" className="btn ghost" onClick={onBack}>
          <Icon name="back" size={14} />返回
        </button>
        <input
          className="tge-input tmx-name"
          value={assetName}
          maxLength={32}
          onChange={(event) => setAssetName(event.target.value)}
          aria-label="素材名称"
        />
        <span className="tge-combo-badge">
          触发器组合 · {api.draft.label}@v{api.draft.version}
        </span>
        <span className="tge-spacer" />
        <span className={`tmx-issues${errors.length > 0 ? ' is-error' : ''}`}>
          {errors.length} 错误 / {api.issues.length - errors.length} 警告
        </span>
        <button type="button" className="btn" disabled={busy} onClick={onSave}>
          保存{assetId ? '新版本' : ''}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={onPublish}>
          保存并发布
        </button>
      </div>

      <div className="tmx-body">
        <aside className="tmx-left">
          <div className="tmx-panel-head">
            <span>内部触发器</span>
            <button type="button" className="icon-btn" title="新增内部触发器" onClick={api.addBody}>
              <Icon name="plus" size={13} />
            </button>
          </div>
          <div className="tmx-trigger-list">
            {api.draft.triggers.map((body) => (
              <div
                key={body.uid}
                className={`tmx-trigger-row${body.uid === api.draft.activeUid ? ' is-active' : ''}`}
                onClick={() => api.switchBody(body.uid)}
              >
                <span className="mono">{body.localId}</span>
                <span className="spacer" />
                <button
                  type="button"
                  className="icon-btn tmx-danger"
                  title="删除内部触发器"
                  onClick={(event) => {
                    event.stopPropagation();
                    api.removeBody(body.uid);
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))}
          </div>

          <div className="tmx-panel-head">组合信息</div>
          <label className="tmx-row">
            <span>显示名</span>
            <input
              className="tge-input"
              value={api.draft.label}
              onChange={(event) =>
                api.setDraft((draft) => ({ ...draft, label: event.target.value }))
              }
            />
          </label>
          <label className="tmx-row">
            <span>宏 id</span>
            <input
              className="tge-input mono"
              value={api.draft.id}
              onChange={(event) => api.setDraft((draft) => ({ ...draft, id: event.target.value }))}
            />
          </label>
          <label className="tmx-row">
            <span>说明</span>
            <input className="tge-input" value={description} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <label className="tmx-row">
            <span>标签</span>
            <input
              className="tge-input"
              value={tags.join(',')}
              onChange={(event) => setTags(event.target.value.split(',').map((tag) => tag.trim()).filter(Boolean))}
            />
          </label>
          <div className="tmx-note">
            组合内部 id / 文本 / 变量在导入地图时自动加「实例id/」前缀。
          </div>
        </aside>

        <main className="tmx-center">
          <TriggerEditor
            state={api.editor}
            dispatch={api.dispatch}
            profile={profile}
            issues={issues}
            mapView={null}
            header={header}
            slotRefs={api.draft.slots.map((slot) => slot.name)}
            holeOptions={api.holes.map((hole) => hole.name)}
            holeTypes={Object.fromEntries(api.holes.map((hole) => [hole.name, hole.types]))}
            slotLabels={Object.fromEntries(
              api.draft.slots.map((slot) => [slot.name, slot.label ?? slot.name]),
            )}
            createHole={api.createHole}
          />
        </main>

        <aside className="tmx-right">
          <TemplateEditor
            title="条件区展示"
            segments={api.draft.when}
            onChange={(segments) => api.setDraft((draft) => ({ ...draft, when: segments }))}
            holes={api.holes.map((hole) => hole.name)}
            slots={api.draft.slots}
          />
          <TemplateEditor
            title="效果区展示"
            segments={api.draft.then}
            onChange={(segments) => api.setDraft((draft) => ({ ...draft, then: segments }))}
            holes={api.holes.map((hole) => hole.name)}
            slots={api.draft.slots}
          />

          <SlotPanel api={api} />

          <div className="tmx-panel-head">参数洞</div>
          <div className="tmx-holes">
            {api.holes.length === 0 && <div className="tmx-note">还没有参数洞；在参数位选「新建参数洞」或点下面按钮。</div>}
            {api.holes.map((hole) => (
              <div key={hole.name} className="tmx-hole">
                <span className="mono">{hole.name}</span>
                <span className="tmx-hole-types">
                  {hole.orphan ? '未使用' : hole.types.join(' | ')}
                </span>
                {hole.types.length > 1 && (
                  <select
                    className="tge-input tge-select"
                    value={hole.type ?? ''}
                    onChange={(event) => api.setHoleDefault(hole.name, event.target.value || undefined)}
                  >
                    {hole.types.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
            <button type="button" className="btn sm" onClick={api.createHole}>
              <Icon name="plus" size={12} />新建参数洞
            </button>
          </div>

          <div className="tmx-panel-head">校验</div>
          <div className="tmx-validation">
            {api.buildError && <div className="is-error">{api.buildError}</div>}
            {api.issues.slice(0, 12).map((issue, index) => (
              <div key={`${issue.code}-${index}`} className={issue.severity === 'error' ? 'is-error' : ''}>
                {issue.severity === 'error' ? '错误' : '警告'}：{issue.message}
              </div>
            ))}
            {api.issues.length === 0 && !api.buildError && <div>无问题</div>}
          </div>
        </aside>
      </div>

      <div className={`toast${toast ? ' on' : ''}`} role="status">
        {toast?.message}
      </div>
    </div>
  );
}

function TemplateEditor({
  title,
  segments,
  onChange,
  holes,
  slots,
}: {
  title: string;
  segments: DisplaySegment[];
  onChange: (segments: DisplaySegment[]) => void;
  holes: string[];
  slots: SlotDef[];
}) {
  const update = (index: number, next: DisplaySegment): void => {
    const list = [...segments];
    list[index] = next;
    onChange(list);
  };
  return (
    <div className="tmx-template">
      <div className="tmx-panel-head">{title}</div>
      {segments.map((segment, index) => (
        <div className="tmx-seg" key={index}>
          <select
            className="tge-input tge-select"
            value={segment.kind === 'group' || segment.kind === 'firstUse' ? 'text' : segment.kind}
            onChange={(event) => {
              const kind = event.target.value;
              if (kind === 'text') update(index, { kind: 'text', text: '' });
              else if (kind === 'param') update(index, { kind: 'param', key: holes[0] ?? '' });
              else if (kind === 'slot') update(index, { kind: 'slot', name: slots[0]?.name ?? '' });
            }}
          >
            <option value="text">文本</option>
            <option value="param">参数</option>
            <option value="slot">槽位</option>
          </select>
          {segment.kind === 'text' && (
            <input
              className="tge-input"
              value={segment.text}
              onChange={(event) => update(index, { kind: 'text', text: event.target.value })}
            />
          )}
          {segment.kind === 'param' && (
            <select
              className="tge-input tge-select"
              value={segment.key}
              onChange={(event) => update(index, { kind: 'param', key: event.target.value })}
            >
              {holes.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {segment.kind === 'slot' && (
            <select
              className="tge-input tge-select"
              value={segment.name}
              onChange={(event) => update(index, { kind: 'slot', name: event.target.value })}
            >
              {slots.map((slot) => (
                <option key={slot.name} value={slot.name}>
                  {slot.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="tge-mini"
            title="删除段"
            onClick={() => onChange(segments.filter((_, at) => at !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <div className="tmx-seg-add">
        <button type="button" className="tge-mini" onClick={() => onChange([...segments, { kind: 'text', text: '' }])}>
          ＋文本
        </button>
        <button
          type="button"
          className="tge-mini"
          onClick={() => onChange([...segments, { kind: 'param', key: holes[0] ?? '' }])}
        >
          ＋参数
        </button>
        <button
          type="button"
          className="tge-mini"
          onClick={() => onChange([...segments, { kind: 'slot', name: slots[0]?.name ?? '' }])}
        >
          ＋槽位
        </button>
      </div>
    </div>
  );
}

function SlotPanel({ api }: { api: TriggerMacroApi }) {
  const add = (): void => {
    api.setDraft((draft) => {
      let index = draft.slots.length + 1;
      const used = new Set(draft.slots.map((slot) => slot.name));
      let name = `slot${index}`;
      while (used.has(name)) {
        index += 1;
        name = `slot${index}`;
      }
      return {
        ...draft,
        slots: [
          ...draft.slots,
          { name, label: `插槽${index}`, slotKind: 'effect', cardinality: 'list' },
        ],
      };
    });
  };
  const update = (name: string, patch: Partial<SlotDef>): void => {
    api.setDraft((draft) => ({
      ...draft,
      slots: draft.slots.map((slot) => (slot.name === name ? { ...slot, ...patch } : slot)),
    }));
  };
  return (
    <>
      <div className="tmx-panel-head">
        <span>插槽</span>
        <button type="button" className="icon-btn" title="新增插槽" onClick={add}>
          <Icon name="plus" size={13} />
        </button>
      </div>
      {api.draft.slots.map((slot) => (
        <div className="tmx-slot" key={slot.name}>
          <input
            className="tge-input mono"
            value={slot.name}
            onChange={(event) => update(slot.name, { name: event.target.value })}
          />
          <select
            className="tge-input tge-select"
            value={slot.slotKind}
            onChange={(event) => update(slot.name, { slotKind: event.target.value as 'condition' | 'effect' })}
          >
            <option value="condition">条件</option>
            <option value="effect">效果</option>
          </select>
          <select
            className="tge-input tge-select"
            value={slot.cardinality}
            onChange={(event) => update(slot.name, { cardinality: event.target.value as 'single' | 'list' })}
          >
            <option value="single">单个</option>
            <option value="list">列表</option>
          </select>
          <button
            type="button"
            className="tge-mini"
            title="删除插槽"
            onClick={() =>
              api.setDraft((draft) => ({ ...draft, slots: draft.slots.filter((entry) => entry.name !== slot.name) }))
            }
          >
            ×
          </button>
        </div>
      ))}
      {api.draft.slots.length === 0 && <div className="tmx-note">还没有插槽。插槽会成为实例编辑区的可拖放空位。</div>}
    </>
  );
}

export type { EditorIssue };
