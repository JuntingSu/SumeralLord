// 地形触发器规则：随地形素材版本保存，由地形编辑器编辑。
// 坐标一律是相对锚点（本格）的轴向 (q, r)；运行时把锚点 + 偏移换算为棋盘下标。
// 本期只做数据结构、校验与编辑器，不进入对局运行时。
import type { Phase } from './game/types.js';
import { parseStatePath, parseStatePathTemplate } from './game/trigger/state.js';
import type { StateValueKind } from './game/trigger/state.js';

export const TERRAIN_RULE_SCHEMA_VERSION = 1 as const;
export const TERRAIN_RULE_LIMIT = 64;
export const TERRAIN_RULE_EFFECT_LIMIT = 64;
export const TERRAIN_RULE_DEPTH_LIMIT = 5;
export const TERRAIN_VAR_ID_MAX = 32;

export const TERRAIN_COMPARE_OPS = ['=', '!=', '>', '<', '>=', '<='] as const;
export type TerrainCompare = (typeof TERRAIN_COMPARE_OPS)[number];

export const TERRAIN_DELAY_UNITS = ['intent', 'turn', 'round'] as const;
export type TerrainDelayUnit = (typeof TERRAIN_DELAY_UNITS)[number];

export const TERRAIN_SOLDIER_ATTRS = ['strength', 'isLinked', 'hasMovement', 'counter'] as const;
export type TerrainSoldierAttr = (typeof TERRAIN_SOLDIER_ATTRS)[number];

export const TERRAIN_FOG_MODES = ['fog', 'open', 'global', 'flip'] as const;
export type TerrainFogMode = (typeof TERRAIN_FOG_MODES)[number];

export const TERRAIN_CHANGE_OPERATORS = ['+', '-', '*', '/', '='] as const;
export type TerrainChangeOperator = (typeof TERRAIN_CHANGE_OPERATORS)[number];

/** 条件里的势力引用：数字座次 / 当前玩家 / 不限 */
export type TerrainRuleForceRef = number | 'player' | 'any';
/** 效果里的势力引用：数字座次 / 当前玩家 */
export type TerrainRuleEffectForceRef = number | 'player';
/** 生成兵的势力引用：额外支持“玩家行动顺序中的下一个存活势力” */
export type TerrainRuleSpawnForceRef = number | 'player' | 'next_after_player';

/** 相对锚点的轴向坐标 */
export interface TerrainRelativeTile {
  q: number;
  r: number;
}

/** 值组件可填充的参数种类（tile 参数不参与） */
export type TerrainParamKind = 'int' | 'bool' | 'force' | 'phase' | 'text' | 'difficulty';

/** 当前值状态路径的参数：字面量或相对地块 (q,r) */
export type TerrainPathArg = string | number | boolean | null | TerrainRelativeTile;

/** 当前值：读取全局 gamestate 标量路径；地块有关的路径参数使用 qr */
export interface TerrainStateValueRef {
  gamestate: string;
  args?: Record<string, TerrainPathArg>;
}

/** 条件/效果组件公共字段 */
export interface TerrainRuleComponentBase {
  /** 参数 key → 当前值组件 */
  refs?: Record<string, TerrainStateValueRef>;
}

export interface TerrainRuleDelay {
  amount: number;
  unit: TerrainDelayUnit;
}

export interface TerrainRule {
  /** 同地形内唯一 */
  id: string;
  /** 越大越先执行；缺省 0 */
  priority?: number;
  /** 每局最多触发一次 */
  once?: boolean;
  /** 同一事务内允许重复触发；缺省 false */
  repeatable?: boolean;
  delay?: TerrainRuleDelay;
  when: TerrainRuleCondition;
  effects: TerrainRuleEffect[];
}

export type TerrainRuleCondition = TerrainRuleComponentBase &
  (
    | { op: 'and'; items: TerrainRuleCondition[] }
    | { op: 'or'; items: TerrainRuleCondition[] }
    | { op: 'not'; item: TerrainRuleCondition }
    | { op: 'soldier_enter' }
    | { op: 'soldier_leave' }
    | { op: 'turn_start'; turn: number | 'any' }
    | {
        op: 'phase_start';
        force: TerrainRuleForceRef;
        phase: Phase | 'any';
        turn: number | 'any';
      }
    | {
        op: 'phase_end';
        force: TerrainRuleForceRef;
        phase: Phase | 'any';
        turn: number | 'any';
      }
    | { op: 'var_assert'; var_id: string; cmp: TerrainCompare; value: number }
    | {
        op: 'soldier_assert';
        tile: TerrainRelativeTile;
        attr: TerrainSoldierAttr;
        cmp: TerrainCompare;
        value: number | boolean;
      }
  );

