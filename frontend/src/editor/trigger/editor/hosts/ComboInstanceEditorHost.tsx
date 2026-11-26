// 组合宏实例宿主：条件区 / 效果区由组合宏的 when/then 模板驱动；
// 根结构不可增删，只允许填 hole 参数与拖入 slot 内容。
import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { MapView, TriggerEntryV4, TriggerMacroDef } from '@dl/shared';
import { expandTriggerEntries } from '@dl/shared';
import { useEditorStore } from '../../../store/editorStore';
import { createMapPickerHost } from '../pickers/map-picker-host';
import { buildEditorMapView } from '../model/map-view';
import { createComboInstanceProfile } from '../model/profile';
import { defaultValueFor } from '../model/param-types';
import {
  COMBO_INSTANCE_UID,
  comboDisplay,
  comboHoleParams,
  comboInstanceNode,
  comboSlotDefs,
} from '../model/combo-instance';
import type { EditorDoc, TriggerMeta, UidAllocator } from '../model/types';
import { createEditorState, editorReducer } from '../state/editor-reducer';
import { useMapTriggerSession } from '../state/map-session';
import { DragProvider } from '../ui/DragLayer';
import { EditorProvider } from '../ui/context';
import { PickerModals } from '../ui/PickerModals';
import { Sentence } from '../ui/Sentence';
import { Icon } from '../../../../components/Icon';
import '../pickers/builtin-inputs';
import '../ui/editor.css';

export function ComboInstanceEditorHost() {
  const editing = useMapTriggerSession((state) => state.editing);
  const doc = useMapTriggerSession((state) => state.doc);
  const meta = useMapTriggerSession((state) => state.meta);
  const ids = useMapTriggerSession((state) => state.ids);
  const macro = useMapTriggerSession((state) => state.comboMacro);
  const cancelEdit = useMapTriggerSession((state) => state.cancelEdit);

  if (!editing || !doc || !meta || !ids) {
    return <div className="tge-root tge-root-empty">在左侧新建或选择一个触发器开始编辑。</div>;
  }
  if (!macro) {
    return (
      <div className="tge-root tge-root-empty tge-combo-missing">
        <p>
          <Icon name="warn" size={14} /> 缺少组合宏定义（{editing.id} 引用的宏未内嵌到地图）。
        </p>
        <p className="tge-hint">请重新从素材库导入同版本组合，或删除该实例。</p>
        <button type="button" className="tge-mini" onClick={cancelEdit}>
          关闭
        </button>
      </div>
    );
  }
  return <ComboSessionEditor key={editing.id} doc={doc} meta={meta} ids={ids} macro={macro} />;
}

