// 值组件在触发器卡片上的显示文案：模式 + 目标参数种类。
export const VALUE_MODE_LABELS: Record<string, string> = {
  state: '当前值',
  before: '前态值',
  variable: '变量',
  condition: '引用',
  list: '列表',
  assert: '条件列表',
  any: '任意',
};

export const VALUE_KIND_LABELS: Record<string, string> = {
  int: '整数',
  tile: '地块',
  seat: '座次',
  owner: '归属',
  trigger: '触发器',
  phase: '阶段',
  bool: '布尔',
  terrain: '地形',
  difficulty: '难度',
  text: '文本',
  textValue: '文本',
  var: '变量',
  tileList: '地块列表',
  seatList: '座次列表',
  intList: '整数列表',
  stateAny: '任意',
};

export function valueComponentLabel(comp: Record<string, unknown> | undefined, kind: string | null): string {
  if (!comp) return '';
  const mode = String(comp.mode || 'state');
  const modeLabel = VALUE_MODE_LABELS[mode] || mode;
  if (mode === 'any') return '任意';
  const kindLabel = kind ? VALUE_KIND_LABELS[kind] || kind : '';
  return kindLabel ? `${modeLabel}·${kindLabel}` : modeLabel;
}
