// 宏编辑器文案：组件族、类型、槽位。
import type { ComponentFamily, SlotDef, TypeId } from '@dl/shared';

export function famName(family: ComponentFamily): string {
  if (family === 'condition') return '条件';
  if (family === 'effect') return '效果';
  return '值';
}

export function famIcon(family: ComponentFamily): 'condition' | 'effect' | 'value' {
  return family;
}

const TYPE_LABEL: Record<string, string> = {
  int: '整数',
  bool: '布尔',
  text: '文本',
  seat: '座次',
  owner: '归属',
  tile: '地块',
  relativeTile: '相对偏移',
  team: '阵营',
  flag: '旗帜',
  terrain: '地形',
  difficulty: '难度',
  position: '位置',
  triggerId: '触发器',
  textId: '文本 id',
  varId: '变量 id',
  intent: '意图',
  phase: '阶段',
};

export function typeLabel(type: TypeId | undefined): string {
  if (!type) return '—';
  const named = TYPE_LABEL[type];
  if (named) return named;
  const list = /^List<(.+)>$/.exec(type);
  if (list) return `列表<${typeLabel(list[1])}>`;
  const any = /^Any<(.+)>$/.exec(type);
  if (any) return `任意<${typeLabel(any[1])}>`;
  const nullable = /^Nullable<(.+)>$/.exec(type);
  if (nullable) return `可空<${typeLabel(nullable[1])}>`;
  return type;
}

export function slotCardinalityLabel(slot: SlotDef): string {
  return `${slot.cardinality === 'list' ? '列表' : '单个'}${slot.optional ? ' · 可空' : ' · 必填'}`;
}

export function slotKindLabel(slot: SlotDef): string {
  return slot.slotKind === 'condition' ? '条件' : '效果';
}

export function kindLabel(kind: 'component' | 'fragment' | 'trigger'): string {
  if (kind === 'trigger') return '组合';
  return kind === 'fragment' ? '片段' : '单根';
}