function ComboSessionEditor({
  doc,
  meta,
  ids,
  macro,
}: {
  doc: EditorDoc;
  meta: TriggerMeta;
  ids: UidAllocator;
  macro: TriggerMacroDef;
}) {
  const [state, dispatch] = useReducer(editorReducer, undefined, () => createEditorState(doc, ids));
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const mapViewRef = useRef<MapView | null>(null);
  const seeded = useRef(false);
  const cancelEdit = useMapTriggerSession((s) => s.cancelEdit);
  const commitTrigger = useMapTriggerSession((s) => s.commitTrigger);

  const mapView = useMemo(
    () => (map ? buildEditorMapView(map) : null),
    [map, mapVersion],
  );
  mapViewRef.current = mapView;
  const pickers = useMemo(() => createMapPickerHost(() => mapViewRef.current), []);

  const expanded = useMemo(
    () => expandTriggerEntries(map?.triggers ?? [], map?.macros ?? []).triggers,
    [map, mapVersion],
  );
  const triggerIds = useMemo(
    () => [...new Set([...expanded.map((trigger) => trigger.id), meta.id])],
    [expanded, meta.id],
  );
  const textIds = useMemo(() => (mapView ? mapView.texts().map((option) => String(option.value)) : []), [mapView]);
  const varIds = useMemo(() => (mapView ? mapView.vars().map((option) => String(option.value)) : []), [mapView]);

  const profile = useMemo(
    () =>
      createComboInstanceProfile({
        pickers,
        macro,
        mapView,
        triggerIds,
        textIds,
        varIds,
        macros: state.doc.macros,
        entries: (map?.triggers ?? []) as TriggerEntryV4[],
      }),
    [pickers, macro, mapView, triggerIds, textIds, varIds, state.doc.macros, map],
  );

  const issues = useMemo(() => profile.validate(state.doc, meta), [profile, state.doc, meta]);
  const errors = issues.filter((issue) => issue.severity === 'error');
  const node = comboInstanceNode(state.doc);
  const display = comboDisplay(macro);
  const holeParams = useMemo(() => comboHoleParams(macro), [macro]);
  const holes = useMemo(() => new Set(holeParams.map((param) => param.key)), [holeParams]);
  const slots = comboSlotDefs(macro);
  const conditionSlots = slots.filter((slot) => slot.slotKind === 'condition');
  const effectSlots = slots.filter((slot) => slot.slotKind === 'effect');

  useEffect(() => {
    if (!node || seeded.current) return;
    // 仅首次进入时给必填参数补默认值，避免一进来就是一片红色；之后不再干预用户输入。
    const missing = holeParams.filter((param) => node.params[param.key] === undefined);
    seeded.current = true;
    for (const param of missing) {
      const type = param.type.kind === 'static' ? param.type.defaultType ?? param.type.accepted[0] : undefined;
      if (!type) continue;
      dispatch({
        type: 'setParam',
        uid: COMBO_INSTANCE_UID,
        path: param.key,
        value: { kind: 'literal', type, value: defaultValueFor(type, mapView) },
      });
    }
  }, [node, holeParams, mapView]);

  const submit = (): void => {
    const current = profile.validate(state.doc, meta);
    const firstError = current.find((issue) => issue.severity === 'error');
    if (firstError) {
      dispatch({ type: 'setHint', text: firstError.message, error: true });
      return;
    }
    try {
      const instance = profile.serialize(state.doc, meta) as TriggerEntryV4;
      commitTrigger(instance, meta, state.doc.macros);
    } catch (error) {
      dispatch({ type: 'setHint', text: error instanceof Error ? error.message : String(error), error: true });
    }
  };

  if (!node) {
    return <div className="tge-root tge-root-empty">组合实例编辑状态丢失，请关闭后重新打开。</div>;
  }

  return (
    <EditorProvider
      value={{
        state,
        dispatch,
        profile,
        issues,
        mapView,
        readOnly: false,
        slotRefs: [],
        textIdsBefore: undefined,
      }}
    >
      <DragProvider>
        <div className="tge-root tge-combo">
          <div className="tge-header">
            <strong>{meta.id}</strong>
            <span className="tge-combo-badge">
              组合 · {macro.display.label}@{macro.version}
            </span>
            <span className="tge-spacer" />
            <button type="button" className="tge-mini" onClick={cancelEdit}>
              取消
            </button>
          </div>

          <section className="tge-combo-zone">
            <div className="tge-combo-zone-head">
              <span className="cn">条件</span>
              <span className="tge-combo-zone-note">由组合声明，不可新增</span>
            </div>
            <Sentence
              node={node}
              display={display.when.template.length > 0 ? display.when : undefined}
              params={holeParams}
              slots={conditionSlots}
              focus={false}
              allowRemove
              fallback="组合未声明条件文本"
            />
          </section>

          <section className="tge-combo-zone">
            <div className="tge-combo-zone-head">
              <span className="cn">效果</span>
              <span className="tge-combo-zone-note">由组合声明，不可新增</span>
            </div>
            <Sentence
              node={node}
              display={display.then.template.length > 0 ? display.then : undefined}
              params={holeParams}
              slots={effectSlots}
              focus={false}
              allowRemove
              fallback="组合未声明效果文本"
            />
          </section>

          <p className="tge-combo-hint">
            组合内部的触发器 / 文本 / 变量会带上「{meta.id}/」前缀；同版本可重复导入互不冲突。
            {holes.size > 0 ? ` 参数洞 ${holes.size} 个。` : ''}
          </p>

          {state.hint && (
            <div className={`tge-hint${state.hintError ? ' tge-error' : ''}`}>{state.hint}</div>
          )}

          <footer className="tge-footer">
            <span style={{ marginRight: 'auto' }}>
              <button
                type="button"
                className={`tge-issue-count${errors.length > 0 ? ' tge-error' : ''}`}
                title={issues.length > 0 ? issues.map((issue) => issue.message).join('\n') : '无问题'}
                disabled={issues.length === 0}
              >
                {errors.length} 错误 / {issues.length - errors.length} 警告
              </button>
            </span>
            <button type="button" className="tge-submit" disabled={errors.length > 0} onClick={submit}>
              提交组合
            </button>
          </footer>
          <PickerModals />
        </div>
      </DragProvider>
    </EditorProvider>
  );
}
