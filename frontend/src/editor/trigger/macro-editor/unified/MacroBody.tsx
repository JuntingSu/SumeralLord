// 宏体列：新建组件条 + 当/则/值/游离四块；禁用块收成一条短条，把高度让给可编辑区。
import { useEffect, useRef, type Dispatch, type ReactNode } from 'react';
import type { MapView } from '@dl/shared';
import type { EditorProfile } from '../../editor/model/profile';
import type { EditorIssue } from '../../editor/model/types';
import type { EditorAction, EditorState } from '../../editor/state/editor-reducer';
import { ConditionArea } from '../../editor/ui/ConditionArea';
import { EffectArea } from '../../editor/ui/EffectArea';
import { FreeArea } from '../../editor/ui/FreeArea';
import { DragProvider } from '../../editor/ui/DragLayer';
import { PickerModals } from '../../editor/ui/PickerModals';
import { EditorProvider } from '../../editor/ui/context';
import { Icon } from '../../../../components/Icon';

export interface MacroBodyProps {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  profile: EditorProfile;
  issues: EditorIssue[];
  mapView: MapView | null;
  header: ReactNode;
  picker: ReactNode;
  /** 值区（符号坞） */
  values: ReactNode;
  showCondition: boolean;
  showEffect: boolean;
  conditionLockedReason?: string;
  effectLockedReason?: string;
  slotRefs: readonly string[];
  holeOptions: readonly string[];
  holeTypes: Record<string, string[]>;
  slotLabels: Record<string, string>;
  createHole?: () => string;
  renameHole?: (from: string, to: string) => void;
  textIdsBefore?: ReadonlySet<string>;
}

export function MacroBody({
  state,
  dispatch,
  profile,
  issues,
  mapView,
  header,
  picker,
  values,
  showCondition,
  showEffect,
  conditionLockedReason = '这个形态没有条件区',
  effectLockedReason = '这个形态没有效果区',
  slotRefs,
  holeOptions,
  holeTypes,
  slotLabels,
  createHole,
  renameHole,
  textIdsBefore,
}: MacroBodyProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      const root = scrollRef.current;
      if (!root) return;
      const active = document.activeElement;
      if (!active || !root.contains(active)) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        dispatch({ type: 'redo' });
        return;
      }
      if (event.key === 'Delete' && state.doc.selection.valueUid) {
        event.preventDefault();
        dispatch({ type: 'removeNode', uid: state.doc.selection.valueUid });
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [dispatch, state.doc.selection.valueUid]);

  return (
    <EditorProvider
      value={{
        state,
        dispatch,
        profile,
        issues,
        mapView,
        readOnly: false,
        slotRefs: [...slotRefs],
        textIdsBefore,
        holeOptions: [...holeOptions],
        holeTypes,
        slotLabels,
        ...(createHole ? { createHole } : {}),
        ...(renameHole ? { renameHole } : {}),
      }}
    >
      <DragProvider>
        <main className="u-center" data-component="MacroBody">
          <div className="u-cv-head">{header}</div>
          <div className="u-cv-scroll" ref={scrollRef}>
            {picker}

            {showCondition ? (
              <ConditionArea />
            ) : (
              <LockedZone label="当" en="WHEN" reason={conditionLockedReason} />
            )}

            {showEffect ? (
              <EffectArea />
            ) : (
              <LockedZone label="则" en="THEN" reason={effectLockedReason} />
            )}

            <FreeArea />

            <section className="u-zone u-zone-values" aria-label="值、参数洞与插槽">
              {values}
            </section>
          </div>
          <PickerModals />
        </main>
      </DragProvider>
    </EditorProvider>
  );
}

/** 禁用区：只剩一条 42px 短条，锁 + 原因，不占编辑高度。 */
export function LockedZone({ label, en, reason }: { label: string; en: string; reason: string }) {
  return (
    <section className="tge-region u-zone-locked" aria-disabled="true" title={reason}>
      <div className="tge-region-head u-zone-locked-head">
        <span className="u-zone-label">{label}</span>
        <span className="u-zone-en">{en}</span>
        <span className="u-lock-chip">
          <Icon name="lock" size={11} />
          {reason}
        </span>
      </div>
    </section>
  );
}