export type TerrainRuleEffect = TerrainRuleComponentBase &
  (
    | {
        op: 'update_soldier';
        tiles: TerrainRelativeTile[];
        patch: {
          strength: number | 'unchanged';
          owner: number | 'unchanged';
          movement: boolean | 'unchanged';
        };
      }
    | {
        op: 'spawn_soldier';
        tiles: TerrainRelativeTile[];
        force: TerrainRuleSpawnForceRef;
        strength: number;
        movement: boolean;
      }
    | { op: 'remove_soldier'; tiles: TerrainRelativeTile[] }
    | { op: 'declare'; var_id: string; init: number }
    | {
        op: 'change';
        var_id: string;
        operator: TerrainChangeOperator;
        param: number;
      }
    | { op: 'set_tile_fog'; tiles: TerrainRelativeTile[]; mode: TerrainFogMode }
    | { op: 'clear_force'; force: TerrainRuleEffectForceRef }
    | {
        op: 'update_force';
        force: TerrainRuleEffectForceRef;
        patch: {
          name: string | 'unchanged';
          flag: number | 'unchanged';
          team: number | 'unchanged';
          points: number | 'unchanged';
          computer: 1 | 2 | 3 | 255 | 'unchanged';
        };
      }
  );

export function relativeTileKey(tile: TerrainRelativeTile): string {
  return `${tile.q},${tile.r}`;
}

/** 去重并按 (q, r) 固定顺序排列 */
export function normalizeRelativeTiles(
  tiles: readonly TerrainRelativeTile[],
): TerrainRelativeTile[] {
  const unique = new Map<string, TerrainRelativeTile>();
  for (const tile of tiles) unique.set(relativeTileKey(tile), { q: tile.q, r: tile.r });
  return [...unique.values()].sort((a, b) => (a.q === b.q ? a.r - b.r : a.q - b.q));
}

/** 允许作为 tile 参数的相对坐标：本格 + 入邻居 + 出邻居 */
export function allowedTerrainTileKeys(
  reachIn: readonly { dq: number; dr: number }[],
  reachOut: readonly { dq: number; dr: number }[],
): Set<string> {
  const keys = new Set<string>(['0,0']);
  for (const offset of [...reachIn, ...reachOut]) keys.add(`${offset.dq},${offset.dr}`);
  return keys;
}

/** 当前地形内已声明的变量 id（供编辑器提示） */
export function collectTerrainVarIds(rules: readonly TerrainRule[]): string[] {
  const ids = new Set<string>();
  for (const rule of rules) {
    for (const effect of rule.effects) {
      if (effect.op === 'declare' || effect.op === 'change') ids.add(effect.var_id);
    }
  }
  return [...ids].sort();
}

// ---------- 校验 ----------

export interface TerrainRuleValidationContext {
  /** allowedTerrainTileKeys 的结果 */
  allowedTiles: ReadonlySet<string>;
}

/** 状态路径 kind 能否填充该参数种类（与地图触发器的兼容规则一致） */
export function stateKindCompatibleWithTerrainParam(
  stateKind: StateValueKind,
  paramKind: TerrainParamKind,
): boolean {
  if (paramKind === 'int') {
    return ['int', 'terrain', 'difficulty', 'seat', 'owner'].includes(stateKind);
  }
  if (paramKind === 'bool') return stateKind === 'bool' || stateKind === 'textVisible';
  if (paramKind === 'force') return ['seat', 'owner', 'int'].includes(stateKind);
  if (paramKind === 'phase') return stateKind === 'phase' || stateKind === 'text';
  if (paramKind === 'text') return ['text', 'phase', 'intent'].includes(stateKind);
  if (paramKind === 'difficulty') return stateKind === 'difficulty' || stateKind === 'int';
  return false;
}

const CONDITION_REF_KINDS: Record<string, Record<string, TerrainParamKind>> = {
  turn_start: { turn: 'int' },
  phase_start: { force: 'force', phase: 'phase', turn: 'int' },
  phase_end: { force: 'force', phase: 'phase', turn: 'int' },
  var_assert: { value: 'int' },
};

