// 触发器工作区上下文：让同一套触发器 UI 同时服务地图编辑器和触发器组合编辑器。
// 没有 Provider 时回落到地图版 workspace-store，地图编辑器行为保持不变。
import { createContext, useContext, type ReactNode } from 'react';
import type { AssetMeta, MapFileData } from '@dl/shared';
import { useEditorStore } from '../store/editorStore';
import { triggerRuntime, useTriggerWorkspace } from './workspace-store';

export interface TriggerWorkspaceRuntime {
  model: any;
  build: any;
  paramsHelper: any;
}

/** 共享触发器 UI 用到的工作区字段/动作；组合 store 在此之上还有自己的扩展字段 */
export interface TriggerWorkspaceUiState {
  version: number;
  editing: any;
  cond: any[];
  eff: any[];
  free: any[];
  freeValues: any[];
  hint: string;
  hintError: boolean;
  errorCid: string | null;
  pick: any;
  dialog: any;
  ctxMenu: any;
  folders?: any[];
  folderTriggers?: any;
  addNode: (...args: any[]) => void;
  removeNode: (uid: number) => void;
  copyNode: (uid: number) => void;
  moveNode: (...args: any[]) => void;
  updateNode: (uid: number, fn: (node: any) => void) => void;
  updateParam: (uid: number, key: string, value: string) => void;
  setPatchKey: (uid: number, key: string) => void;
  setNodeRef: (uid: number, key: string, comp: any) => void;
  setChoiceOptions: (uid: number, options: string[]) => void;
  addFreeValue: (comp: any) => void;
  updateFreeValue: (index: number, comp: any) => void;
  duplicateFreeValue: (index: number) => void;
  removeFreeValue: (index: number) => void;
  setHint: (text: string, isError?: boolean) => void;
  bump: () => void;
  armPick: (
    kind: any,
    label: string,
    onValue: (value: string | number) => void,
    anchor?: HTMLElement | null,
  ) => void;
  cancelPick: () => void;
  openTextDialog: (uid: number, key: string) => void;
  openOrderDialog: (uid: number, key: string) => void;
  closeDialog: () => void;
  setCtxMenu: (menu: any) => void;
  pickText: (id: string) => void;
  submit: () => boolean;
  cancelEdit: () => void;
  setEditingMeta: (partial: any) => void;
}

export type TriggerWorkspaceState = TriggerWorkspaceUiState & Record<string, any>;

export interface TriggerWorkspaceStoreLike {
  getState: () => TriggerWorkspaceState;
}

export interface TriggerWorkspaceEnv {
  /** zustand hook；同时提供 getState() */
  store: any;
  runtime: TriggerWorkspaceRuntime;
  map: MapFileData | null;
  terrainMeta: Record<number, AssetMeta>;
  /** true = 没有地图上下文，座位/地块/触发器 id 只做结构校验 */
  relaxed: boolean;
}

const TriggerWorkspaceContext = createContext<TriggerWorkspaceEnv | null>(null);

export function TriggerWorkspaceProvider({
  value,
  children,
}: {
  value: TriggerWorkspaceEnv;
  children: ReactNode;
}) {
  return (
    <TriggerWorkspaceContext.Provider value={value}>
      {children}
    </TriggerWorkspaceContext.Provider>
  );
}

function useDefaultEnv(): TriggerWorkspaceEnv {
  const map = useEditorStore((s) => s.map);
  const terrainMeta = useEditorStore((s) => s.terrainMeta);
  return {
    store: useTriggerWorkspace,
    runtime: triggerRuntime,
    map,
    terrainMeta,
    relaxed: false,
  };
}

export function useWorkspaceEnv(): TriggerWorkspaceEnv {
  const ctx = useContext(TriggerWorkspaceContext);
  // hook 必须无条件调用；有 Provider 时只是多订阅一次地图状态。
  const fallback = useDefaultEnv();
  return ctx ?? fallback;
}

export function useWorkspace<T>(selector: (state: TriggerWorkspaceState) => T): T {
  const env = useWorkspaceEnv();
  return env.store(selector) as T;
}

export function useWorkspaceStore(): TriggerWorkspaceStoreLike {
  return useWorkspaceEnv().store as TriggerWorkspaceStoreLike;
}

export function useWorkspaceRuntime(): TriggerWorkspaceRuntime {
  return useWorkspaceEnv().runtime;
}

export function useWorkspaceMap(): MapFileData | null {
  return useWorkspaceEnv().map;
}

export function useWorkspaceTerrainMeta(): Record<number, AssetMeta> {
  return useWorkspaceEnv().terrainMeta;
}

export function useRelaxedWorkspace(): boolean {
  return useWorkspaceEnv().relaxed;
}
