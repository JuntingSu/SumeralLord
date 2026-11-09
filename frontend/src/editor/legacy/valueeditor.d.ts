import type { LegacyStatePathDef } from './statepaths';

export interface LegacyValueEditor {
  renderSlot: (opts: Record<string, unknown>) => HTMLElement;
  openConfig: (opts: Record<string, unknown>) => void;
  summary: (value: unknown, data: Record<string, unknown>) => string;
  PATH_CATEGORY_ORDER: string[];
  PATH_CATEGORY_LABELS: Record<string, string>;
  pathCategoriesOf: (def: LegacyStatePathDef) => string[];
  pathShortLabel: (def: LegacyStatePathDef, category: string) => string;
}

declare const ValueEditor: LegacyValueEditor;
export default ValueEditor;
export function setValueEditorRoot(el: Element | null): void;
