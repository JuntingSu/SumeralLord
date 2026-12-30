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
  /** 是否允许放入通配值（any_value）；缺省由槽位模型推导。 */
  allowAny?: boolean;
  profile: EditorProfile;
  focus: boolean;
  disabled?: boolean;
  /** inline：句子内联；block：检查器/值编辑区（默认）。 */
  variant?: 'block' | 'inline';
  /** false：不提供值组件/参数洞/槽位入口（临时参数槽，如文本 picker 的变量参数）。 */
  allowComponents?: boolean;
  /** false：不接受拖放（弹窗内的临时参数槽用）。 */
  dropEnabled?: boolean;
  onChange(next: EditorParam): void;
  onFocus(): void;
}