const EFFECT_REF_KINDS: Record<string, Record<string, TerrainParamKind>> = {
  update_soldier: { strength: 'int', owner: 'int', movement: 'bool' },
  spawn_soldier: { force: 'force', strength: 'int', movement: 'bool' },
  declare: { init: 'int' },
  change: { param: 'int' },
  clear_force: { force: 'force' },
  update_force: {
    force: 'force',
    name: 'text',
    flag: 'int',
    team: 'int',
    points: 'int',
    computer: 'difficulty',
  },
};

const PHASE_VALUES = new Set<string>(['PREPARE', 'ACTION', 'ADD_POINT', 'END']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isSeatNumber(value: unknown): value is number {
  return isInteger(value) && value >= 1 && value <= 127;
}

function isVarId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= TERRAIN_VAR_ID_MAX;
}

function isCompare(value: unknown): value is TerrainCompare {
  return typeof value === 'string' && (TERRAIN_COMPARE_OPS as readonly string[]).includes(value);
}

function isRelativeTile(value: unknown): value is TerrainRelativeTile {
  return isRecord(value) && isInteger(value.q) && isInteger(value.r);
}

function conditionRefKinds(raw: Record<string, unknown>): Record<string, TerrainParamKind> {
  if (raw.op === 'soldier_assert') {
    if (raw.attr === 'strength' || raw.attr === 'counter') return { value: 'int' };
    if (raw.attr === 'isLinked' || raw.attr === 'hasMovement') return { value: 'bool' };
    return {};
  }
  if (typeof raw.op === 'string') return CONDITION_REF_KINDS[raw.op] ?? {};
  return {};
}

function validateStateValueRef(
  raw: unknown,
  paramKind: TerrainParamKind,
  ctx: TerrainRuleValidationContext,
): string | null {
  if (!isRecord(raw) || typeof raw.gamestate !== 'string' || !raw.gamestate) {
    return '当前值必须包含 gamestate 路径';
  }
  const def = parseStatePathTemplate(raw.gamestate);
  if (!def) return `未知的 gamestate 变量「${raw.gamestate}」`;
  if (!stateKindCompatibleWithTerrainParam(def.kind, paramKind)) {
    return `当前值「${raw.gamestate}」与参数类型不匹配`;
  }
  const isTemplate = raw.gamestate.includes('{');
  if (isTemplate) {
    if (!isRecord(raw.args)) return `当前值「${raw.gamestate}」缺少路径参数`;
    if (Object.keys(raw.args).length !== def.params.length) {
      return `当前值「${raw.gamestate}」的参数数量不正确`;
    }
    for (const p of def.params) {
      if (!Object.prototype.hasOwnProperty.call(raw.args, p)) {
        return `当前值「${raw.gamestate}」缺少参数 ${p}`;
      }
      const arg = raw.args[p];
      if (p === 'tile') {
        if (!isRelativeTile(arg)) return `当前值「${raw.gamestate}」的地块参数必须是 qr`;
        if (!ctx.allowedTiles.has(relativeTileKey(arg))) {
          return `当前值「${raw.gamestate}」的地块参数 (${relativeTileKey(arg)}) 不是本格或出入邻居`;
        }
      } else if (p === 'seat') {
        if (arg !== 'player' && !isSeatNumber(arg)) {
          return `当前值「${raw.gamestate}」的座次参数非法`;
        }
      } else if (typeof arg !== 'string' || !arg) {
        return `当前值「${raw.gamestate}」的 ${p} 参数必须是非空字符串`;
      }
    }
    return null;
  }
  if (raw.args !== undefined) return `具体路径「${raw.gamestate}」不应带参数`;
  const parsed = parseStatePath(raw.gamestate);
  if (!parsed) return `未知的 gamestate 变量「${raw.gamestate}」`;
  if (parsed.def.params.includes('tile')) {
    return `地块状态「${raw.gamestate}」必须使用 qr 参数`;
  }
  if (parsed.def.params.includes('seat')) {
    const seat = parsed.args.seat;
    if (seat !== 'player' && !isSeatNumber(Number(seat))) {
      return `当前值「${raw.gamestate}」的座次参数非法`;
    }
  }
  return null;
}

function validateRefs(
  refs: unknown,
  allowed: Record<string, TerrainParamKind>,
  ctx: TerrainRuleValidationContext,
  label: string,
): string | null {
  if (refs === undefined) return null;
  if (!isRecord(refs)) return `${label} 的 refs 必须是对象`;
  for (const [key, ref] of Object.entries(refs)) {
    const kind = allowed[key];
    if (!kind) return `${label} 的参数「${key}」不支持当前值`;
    const error = validateStateValueRef(ref, kind, ctx);
    if (error) return `${label}：${error}`;
  }
  return null;
}

