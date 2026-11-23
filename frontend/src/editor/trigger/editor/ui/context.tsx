// 五区共享上下文：避免层层传 state/dispatch/profile/issues。
import { createContext, useContext, type Dispatch, type ReactNode } from 'react';
import type { MapView } from '@dl/shared';
import type { EditorProfile } from '../model/profile';
import type { EditorIssue } from '../model/types';
import type { EditorAction, EditorState } from '../state/editor-reducer';

export interface EditorUiValue {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  profile: EditorProfile;
  issues: EditorIssue[];
  mapView: MapView | null;
  readOnly: boolean;
  /** 宏 profile 可用的槽引用名；其它 profile 为空 */
  slotRefs: string[];
}

const EditorUiContext = createContext<EditorUiValue | null>(null);

export function EditorProvider({ value, children }: { value: EditorUiValue; children: ReactNode }) {
  return <EditorUiContext.Provider value={value}>{children}</EditorUiContext.Provider>;
}

export function useEditorUi(): EditorUiValue {
  const value = useContext(EditorUiContext);
  if (!value) throw new Error('useEditorUi 必须在 EditorProvider 内使用');
  return value;
}

export function useNodeIssues(uid: string | undefined): EditorIssue[] {
  const { issues } = useEditorUi();
  if (!uid) return [];
  return issues.filter((issue) => issue.nodeUid === uid);
}

export function useParamIssues(uid: string, path: string): EditorIssue[] {
  const { issues } = useEditorUi();
  return issues.filter((issue) => issue.nodeUid === uid && issue.paramPath === path);
}
