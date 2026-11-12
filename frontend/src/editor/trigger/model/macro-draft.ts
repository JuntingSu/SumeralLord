// 宏实例草稿：为 hole 生成默认字面量，slot 留空由编辑器补齐。
import type { DefaultContext, MacroDef, TypeId } from '@dl/shared';
import { deriveMacroHoles, typeDefault } from '@dl/shared';
import type { DraftIds, DraftMacroNode, DraftParam } from './draft';

export function createMacroDraft(
  macro: MacroDef,
  ids: DraftIds,
  context: DefaultContext = { context: 'map' },
): DraftMacroNode {
  const params: Record<string, DraftParam> = {};
  for (const hole of deriveMacroHoles(macro).holes) {
    const type: TypeId | undefined = macro.holeDefaults?.[hole.name] ?? hole.types[0];
    if (!type) continue;
    const value = typeDefault(type, context);
    params[hole.name] = { kind: 'literal', type, value: value ?? 0 };
  }
  return {
    uid: ids.nextUid(),
    kind: 'macro',
    macroId: macro.id,
    version: macro.version,
    params,
  };
}
