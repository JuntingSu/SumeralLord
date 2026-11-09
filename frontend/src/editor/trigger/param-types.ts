// 组合参数类型 ↔ 触发器参数槽类型 的兼容判定。
// 槽类型来自 refKindOf / path arg / assert path kind，统一在这里做一次归一化。
export function comboParamTypeFitsSlot(paramType: string, rawSlotKind: string): boolean {
  let slot = rawSlotKind;
  if (slot === 'flag') slot = 'int';
  if (slot === 'textValue' || slot === 'intent') slot = 'text';
  if (slot === 'textVisible') slot = 'bool';

  if (slot === 'text') return paramType === 'text' || paramType === 'textId';
  if (slot === 'var') return paramType === 'varId' || paramType === 'text';

  switch (slot) {
    case 'int':
      return paramType === 'int';
    case 'bool':
      return paramType === 'bool';
    case 'seat':
      return paramType === 'seat' || paramType === 'force' || paramType === 'int';
    case 'owner':
      return (
        paramType === 'owner' ||
        paramType === 'seat' ||
        paramType === 'force' ||
        paramType === 'int'
      );
    case 'team':
      return paramType === 'team' || paramType === 'int';
    case 'tile':
      return paramType === 'tile' || paramType === 'int';
    case 'terrain':
      return paramType === 'terrain';
    case 'phase':
      return paramType === 'phase';
    case 'difficulty':
      return paramType === 'difficulty' || paramType === 'int';
    case 'trigger':
      return paramType === 'trigger' || paramType === 'text';
    default:
      return paramType === slot;
  }
}
