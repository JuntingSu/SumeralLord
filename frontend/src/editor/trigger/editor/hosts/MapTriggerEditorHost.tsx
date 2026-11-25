// 地图宿主：剧本模式右栏的五区编辑器；左侧触发器树由 studio/TriggerListPanel 负责。
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { MapView, TriggerDefV4 } from '@dl/shared';
import { useEditorStore } from '../../../store/editorStore';
import { createMapPickerHost } from '../pickers/map-picker-host';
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
  const triggerIds = useMemo(
    () => [...new Set([...(map?.triggers ?? []).map((trigger) => trigger.id), metaState.id])],
    [map, metaState.id],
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
          containsTile: () => false,
        },
        triggerIds,
        textIds: [],
        varIds: [],
        macros: state.doc.macros,
        anchor: metaState.anchor,
      });
    }
    return createMapProfile({
      pickers,
      mapView,
      triggerIds,
      textIds: mapView.texts().map((option) => String(option.value)),
      varIds: mapView.vars().map((option) => String(option.value)),
      macros: state.doc.macros,
      anchor: metaState.anchor,
    });
  }, [mapView, pickers, triggerIds, state.doc.macros, metaState.anchor]);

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
      <label>
        锚点
        <button
          type="button"
          className="tge-mini"
          title="选择 relativeTile 的锚点地块"
          onClick={() => {
            void pickers.pickTile().then((tile) => {
              if (tile !== null) patchMeta({ anchor: tile });
            });
          }}
        >
          {metaState.anchor !== undefined ? `#${metaState.anchor}` : '选择'}
        </button>
        {metaState.anchor !== undefined && (
          <button type="button" className="tge-mini" onClick={() => patchMeta({ anchor: undefined })}>
            清除
          </button>
        )}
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
      anchor={metaState.anchor}
      header={header}
      submitLabel="提交触发器"
      onSubmit={submit}
    />
  );
}
