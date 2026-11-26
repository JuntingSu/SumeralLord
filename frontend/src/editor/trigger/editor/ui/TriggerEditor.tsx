// 五区单列外壳：header（宿主提供）+ 新建区 + 区域 + 状态栏/提交。
import { useEffect, useRef, type Dispatch, type ReactNode } from 'react';
import type { MapView } from '@dl/shared';
import type { EditorProfile } from '../model/profile';
import type { EditorIssue } from '../model/types';
import type { EditorAction, EditorState } from '../state/editor-reducer';
import { ComponentPicker } from './ComponentPicker';
import { ConditionArea } from './ConditionArea';
import { EffectArea } from './EffectArea';
import { DragProvider } from './DragLayer';
import { EditorProvider } from './context';
import { FreeArea } from './FreeArea';
import { PickerModals } from './PickerModals';
import { ValueEditor } from './ValueEditor';
import '../pickers/builtin-inputs';
import './editor.css';

export interface TriggerEditorProps {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  profile: EditorProfile;
  issues: EditorIssue[];
  mapView: MapView | null;
  readOnly?: boolean;
  header?: ReactNode;
  submitLabel?: string;
  onSubmit?: () => void;
  submitDisabled?: boolean;
  slotRefs?: string[];
  /** 地图宿主：排在本触发器之前的其它触发器已声明的文本 id（firstUse 判定用）。 */
  textIdsBefore?: ReadonlySet<string>;
  bodyOnly?: boolean;
  /** 宏 profile：参数洞候选 / 类型 / 槽注释 / 新建洞（触发器组合内部触发器用） */
  holeOptions?: string[];
  holeTypes?: Record<string, string[]>;
  slotLabels?: Record<string, string>;
  createHole?: () => string;
  renameHole?: (from: string, to: string) => void;
}

export function TriggerEditor({
  state,
  dispatch,
  profile,
  issues,
  mapView,
  readOnly = false,
  header,
  submitLabel,
  onSubmit,
  submitDisabled,
  slotRefs = [],
  textIdsBefore,
  bodyOnly = false,
  holeOptions,
  holeTypes,
  slotLabels,
  createHole,
  renameHole,
}: TriggerEditorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const warnings = issues.length - errors;

  useEffect(() => {
    const root = rootRef.current;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      const root = rootRef.current;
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
        event.stopPropagation();
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        event.stopPropagation();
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

  const locateFirstError = (): void => {
    const first = issues.find((issue) => issue.nodeUid);
    if (!first?.nodeUid) return;
    const element = rootRef.current?.querySelector(`[data-uid="${first.nodeUid}"]`);
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const body = (
    <div className="tge-root" ref={rootRef} tabIndex={-1}>
      {header && <div className="tge-header">{header}</div>}
      {!bodyOnly && <ComponentPicker />}

      {profile.showValueBody ? (
        <>
          <ValueEditor bodyOnly />
          <FreeArea />
        </>
      ) : (
        <>
          {profile.showConditionArea && <ConditionArea />}
          {profile.showEffectArea && <EffectArea />}
          <FreeArea />
          <ValueEditor />
        </>
      )}

      {state.hint && (
        <div className={`tge-hint${state.hintError ? ' tge-error' : ''}`}>{state.hint}</div>
      )}

      <footer className="tge-footer">
        <button
          type="button"
          className={`tge-issue-count${errors > 0 ? ' tge-error' : ''}`}
          title={issues.length > 0 ? issues.map((issue) => issue.message).join('\n') : '无问题'}
          disabled={issues.length === 0}
          onClick={locateFirstError}
        >
          {errors} 错误 / {warnings} 警告
        </button>
        {onSubmit && (
          <button
            type="button"
            className="tge-submit"
            disabled={readOnly || errors > 0 || submitDisabled}
            onClick={onSubmit}
          >
            {submitLabel ?? '提交'}
          </button>
        )}
      </footer>
      <PickerModals />
    </div>
  );

  const value = {
    state,
    dispatch,
    profile,
    issues,
    mapView,
    readOnly,
    slotRefs,
    textIdsBefore,
    ...(holeOptions ? { holeOptions } : {}),
    ...(holeTypes ? { holeTypes } : {}),
    ...(slotLabels ? { slotLabels } : {}),
    ...(createHole ? { createHole } : {}),
    ...(renameHole ? { renameHole } : {}),
  };
  return (
    <EditorProvider value={value}>
      <DragProvider>{body}</DragProvider>
    </EditorProvider>
  );
}
