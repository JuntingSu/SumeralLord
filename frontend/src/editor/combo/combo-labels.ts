// 组合编辑器共用的类型文案。
import type { ComboParamType } from '@dl/shared';

export const PARAM_TYPE_LABELS: Record<ComboParamType, string> = {
  int: '整数',
  text: '文本',
  bool: '开关',
  seat: '座次',
  owner: '归属',
  team: '队伍',
  force: '势力',
  tile: '地块',
  terrain: '地形',
  phase: '阶段',
  difficulty: '难度',
  compare: '比较符',
  trigger: '触发器',
  textId: '文本 id',
  varId: '数字变量 id',
};

export const COMBO_KIND_LABELS: Record<string, string> = {
  condition: '条件组合',
  effect: '效果组合',
  value: '值组合',
};