function validateTiles(
  raw: unknown,
  label: string,
  ctx: TerrainRuleValidationContext,
): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return `${label} 的 tiles 必须是非空数组`;
  if (raw.length > TERRAIN_RULE_EFFECT_LIMIT) {
    return `${label} 的 tiles 不能超过 ${TERRAIN_RULE_EFFECT_LIMIT} 个`;
  }
  const seen = new Set<string>();
  for (const tile of raw) {
    if (!isRelativeTile(tile)) return `${label} 的 tiles 必须都是整数 (q,r)`;
    const key = relativeTileKey(tile);
    if (!ctx.allowedTiles.has(key)) {
      return `${label} 的目标 (${key}) 不是本格或出入邻居`;
    }
    if (seen.has(key)) return `${label} 的目标 (${key}) 重复`;
    seen.add(key);
  }
  return null;
}

function validateCondition(
  raw: unknown,
  depth: number,
  ctx: TerrainRuleValidationContext,
): string | null {
  if (depth > TERRAIN_RULE_DEPTH_LIMIT) {
    return `条件嵌套不能超过 ${TERRAIN_RULE_DEPTH_LIMIT} 层`;
  }
  if (!isRecord(raw) || typeof raw.op !== 'string') return '条件必须是对象且包含 op';
  if (
    raw.op === 'soldier_assert' &&
    !(TERRAIN_SOLDIER_ATTRS as readonly string[]).includes(raw.attr as string)
  ) {
    return '兵断言 的属性非法';
  }
  const refs = raw.refs;
  const refsError = validateRefs(refs, conditionRefKinds(raw), ctx, '条件');
  if (refsError) return refsError;
  const hasRef = (key: string) =>
    isRecord(refs) && Object.prototype.hasOwnProperty.call(refs, key);
  switch (raw.op) {
    case 'and':
    case 'or': {
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        return `${raw.op === 'and' ? '全部满足' : '任一满足'} 必须包含条件`;
      }
      for (const item of raw.items) {
        const error = validateCondition(item, depth + 1, ctx);
        if (error) return error;
      }
      return null;
    }
    case 'not': {
      if (!raw.item) return '不满足 必须包含条件';
      return validateCondition(raw.item, depth + 1, ctx);
    }
    case 'soldier_enter':
    case 'soldier_leave':
      return null;
    case 'turn_start': {
      if (
        !hasRef('turn') &&
        raw.turn !== 'any' &&
        !(isInteger(raw.turn) && raw.turn >= 1)
      ) {
        return '回合开始 的 turn 必须是正整数或 any';
      }
      return null;
    }
    case 'phase_start':
    case 'phase_end': {
      if (
        !hasRef('force') &&
        raw.force !== 'any' &&
        raw.force !== 'player' &&
        !isSeatNumber(raw.force)
      ) {
        return '阶段条件的 force 必须是 any、player 或座次';
      }
      if (
        !hasRef('phase') &&
        raw.phase !== 'any' &&
        !(typeof raw.phase === 'string' && PHASE_VALUES.has(raw.phase))
      ) {
        return '阶段条件的 phase 必须是 any 或合法阶段';
      }
      if (
        !hasRef('turn') &&
        raw.turn !== 'any' &&
        !(isInteger(raw.turn) && raw.turn >= 1)
      ) {
        return '阶段条件的 turn 必须是正整数或 any';
      }
      return null;
    }
    case 'var_assert': {
      if (!isVarId(raw.var_id)) return `变量断言 的 var_id 必须是 1..${TERRAIN_VAR_ID_MAX} 字符`;
      if (!isCompare(raw.cmp)) return '变量断言 的 cmp 非法';
      if (!hasRef('value') && !isInteger(raw.value)) return '变量断言 的 value 必须是整数';
      return null;
    }
    case 'soldier_assert': {
      if (!isRelativeTile(raw.tile)) return '兵断言 的 tile 必须是整数 (q,r)';
      if (!ctx.allowedTiles.has(relativeTileKey(raw.tile))) {
        return `兵断言 的目标 (${relativeTileKey(raw.tile)}) 不是本格或出入邻居`;
      }
      if (!isCompare(raw.cmp)) return '兵断言 的 cmp 非法';
      if (raw.attr === 'strength' || raw.attr === 'counter') {
        if (!hasRef('value') && !isInteger(raw.value)) {
          return '兵力/反击次数断言的 value 必须是整数';
        }
        return null;
      }
      if (!hasRef('value') && typeof raw.value !== 'boolean') {
        return '连通性/移动力断言的 value 必须是布尔值';
      }
      if (raw.cmp !== '=' && raw.cmp !== '!=') return '布尔属性只支持 = / !=';
      return null;
    }
    default:
      return `未知条件 op「${raw.op}」`;
  }
}

