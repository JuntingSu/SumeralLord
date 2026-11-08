// 触发器参数吸附规则：集中决定“哪个参数类型吸附到哪个区域”。
// 旧版逻辑分散在 autoPick/markPickZones/expectedPickType 中，新 UI 统一走这里。

export type PickKind =
  | 'board.tile'
  | 'board.terrain'
  | 'board.strength'
  | 'list.force'
  | 'list.trigger'
  | 'list.text'
  | 'list.var'
  | 'none';

export type PickZone = 'board' | 'players' | 'triggers' | 'none';

export interface PickRule {
  kind: PickKind;
  zone: PickZone;
  /** 需要自动切换的右侧 tab */
  tab?: 'players' | 'triggers';
  /** 点击目标命中后如何取值 */
  value: 'tile' | 'terrain' | 'strength' | 'seat' | 'trigger' | 'text' | 'var' | null;
}

const RULES: Record<PickKind, PickRule> = {
  'board.tile': { kind: 'board.tile', zone: 'board', value: 'tile' },
  'board.terrain': { kind: 'board.terrain', zone: 'board', value: 'terrain' },
  'board.strength': { kind: 'board.strength', zone: 'board', value: 'strength' },
  'list.force': { kind: 'list.force', zone: 'players', tab: 'players', value: 'seat' },
  'list.trigger': { kind: 'list.trigger', zone: 'triggers', tab: 'triggers', value: 'trigger' },
  'list.text': { kind: 'list.text', zone: 'triggers', tab: 'triggers', value: 'text' },
  'list.var': { kind: 'list.var', zone: 'triggers', tab: 'triggers', value: 'var' },
  none: { kind: 'none', zone: 'none', value: null },
};

export type PickRole = 'param' | 'expected' | 'pathArg' | 'placement';

export interface PickContext {
  role: PickRole;
  paramType?: string;
  key?: string;
  stateKind?: string;
  path?: string;
  placement?: 'screen' | 'tile';
}

export function ruleOf(kind: PickKind): PickRule {
  return RULES[kind];
}

export function pickZoneOf(kind: PickKind): PickZone {
  return RULES[kind].zone;
}

/** 参数控件本身的吸附类型（不含 state_assert 预期值/路径参数这些上下文） */
export function pickKindForParam(paramType: string | undefined): PickKind {
  switch (paramType) {
    case 'tile':
      return 'board.tile';
    case 'terrain':
      return 'board.terrain';
    case 'force':
      return 'list.force';
    case 'trigger':
      return 'list.trigger';
    case 'textId':
      return 'list.text';
    case 'varId':
      return 'list.var';
    default:
      return 'none';
  }
}

/** state_assert 预期值：地形→棋盘地形，归属/座次→势力，兵力→棋盘兵力 */
export function pickKindForExpectedValue(stateKind: string | undefined, path = ''): PickKind {
  if (stateKind === 'terrain') return 'board.terrain';
  if (stateKind === 'owner' || stateKind === 'seat') return 'list.force';
  if (stateKind === 'int' && /\.soldier\.strength$/.test(path)) return 'board.strength';
  return 'none';
}

/** 状态路径参数：seat/tile/trigger/text/var */
export function pickKindForPathArg(key: string | undefined): PickKind {
  switch (key) {
    case 'seat':
      return 'list.force';
    case 'tile':
      return 'board.tile';
    case 'trigger':
      return 'list.trigger';
    case 'text':
      return 'list.text';
    case 'var':
      return 'list.var';
    default:
      return 'none';
  }
}

export function resolvePickKind(ctx: PickContext): PickKind {
  switch (ctx.role) {
    case 'expected':
      return pickKindForExpectedValue(ctx.stateKind, ctx.path);
    case 'pathArg':
      return pickKindForPathArg(ctx.key);
    case 'placement':
      return ctx.placement === 'tile' ? 'board.tile' : 'none';
    case 'param':
    default:
      return pickKindForParam(ctx.paramType);
  }
}

/** 棋盘点击 → 参数值；非 board.* 返回 null */
export function boardPickValue(
  kind: PickKind,
  tile: readonly [number, number, number] | undefined,
  index: number,
): string | number | null {
  if (!tile) return null;
  if (kind === 'board.tile') return index;
  if (kind === 'board.terrain') return tile[0];
  if (kind === 'board.strength') return tile[2];
  return null;
}

export const PICK_KIND_LABELS: Record<PickKind, string> = {
  'board.tile': '棋盘地块',
  'board.terrain': '棋盘地块（取其地形）',
  'board.strength': '棋盘地块（取其兵力）',
  'list.force': '右侧「势力」列表中的势力',
  'list.trigger': '右侧「触发器」列表中的触发器',
  'list.text': '右侧「触发器」列表中的触发器（取其文本）',
  'list.var': '右侧「触发器」列表中的触发器（取其数字变量）',
  none: '',
};
