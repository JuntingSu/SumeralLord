// 宏宿主：左栏宏导航、中栏五区、右栏宏元数据/display/校验。
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DisplaySegment, MacroDef, SlotDef, TypeId } from '@dl/shared';
import { deriveMacroHoles } from '@dl/shared';
import { formatDisplay } from '../../registry/display';
import { fromMacroDef, macroMetaOf } from '../model/from-shared';
import { createMacroProfile } from '../model/profile';
import { buildMacroDef } from '../model/to-shared';
import type { MacroMeta } from '../model/types';
import { createAllocator } from '../model/types';
import { createEditorState, editorReducer } from '../state/editor-reducer';
import { createMacroPickerHost } from '../pickers/macro-picker-host';
import { TriggerEditor } from '../ui/TriggerEditor';
import { useMacroCatalog } from '../ui/use-macro-catalog';

function displayPreview(display: MacroMeta['display']): string {
  return formatDisplay(display, {
    param: (key) => `{${key}}`,
    list: (key) => `{${key}}`,
    patch: () => '…',
    slot: (name) => `[${name}]`,
  });
}

export function MacroTriggerEditorHost({
  initial,
  onChange,
  assetId,
}: {
  initial: MacroDef;
  onChange: (macro: MacroDef) => void;
  assetId?: string | null;
}) {
  const init = useRef<{ doc: ReturnType<typeof fromMacroDef>['doc']; ids: ReturnType<typeof createAllocator>; meta: MacroMeta } | null>(
    null,
  );
  if (!init.current) {
    const ids = createAllocator();
    const parsed = fromMacroDef(initial, ids);
    init.current = { doc: parsed.doc, ids, meta: parsed.meta };
  }
  const [state, dispatch] = useReducer(editorReducer, undefined, () =>
    createEditorState(init.current!.doc, init.current!.ids),
  );
  const [meta, setMeta] = useState<MacroMeta>(init.current.meta);
  const pickers = useMemo(() => createMacroPickerHost(), []);
  const profile = useMemo(() => createMacroProfile(meta, pickers), [meta, pickers]);
  const issues = useMemo(() => profile.validate(state.doc, meta), [profile, state.doc, meta]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [macroError, setMacroError] = useState('');
  const catalog = useMacroCatalog(true);
  const navigate = useNavigate();

  useEffect(() => {
    try {
      const macro = profile.serialize(state.doc, meta) as MacroDef;
      setMacroError('');
      onChangeRef.current(macro);
    } catch (error) {
      setMacroError(error instanceof Error ? error.message : String(error));
    }
  }, [state.doc, meta, profile]);

  let holes: Array<{ name: string; types: TypeId[] }> = [];
  try {
    holes = deriveMacroHoles(buildMacroDef(state.doc, meta)).holes;
  } catch {
    holes = [];
  }

  const slotRefs = meta.slots.map((slot) => slot.name);

  return (
    <div className="tge-macro-layout">
      <aside className="tge-macro-nav">
        <div className="tge-macro-nav-head">我的宏</div>
        {catalog.loading && <div className="tge-nav-empty">加载中…</div>}
        {catalog.error && <div className="tge-nav-empty tge-error">{catalog.error}</div>}
        {!catalog.loading && !catalog.error && catalog.mine.length === 0 && catalog.subscribed.length === 0 && (
          <div className="tge-nav-empty">无可用宏</div>
        )}
        {catalog.mine.map((entry) => (
          <button
            key={`mine:${entry.assetId}`}
            type="button"
            className={`tge-nav-item${entry.assetId === assetId ? ' tge-nav-item-on' : ''}`}
            onClick={() => navigate(`/profile/assets/combo/${entry.assetId}/edit`)}
          >
            {entry.label}
            <span className="tge-nav-ver">v{entry.version}</span>
          </button>
        ))}
        {catalog.subscribed.length > 0 && <div className="tge-macro-nav-head">订阅</div>}
        {catalog.subscribed.map((entry) => (
          <button
            key={`sub:${entry.assetId}`}
            type="button"
            className={`tge-nav-item${entry.assetId === assetId ? ' tge-nav-item-on' : ''}`}
            onClick={() => navigate(`/profile/assets/combo/${entry.assetId}/edit`)}
          >
            {entry.label}
            <span className="tge-nav-ver">v{entry.version}</span>
          </button>
        ))}
      </aside>

      <div className="tge-macro-center">
        <TriggerEditor
          state={state}
          dispatch={dispatch}
          profile={profile}
          issues={issues}
          mapView={null}
          slotRefs={slotRefs}
        />
      </div>

      <aside className="tge-macro-meta">
        <div className="tge-meta-head">宏元数据</div>
        <label className="tge-meta-row">
          <span>id</span>
          <input
            className="tge-input"
            value={meta.id}
            onChange={(event) => setMeta({ ...meta, id: event.target.value })}
          />
        </label>
        <label className="tge-meta-row">
          <span>名称</span>
          <input
            className="tge-input"
            value={meta.display.label}
            onChange={(event) =>
              setMeta({ ...meta, display: { ...meta.display, label: event.target.value } })
            }
          />
        </label>
        <label className="tge-meta-row">
          <span>kind</span>
          <select
            className="tge-input tge-select"
            value={meta.kind}
            onChange={(event) => setMeta({ ...meta, kind: event.target.value as MacroMeta['kind'] })}
          >
            <option value="component">component</option>
            <option value="fragment">fragment</option>
          </select>
        </label>
        <label className="tge-meta-row">
          <span>family</span>
          <select
            className="tge-input tge-select"
            value={meta.family}
            onChange={(event) => setMeta({ ...meta, family: event.target.value as MacroMeta['family'] })}
          >
            <option value="condition">condition</option>
            <option value="effect">effect</option>
            <option value="value">value</option>
          </select>
        </label>

        <div className="tge-meta-head">slots</div>
        <SlotList meta={meta} onChange={setMeta} />

        {holes.length > 0 && (
          <>
            <div className="tge-meta-head">holeDefaults</div>
            {holes.map((hole) => (
              <label className="tge-meta-row" key={hole.name}>
                <span>{hole.name}</span>
                <select
                  className="tge-input tge-select"
                  value={meta.holeDefaults?.[hole.name] ?? hole.types[0] ?? ''}
                  onChange={(event) =>
                    setMeta({
                      ...meta,
                      holeDefaults: { ...(meta.holeDefaults ?? {}), [hole.name]: event.target.value },
                    })
                  }
                >
                  {hole.types.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </>
        )}

        <div className="tge-meta-head">display</div>
        <DisplayEditor meta={meta} onChange={setMeta} />
        <div className="tge-display-preview">{displayPreview(meta.display)}</div>

        <div className="tge-meta-head">校验</div>
        <div className={`tge-meta-issues${issues.some((issue) => issue.severity === 'error') ? ' tge-error' : ''}`}>
          {macroError && <div>{macroError}</div>}
          {issues.slice(0, 6).map((issue, index) => (
            <div key={`${issue.code}-${index}`}>
              {issue.severity === 'error' ? '错误' : '警告'}：{issue.message}
            </div>
          ))}
          {issues.length === 0 && !macroError && <div>无问题</div>}
        </div>
      </aside>
    </div>
  );
}

function SlotList({ meta, onChange }: { meta: MacroMeta; onChange(next: MacroMeta): void }) {
  const update = (index: number, patch: Partial<SlotDef>): void => {
    const slots = meta.slots.map((slot, at) => (at === index ? { ...slot, ...patch } : slot));
    onChange({ ...meta, slots });
  };
  const add = (): void => {
    let index = meta.slots.length + 1;
    while (meta.slots.some((slot) => slot.name === `slot_${index}`)) index += 1;
    onChange({
      ...meta,
      slots: [
        ...meta.slots,
        {
          name: `slot_${index}`,
          slotKind: meta.family === 'condition' ? 'condition' : 'effect',
          cardinality: 'list',
        },
      ],
    });
  };
  return (
    <>
      {meta.slots.map((slot, index) => (
        <div className="tge-slot-def" key={`${slot.name}-${index}`}>
          <input
            className="tge-input"
            value={slot.name}
            onChange={(event) => update(index, { name: event.target.value })}
          />
          <select
            className="tge-input tge-select"
            value={slot.slotKind}
            onChange={(event) => update(index, { slotKind: event.target.value as 'condition' | 'effect' })}
          >
            <option value="condition">条件</option>
            <option value="effect">效果</option>
          </select>
          <select
            className="tge-input tge-select"
            value={slot.cardinality}
            onChange={(event) => update(index, { cardinality: event.target.value as 'single' | 'list' })}
          >
            <option value="single">单个</option>
            <option value="list">列表</option>
          </select>
          <button
            type="button"
            className="tge-mini"
            title="删除槽"
            onClick={() => onChange({ ...meta, slots: meta.slots.filter((_, at) => at !== index) })}
          >
            ×
          </button>
        </div>
      ))}
      <button type="button" className="tge-mini" onClick={add}>
        ＋ 添加槽
      </button>
    </>
  );
}

function DisplayEditor({ meta, onChange }: { meta: MacroMeta; onChange(next: MacroMeta): void }) {
  const segments = meta.display.template;
  const setSegments = (next: DisplaySegment[]): void =>
    onChange({ ...meta, display: { ...meta.display, template: next } });
  return (
    <>
      {segments.map((segment, index) => (
        <div className="tge-seg-row" key={index}>
          <select
            className="tge-input tge-select"
            value={segment.kind}
            onChange={(event) => {
              const kind = event.target.value as DisplaySegment['kind'];
              const next = [...segments];
              if (kind === 'text') next[index] = { kind: 'text', text: '' };
              else if (kind === 'param') next[index] = { kind: 'param', key: meta.slots[0]?.name ?? 'param' };
              else if (kind === 'slot') next[index] = { kind: 'slot', name: meta.slots[0]?.name ?? 'slot' };
              setSegments(next);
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
              onChange={(event) => {
                const next = [...segments];
                next[index] = { kind: 'text', text: event.target.value };
                setSegments(next);
              }}
            />
          )}
          {segment.kind === 'param' && (
            <input
              className="tge-input"
              value={segment.key}
              onChange={(event) => {
                const next = [...segments];
                next[index] = { kind: 'param', key: event.target.value };
                setSegments(next);
              }}
            />
          )}
          {segment.kind === 'slot' && (
            <input
              className="tge-input"
              value={segment.name}
              onChange={(event) => {
                const next = [...segments];
                next[index] = { kind: 'slot', name: event.target.value };
                setSegments(next);
              }}
            />
          )}
          <button
            type="button"
            className="tge-mini"
            title="删除段"
            onClick={() => setSegments(segments.filter((_, at) => at !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <div className="tge-seg-add">
        <button type="button" className="tge-mini" onClick={() => setSegments([...segments, { kind: 'text', text: '文本' }])}>
          ＋文本
        </button>
        <button
          type="button"
          className="tge-mini"
          onClick={() => setSegments([...segments, { kind: 'param', key: 'param' }])}
        >
          ＋参数
        </button>
        <button
          type="button"
          className="tge-mini"
          onClick={() => setSegments([...segments, { kind: 'slot', name: meta.slots[0]?.name ?? 'slot' }])}
        >
          ＋槽位
        </button>
      </div>
    </>
  );
}

export { macroMetaOf };