function validateEffect(
  raw: unknown,
  index: number,
  ctx: TerrainRuleValidationContext,
): string | null {
  const label = `第 ${index + 1} 个效果`;
  if (!isRecord(raw) || typeof raw.op !== 'string') return `${label} 必须是对象且包含 op`;
  const refs = raw.refs;
  const refsError = validateRefs(refs, EFFECT_REF_KINDS[raw.op] ?? {}, ctx, label);
  if (refsError) return refsError;
  const hasRef = (key: string) =>
    isRecord(refs) && Object.prototype.hasOwnProperty.call(refs, key);
  switch (raw.op) {
    case 'update_soldier': {
      const tilesError = validateTiles(raw.tiles, label, ctx);
      if (tilesError) return tilesError;
      if (!isRecord(raw.patch)) return `${label} 的 patch 必须是对象`;
      const patch = raw.patch;
      const strengthOk =
        hasRef('strength') ||
        patch.strength === 'unchanged' ||
        (isInteger(patch.strength) && patch.strength >= 0);
      const ownerOk = hasRef('owner') || patch.owner === 'unchanged' || isSeatNumber(patch.owner);
      const movementOk =
        hasRef('movement') ||
        patch.movement === 'unchanged' ||
        typeof patch.movement === 'boolean';
      if (!strengthOk) return `${label} 的兵力必须是 0 以上整数或 unchanged`;
      if (!ownerOk) return `${label} 的归属必须是座次或 unchanged`;
      if (!movementOk) return `${label} 的移动力必须是布尔值或 unchanged`;
      if (
        !hasRef('strength') &&
        !hasRef('owner') &&
        !hasRef('movement') &&
        patch.strength === 'unchanged' &&
        patch.owner === 'unchanged' &&
        patch.movement === 'unchanged'
      ) {
        return `${label} 至少要修改一项`;
      }
      return null;
    }
    case 'spawn_soldier': {
      const tilesError = validateTiles(raw.tiles, label, ctx);
      if (tilesError) return tilesError;
      if (
        !hasRef('force') &&
        raw.force !== 'player' &&
        raw.force !== 'next_after_player' &&
        !isSeatNumber(raw.force)
      ) {
        return `${label} 的势力非法`;
      }
      if (!hasRef('strength') && (!isInteger(raw.strength) || raw.strength <= 0)) {
        return `${label} 的兵力必须是正整数`;
      }
      if (!hasRef('movement') && typeof raw.movement !== 'boolean') {
        return `${label} 的移动力必须是布尔值`;
      }
      return null;
    }
    case 'remove_soldier':
      return validateTiles(raw.tiles, label, ctx);
    case 'declare': {
      if (!isVarId(raw.var_id)) return `${label} 的 var_id 必须是 1..${TERRAIN_VAR_ID_MAX} 字符`;
      if (!hasRef('init') && !isInteger(raw.init)) return `${label} 的初始值必须是整数`;
      return null;
    }
    case 'change': {
      if (!isVarId(raw.var_id)) return `${label} 的 var_id 必须是 1..${TERRAIN_VAR_ID_MAX} 字符`;
      if (
        typeof raw.operator !== 'string' ||
        !(TERRAIN_CHANGE_OPERATORS as readonly string[]).includes(raw.operator)
      ) {
        return `${label} 的运算符非法`;
      }
      if (!hasRef('param') && !isInteger(raw.param)) return `${label} 的修改值必须是整数`;
      return null;
    }
    case 'set_tile_fog': {
      const tilesError = validateTiles(raw.tiles, label, ctx);
      if (tilesError) return tilesError;
      if (
        typeof raw.mode !== 'string' ||
        !(TERRAIN_FOG_MODES as readonly string[]).includes(raw.mode)
      ) {
        return `${label} 的迷雾模式非法`;
      }
      return null;
    }
    case 'clear_force': {
      if (!hasRef('force') && raw.force !== 'player' && !isSeatNumber(raw.force)) {
        return `${label} 的势力必须是 player 或座次`;
      }
      return null;
    }
    case 'update_force': {
      if (!hasRef('force') && raw.force !== 'player' && !isSeatNumber(raw.force)) {
        return `${label} 的势力必须是 player 或座次`;
      }
      if (!isRecord(raw.patch)) return `${label} 的 patch 必须是对象`;
      const patch = raw.patch;
      const nameOk =
        hasRef('name') ||
        patch.name === 'unchanged' ||
        (typeof patch.name === 'string' && patch.name.length <= 64);
      const flagOk =
        hasRef('flag') ||
        patch.flag === 'unchanged' ||
        (isInteger(patch.flag) && patch.flag >= 0);
      const teamOk =
        hasRef('team') ||
        patch.team === 'unchanged' ||
        (isInteger(patch.team) && patch.team >= 0 && patch.team <= 127);
      const pointsOk =
        hasRef('points') ||
        patch.points === 'unchanged' ||
        (isInteger(patch.points) && patch.points >= 0);
      const computerOk =
        hasRef('computer') ||
        patch.computer === 'unchanged' ||
        patch.computer === 1 ||
        patch.computer === 2 ||
        patch.computer === 3 ||
        patch.computer === 255;
      if (!nameOk) return `${label} 的名称非法`;
      if (!flagOk) return `${label} 的旗帜非法`;
      if (!teamOk) return `${label} 的队伍非法`;
      if (!pointsOk) return `${label} 的点数非法`;
      if (!computerOk) return `${label} 的 AI 难度非法`;
      if (
        !hasRef('name') &&
        !hasRef('flag') &&
        !hasRef('team') &&
        !hasRef('points') &&
        !hasRef('computer') &&
        patch.name === 'unchanged' &&
        patch.flag === 'unchanged' &&
        patch.team === 'unchanged' &&
        patch.points === 'unchanged' &&
        patch.computer === 'unchanged'
      ) {
        return `${label} 至少要修改一项`;
      }
      return null;
    }
    default:
      return `未知效果 op「${raw.op}」`;
  }
}

