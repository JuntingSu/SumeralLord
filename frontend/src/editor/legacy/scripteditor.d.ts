export interface LegacyScriptEditor {
  handleBoardClick(index: number): void;
  refresh(): void;
  destroy(): void;
}

export function createScriptEditor(
  editor: {
    getState: () => { map: unknown; id: string; tool?: string };
    commit: (fn: (map: unknown) => void) => void;
    setTool: (tool: string) => void;
    onUI: (fn: () => void) => void;
  },
  mapConst: { AI_LABELS: Record<number, string>; TERRAIN_LABELS: Record<number, string> },
  statusMsg?: (message: string, kind?: string) => void,
): LegacyScriptEditor;
