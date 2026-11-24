// 全区域共用参数控件的 props；放在 ui 层，避免 model ↔ pickers 运行时循环。
import type { ParamDef, TypeId } from '@dl/shared';
import type { EditorProfile } from '../model/profile';
import type { EditorNode, EditorParam } from '../model/types';

export interface ParamControlProps {
  node: EditorNode;
  param: ParamDef;
  value: EditorParam | undefined;
  /** 例如 "tile" / "patch.strength" / "args.tile" */
  path: string;
  accepted: TypeId[];
  profile: EditorProfile;
  focus: boolean;
  disabled?: boolean;
  /** inline：句子内联；block：检查器/值编辑区（默认）。 */
  variant?: 'block' | 'inline';
  onChange(next: EditorParam): void;
  onFocus(): void;
}
