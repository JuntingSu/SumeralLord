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
  /**
   * 地图宿主：排在本触发器之前的其它触发器已声明的文本 id。
   * 展示层的 firstUse 用它判断"同 id 只在首次出现处展示定义内容"。
   */
  textIdsBefore?: ReadonlySet<string>;
  /** 宏 profile 已有的参数洞注释（用于洞改名时的候选下拉） */
  holeOptions?: string[];
  /** 宏 profile：slot 内部名 → 展示注释 */
  slotLabels?: Record<string, string>;
  /** 宏 profile：洞注释 → 交集类型，用于改名候选的兼容过滤 */
  holeTypes?: Record<string, string[]>;
  /** 宏 profile：洞改名需同步全部出现位置与展示文本 */
  renameHole?: (from: string, to: string) => void;
  /** 宏 profile：新建参数洞并返回名字 */
  createHole?: () => string;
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