function validateRule(
  raw: unknown,
  index: number,
  ctx: TerrainRuleValidationContext,
  usedIds: Set<string>,
): string | null {
  const label = `第 ${index + 1} 条触发器`;
  if (!isRecord(raw)) return `${label} 必须是对象`;
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) {
    return `${label} 的 id 必须是 1..64 字符`;
  }
  if (usedIds.has(raw.id)) return `触发器 id「${raw.id}」重复`;
  usedIds.add(raw.id);
  if (raw.priority !== undefined && !isInteger(raw.priority)) {
    return `${label} 的 priority 必须是整数`;
  }
  if (raw.once !== undefined && typeof raw.once !== 'boolean') {
    return `${label} 的 once 必须是布尔值`;
  }
  if (raw.repeatable !== undefined && typeof raw.repeatable !== 'boolean') {
    return `${label} 的 repeatable 必须是布尔值`;
  }
  if (raw.delay !== undefined) {
    if (!isRecord(raw.delay)) return `${label} 的 delay 必须是对象`;
    if (!isInteger(raw.delay.amount) || raw.delay.amount <= 0) {
      return `${label} 的延迟数量必须是正整数`;
    }
    if (
      typeof raw.delay.unit !== 'string' ||
      !(TERRAIN_DELAY_UNITS as readonly string[]).includes(raw.delay.unit)
    ) {
      return `${label} 的延迟单位非法`;
    }
  }
  const conditionError = validateCondition(raw.when, 0, ctx);
  if (conditionError) return `${label}：${conditionError}`;
  if (!Array.isArray(raw.effects) || raw.effects.length === 0) {
    return `${label} 必须包含至少一个效果`;
  }
  if (raw.effects.length > TERRAIN_RULE_EFFECT_LIMIT) {
    return `${label} 的效果不能超过 ${TERRAIN_RULE_EFFECT_LIMIT} 个`;
  }
  for (let i = 0; i < raw.effects.length; i++) {
    const error = validateEffect(raw.effects[i], i, ctx);
    if (error) return `${label}：${error}`;
  }
  return null;
}

/** 校验地形规则数组；返回错误消息，合法返回 null */
export function validateTerrainRules(
  raw: unknown,
  ctx: TerrainRuleValidationContext,
): string | null {
  if (!Array.isArray(raw)) return 'rules 必须是数组';
  if (raw.length > TERRAIN_RULE_LIMIT) {
    return `地形触发器规则不能超过 ${TERRAIN_RULE_LIMIT} 条`;
  }
  const usedIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const error = validateRule(raw[i], i, ctx, usedIds);
    if (error) return error;
  }
  return null;
}
