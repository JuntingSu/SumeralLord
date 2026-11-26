// 地图宿主：剧本模式右栏的五区编辑器；左侧触发器树由 studio/TriggerListPanel 负责。
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { MapView, TriggerDefV4 } from '@dl/shared';
import { expandTriggerEntries } from '@dl/shared';
import { useEditorStore } from '../../../store/editorStore';
import { createMapPickerHost } from '../pickers/map-picker-host';
import { collectTriggerTextIds } from '../model/first-use';
import { buildEditorMapView } from '../model/map-view';
import { createMapProfile } from '../model/profile';
import { buildTriggerDef } from '../model/to-shared';
import type { EditorDoc, TriggerMeta, UidAllocator } from '../model/types';
import { createEditorState, editorReducer } from '../state/editor-reducer';
import { useMapTriggerSession } from '../state/map-session';
import { TriggerEditor } from '../ui/TriggerEditor';

export function MapTriggerEditorHost() {
  const editing = useMapTriggerSession((state) => state.editing);
  const doc = useMapTriggerSession((state) => state.doc);
  const meta = useMapTriggerSession((state) => state.meta);
  const ids = useMapTriggerSession((state) => state.ids);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const editorId = useEditorStore((s) => s.editorId);

  useEffect(() => {
    useMapTriggerSession.getState().initForMap();
  }, [mapVersion, editorId]);

  if (!editing || !doc || !meta || !ids) {
    return <div className="tge-root tge-root-empty">在左侧新建或选择一个触发器开始编辑。</div>;
  }
  const key = editing.isNew ? `new:${editing.id}` : `edit:${editing.id}`;
  return <MapSessionEditor key={key} doc={doc} meta={meta} ids={ids} />;
}

function MapSessionEditor({
  doc,
  meta,
  ids,
}: {
  doc: EditorDoc;
  meta: TriggerMeta;
  ids: UidAllocator;
}) {
  const [state, dispatch] = useReducer(editorReducer, undefined, () => createEditorState(doc, ids));
  const [metaState, setMetaState] = useState<TriggerMeta>(meta);
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const mapViewRef = useRef<MapView | null>(null);

  useEffect(() => {
    setMetaState(meta);
  }, [meta]);

  const def = useMemo(() => {
    try {
      return buildTriggerDef(state.doc, metaState);
    } catch {
      return undefined;
    }
  }, [state.doc, metaState]);

  const mapView = useMemo(
    () => (map ? buildEditorMapView(map, def) : null),
    [map, mapVersion, def],
  );
  mapViewRef.current = mapView;

  const pickers = useMemo(() => createMapPickerHost(() => mapViewRef.current), []);

  /**
   * 命名空间 = 整张地图：排在本触发器之前的触发器已声明的文本 id。
   * 当前触发器由草稿代表，所以遇到它的旧副本就停止（后面的触发器排在它之后，不算"先出现"）。
   * 组合实例先展平，这样内部触发器声明的文本 id 也进入命名空间。
   */
  const expandedTriggers = useMemo(
    () => expandTriggerEntries(map?.triggers ?? [], map?.macros ?? []).triggers,
    [map, mapVersion],
  );
  const textIdsBefore = useMemo(() => {
    const ids = new Set<string>();
    for (const trigger of expandedTriggers) {
      if (trigger.id === metaState.id) break;
      collectTriggerTextIds(trigger, ids);
    }
    return ids;
  }, [expandedTriggers, metaState.id]);
  const triggerIds = useMemo(
    () => [...new Set([...expandedTriggers.map((trigger) => trigger.id), metaState.id])],
    [expandedTriggers, metaState.id],
  );
  const profile = useMemo(() => {
    if (!mapView) {
      return createMapProfile({
        pickers,
        mapView: {
          seats: () => [],
          teams: () => [],
          flags: () => [],
          terrains: () => [],
          tiles: () => [],
          triggers: () => [],
          texts: () => [],
          vars: () => [],
          valueCids: () => [],
          paths: () => [],
          geometry: () => ({ rows: 0, columns: 0, cylindrical: false }),
          containsTile: () => false,
        },
        triggerIds,
        textIds: [],
        varIds: [],
        macros: state.doc.macros,
      });
    }
    return createMapProfile({
      pickers,
      mapView,
      triggerIds,
      textIds: mapView.texts().map((option) => String(option.value)),
      varIds: mapView.vars().map((option) => String(option.value)),
      macros: state.doc.macros,
    });
  }, [mapView, pickers, triggerIds, state.doc.macros]);

  const issues = useMemo(() => profile.validate(state.doc, metaState), [profile, state.doc, metaState]);

  const patchMeta = (patch: Partial<TriggerMeta>): void => {
    setMetaState((previous) => ({ ...previous, ...patch }));
    useMapTriggerSession.getState().updateMeta(patch);
  };

  const submit = (): void => {
    const current = profile.validate(state.doc, metaState);
    const firstError = current.find((issue) => issue.severity === 'error');
    if (firstError) {
      dispatch({ type: 'setHint', text: firstError.message, error: true });
      return;
    }
    try {
      const next = profile.serialize(state.doc, metaState) as TriggerDefV4;
      useMapTriggerSession.getState().commitTrigger(next, metaState, state.doc.macros);
    } catch (error) {
      dispatch({ type: 'setHint', text: error instanceof Error ? error.message : String(error), error: true });
    }
  };

  const header = (
    <>
      <strong>{metaState.id}</strong>
      <label>
        优先级
        <input
          className="tge-input"
          style={{ width: 52 }}
          type="number"
          value={metaState.priority}
          onChange={(event) => patchMeta({ priority: Number(event.target.value) })}
        />
      </label>
      <select
        className="tge-input tge-select"
        value={metaState.once ? 'once' : 'repeat'}
        onChange={(event) => patchMeta({ once: event.target.value === 'once' })}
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
          value={metaState.delay?.amount ?? 0}
          onChange={(event) =>
            patchMeta({
              delay: { amount: Number(event.target.value), unit: metaState.delay?.unit ?? 'intent' },
            })
          }
        />
        <select
          className="tge-input tge-select"
          value={metaState.delay?.unit ?? 'intent'}
          onChange={(event) =>
            patchMeta({
              delay: {
                amount: metaState.delay?.amount ?? 0,
                unit: event.target.value as 'intent' | 'turn' | 'round',
              },
            })
          }
        >
          <option value="intent">意图</option>
          <option value="turn">回合</option>
          <option value="round">轮次</option>
        </select>
      </label>
      <span className="tge-spacer" />
      <button type="button" className="tge-mini" onClick={() => useMapTriggerSession.getState().cancelEdit()}>
        取消
      </button>
    </>
  );

  return (
    <TriggerEditor
      state={state}
      dispatch={dispatch}
      profile={profile}
      issues={issues}
      mapView={mapView}
      header={header}
      textIdsBefore={textIdsBefore}
      submitLabel="提交触发器"
      onSubmit={submit}
    />
  );
}
