// 统一编辑器的外壳回调契约：组件宏与触发器组合共用。
export interface ToastState {
  message: string;
  kind?: 'ok' | 'error' | 'warn';
}

export interface MacroMenuEntry {
  assetId: string;
  label: string;
  version: number;
  kindLabel: string;
}

export interface EditorChrome {
  assetId: string | null;
  assetName: string;
  setAssetName: (name: string) => void;
  description: string;
  setDescription: (text: string) => void;
  tags: string[];
  setTags: (tags: string[]) => void;
  cover: string | null;
  onPickCover: () => void;
  onRemoveCover: () => void;
  dirty: boolean;
  busy: boolean;
  onBack: () => void;
  onSave: () => void;
  onPublish: () => void;
  /** 我的宏（顶栏切换菜单） */
  catalog?: MacroMenuEntry[];
  onSwitch?: (assetId: string) => void;
  onNew?: () => void;
  toast?: ToastState | null;
}
