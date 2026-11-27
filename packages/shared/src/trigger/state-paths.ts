// gamestate 路径白名单（§6.5 / §5.2）：模板、读取、校验与格式化。
// 旧引擎已删除；编辑器所需入口由 trigger/index 选择性导出。
import type { GameState } from '../game/types.js';
import { isTileFogged } from '../game/fog.js';
import type { DomainOption } from './domains.js';
import type { TypeId } from './model.js';
import { getTypeDef } from './types/catalog.js';

import {
  allGamestateFields,
  gamestateArgTypes,
  gamestateSupported,
  registerGamestateField,
  type GamestateFieldDef,
  type GamestateKind,
} from './gamestate.js';

/** 兼容别名：字段的语义种类由 gamestate 模块定义。 */
export type StateValueKind = GamestateKind;
export type StatePathGroup = GamestateFieldDef['group'];
export type StatePathDef = GamestateFieldDef;

/** 阶段英文枚举 → 中文名；编辑器/对局页共用一处 */
export const PHASE_LABELS: Record<string, string> = {
  PREPARE: '准备阶段',
  ACTION: '行动阶段',
  ADD_POINT: '加点阶段',
  END: '结束阶段',
};

const TERRAIN_LABELS: Record<number, string> = {
  0: '平原',
  1: '据点',
  3: '海洋',
  4: '山地',
  5: '虚空',
};

const DIFFICULTY_LABELS: Record<number, string> = {
  1: '简单',
  2: '普通',
  3: '困难',
  255: '休闲',
};

const INTENT_LABELS: Record<string, string> = {
  MOVE: '移动',
  ATTACK: '进攻',
  ADD_POINT: '加点',
  SWITCH_PHASE: '切换阶段',
  SURRENDER: '投降',
  CHOOSE_TEXT: '选择选项',
};

function forceOf(state: GameState, seat: number) {
  return state.forces.find((force) => force.seat === seat);
}

function resolveSeatArg(state: GameState, raw: string | undefined): number | null {
  if (raw === 'player') return state.controlledSeat;
  const seat = Number(raw);
  return Number.isInteger(seat) && seat >= 1 && seat <= 127 ? seat : null;
}

function resolveTileArg(state: GameState, raw: string | undefined): number | null {
  const tile = Number(raw);
  if (!Number.isInteger(tile) || tile < 0 || tile >= state.rows * state.columns) return null;
  return tile;
}

function soldierOf(state: GameState, tile: number | null) {
  if (tile === null) return undefined;
  return state.tiles[tile]?.soldier ?? null;
}

const BUILTIN_FIELDS: GamestateFieldDef[] = [
  {
    template: 'gamestate.turn',
    label: '当前回合',
    group: 'global',
    kind: 'int',
    type: 'int',
    params: [],
    get: (state) => state.turn,
  },
  {
    template: 'gamestate.phase',
    label: '当前阶段',
    group: 'global',
    kind: 'phase',
    type: 'phase',
    params: [],
    get: (state) => state.phase,
  },
  {
    template: 'gamestate.currentSeat',
    label: '当前行动势力',
    group: 'global',
    kind: 'seat',
    type: 'seat',
    params: [],
    get: (state) => state.currentSeat,
  },
  {
    template: 'gamestate.controlledSeat',
    label: '玩家控制势力',
    group: 'global',
    kind: 'seat',
    type: 'seat',
    nullable: true,
    params: [],
    get: (state) => state.controlledSeat,
  },
  {
    template: 'gamestate.finished',
    label: '对局是否结束',
    group: 'global',
    kind: 'bool',
    type: 'bool',
    params: [],
    get: (state) => state.finished,
  },
  {
    template: 'gamestate.winningTeam',
    label: '获胜队伍',
    group: 'global',
    kind: 'int',
    type: 'int',
    nullable: true,
    params: [],
    get: (state) => state.winningTeam,
  },
  {
    template: 'gamestate.intentSeq',
    label: '意图计数',
    group: 'global',
    kind: 'int',
    type: 'int',
    params: [],
    get: (state) => state.triggerRuntime?.intentSeq ?? 0,
  },
  {
    template: 'gamestate.turnSeq',
    label: '结束回合计数',
    group: 'global',
    kind: 'int',
    type: 'int',
    params: [],
    get: (state) => state.triggerRuntime?.turnSeq ?? 0,
  },
  {
    template: 'gamestate.lastIntentType',
    label: '上一个意图',
    group: 'global',
    kind: 'intent',
    type: 'intentType',
    nullable: true,
    params: [],
    get: (state) => state.triggerRuntime?.lastIntentType ?? null,
  },
  {
    template: 'gamestate.forces.{seat}.alive',
    label: '势力存活',
    group: 'force',
    kind: 'bool',
    type: 'bool',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.alive ?? false);
    },
  },
  {
    template: 'gamestate.forces.{seat}.exists',
    label: '势力存在',
    group: 'force',
    kind: 'bool',
    type: 'bool',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.exists ?? false);
    },
  },
  {
    template: 'gamestate.forces.{seat}.points',
    label: '势力点数',
    group: 'force',
    kind: 'int',
    type: 'int',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.points ?? 0);
    },
  },
  {
    template: 'gamestate.forces.{seat}.team',
    label: '势力队伍',
    group: 'force',
    kind: 'int',
    type: 'int',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.team ?? 0);
    },
  },
  {
    template: 'gamestate.forces.{seat}.name',
    label: '势力名称',
    group: 'force',
    kind: 'text',
    type: 'string',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.name ?? '');
    },
  },
  {
    template: 'gamestate.forces.{seat}.flag',
    label: '势力旗帜',
    group: 'force',
    kind: 'int',
    type: 'int',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.flag ?? 0);
    },
  },
  {
    template: 'gamestate.forces.{seat}.computer',
    label: '势力 AI 难度',
    group: 'force',
    kind: 'difficulty',
    type: 'difficulty',
    params: [{ name: 'seat', type: 'seat', enumerable: true }],
    get: (state, args) => {
      const seat = resolveSeatArg(state, args.seat);
      return seat === null ? undefined : (forceOf(state, seat)?.computer ?? 255);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.terrain',
    label: '地块地形',
    group: 'tile',
    kind: 'terrain',
    type: 'terrain',
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const tile = resolveTileArg(state, args.tile);
      return tile === null ? undefined : state.tiles[tile]?.terrain;
    },
  },
  {
    template: 'gamestate.tiles.{tile}.fog',
    label: '地块迷雾模式',
    group: 'tile',
    kind: 'bool',
    type: 'bool',
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const tile = resolveTileArg(state, args.tile);
      return tile === null ? undefined : isTileFogged(state, tile);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.exists',
    label: '地块是否有兵',
    group: 'tile',
    kind: 'bool',
    type: 'bool',
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const tile = resolveTileArg(state, args.tile);
      return tile === null ? undefined : !!state.tiles[tile]?.soldier;
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.owner',
    label: '地块守军归属',
    group: 'tile',
    kind: 'owner',
    type: 'owner',
    nullable: true,
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const soldier = soldierOf(state, resolveTileArg(state, args.tile));
      return soldier === undefined ? undefined : (soldier?.owner ?? null);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.strength',
    label: '地块守军兵力',
    group: 'tile',
    kind: 'int',
    type: 'int',
    nullable: true,
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const soldier = soldierOf(state, resolveTileArg(state, args.tile));
      return soldier === undefined ? undefined : (soldier?.strength ?? null);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.isLinked',
    label: '地块守军是否连兵',
    group: 'tile',
    kind: 'bool',
    type: 'bool',
    nullable: true,
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const soldier = soldierOf(state, resolveTileArg(state, args.tile));
      return soldier === undefined ? undefined : (soldier ? soldier.isLinked : null);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.hasMovement',
    label: '地块守军是否有移动力',
    group: 'tile',
    kind: 'bool',
    type: 'bool',
    nullable: true,
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const soldier = soldierOf(state, resolveTileArg(state, args.tile));
      return soldier === undefined ? undefined : (soldier ? soldier.hasMovement : null);
    },
  },
  {
    template: 'gamestate.tiles.{tile}.soldier.counter',
    label: '地块守军反击次数',
    group: 'tile',
    kind: 'int',
    type: 'int',
    nullable: true,
    params: [{ name: 'tile', type: 'tile', enumerable: true }],
    get: (state, args) => {
      const soldier = soldierOf(state, resolveTileArg(state, args.tile));
      return soldier === undefined ? undefined : (soldier ? soldier.counter : null);
    },
  },
  {
    template: 'gamestate.fogOverrides.enabled',
    label: '迷雾覆盖是否开启',
    group: 'fog',
    kind: 'bool',
    type: 'bool',
    nullable: true,
    params: [],
    get: (state) => state.fogOverrides?.enabled ?? null,
  },
  {
    template: 'gamestate.triggerRuntime.firedCounts.{trigger}',
    label: '触发器已触发次数',
    group: 'trigger',
    kind: 'int',
    type: 'int',
    params: [{ name: 'trigger', type: 'triggerId', enumerable: true }],
    get: (state, args) => state.triggerRuntime?.firedCounts[args.trigger ?? ''] ?? 0,
  },
  {
    template: 'gamestate.texts.{text}.visible',
    label: '文本状态',
    group: 'text',
    kind: 'textVisible',
    type: 'bool',
    params: [{ name: 'text', type: 'textId', enumerable: true }],
    get: (state, args) => !!state.triggerRuntime?.visibleTexts?.[args.text ?? ''],
  },
  {
    template: 'gamestate.texts.{text}.option',
    label: '已选选项',
    group: 'text',
    kind: 'int',
    type: 'int',
    params: [{ name: 'text', type: 'textId', enumerable: true }],
    get: (state, args) => state.triggerRuntime?.choiceValues?.[args.text ?? ''],
  },
  {
    template: 'gamestate.vars.{var}',
    label: '数字变量',
    group: 'var',
    kind: 'int',
    type: 'int',
    params: [{ name: 'var', type: 'varId', enumerable: true }],
    get: (state, args) => state.triggerRuntime?.numberVars?.[args.var ?? ''],
  },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

for (const field of BUILTIN_FIELDS) registerGamestateField(field);

/** 已注册的内置 gamestate 字段（顺序即下拉顺序）。 */
export const STATE_PATH_DEFS: readonly GamestateFieldDef[] = allGamestateFields();

function compileTemplate(def: GamestateFieldDef): RegExp {
  const parts = def.template.split(/(\{seat\}|\{tile\}|\{trigger\}|\{text\}|\{var\})/);
  let pattern = '^';
  for (const part of parts) {
    if (part === '{seat}' || part === '{tile}') pattern += '([^.]+)';
    else if (part === '{trigger}' || part === '{text}' || part === '{var}') pattern += '(.+)';
    else pattern += escapeRegExp(part);
  }
  return new RegExp(`${pattern}$`);
}

const COMPILED = STATE_PATH_DEFS.map((def) => ({ def, re: compileTemplate(def) }));

export interface ParsedStatePath {
  def: StatePathDef;
  args: Record<string, string>;
}

export function parseStatePath(path: string): ParsedStatePath | null {
  for (const { def, re } of COMPILED) {
    const match = re.exec(path);
    if (!match) continue;
    const args: Record<string, string> = {};
    def.params.forEach((param, index) => {
      args[param.name] = match[index + 1];
    });
    return { def, args };
  }
  return null;
}

export function parseStatePathTemplate(path: string): StatePathDef | null {
  const parsed = parseStatePath(path);
  if (parsed) return parsed.def;
  return STATE_PATH_DEFS.find((def) => def.template === path) ?? null;
}

const TEMPLATE_TOKEN_RE = /\{(seat|tile|trigger|text|var)\}/g;

export function fillStatePath(template: string, args: Record<string, string>): string {
  return template.replace(TEMPLATE_TOKEN_RE, (_, key: string) => String(args[key] ?? ''));
}

export interface StatePathContext {
  total: number;
  seats: ReadonlySet<number>;
  ids: ReadonlySet<string>;
  texts?: ReadonlySet<string>;
  vars?: ReadonlySet<string>;
}

export function validateStatePath(path: string, ctx: StatePathContext): boolean {
  const parsed = parseStatePath(path);
  if (!parsed) return false;
  for (const param of parsed.def.params) {
    const raw = parsed.args[param.name];
    if (param.name === 'seat') {
      if (raw === 'player') continue;
      const seat = Number(raw);
      if (!Number.isInteger(seat) || !ctx.seats.has(seat)) return false;
    } else if (param.name === 'tile') {
      const tile = Number(raw);
      if (!Number.isInteger(tile) || tile < 0 || tile >= ctx.total) return false;
    } else if (param.name === 'trigger') {
      if (!ctx.ids.has(raw)) return false;
    } else if (param.name === 'text') {
      if (!(ctx.texts ?? new Set<string>()).has(raw)) return false;
    } else if (param.name === 'var') {
      if (!(ctx.vars ?? new Set<string>()).has(raw)) return false;
    }
  }
  return true;
}

const PHASE_VALUES = new Set(['PREPARE', 'ACTION', 'ADD_POINT', 'END']);
const TERRAIN_VALUES = new Set([0, 1, 3, 4, 5]);
const DIFFICULTY_VALUES = new Set([1, 2, 3, 255]);
const INTENT_VALUES = new Set([
  'MOVE',
  'ATTACK',
  'ADD_POINT',
  'SWITCH_PHASE',
  'SURRENDER',
  'CHOOSE_TEXT',
]);

export function validateStateValueKind(
  kind: StateValueKind,
  value: unknown,
  ctx: StatePathContext,
  nullable = false,
): boolean {
  if (value === null) return nullable || kind === 'owner';
  switch (kind) {
    case 'int':
      return typeof value === 'number' && Number.isInteger(value);
    case 'bool':
    case 'textVisible':
      return typeof value === 'boolean';
    case 'text':
      return typeof value === 'string';
    case 'phase':
      return typeof value === 'string' && PHASE_VALUES.has(value);
    case 'terrain':
      return typeof value === 'number' && TERRAIN_VALUES.has(value);
    case 'difficulty':
      return typeof value === 'number' && DIFFICULTY_VALUES.has(value);
    case 'seat':
      return value === 'player' || (typeof value === 'number' && ctx.seats.has(value));
    case 'owner':
      return (
        value === 'player' ||
        (typeof value === 'number' && (value === 0 || value === 255 || ctx.seats.has(value)))
      );
    case 'intent':
      return typeof value === 'string' && INTENT_VALUES.has(value);
  }
}

export function validateStateValue(path: string, value: unknown, ctx: StatePathContext): boolean {
  const parsed = parseStatePath(path);
  if (!parsed) return false;
  return validateStateValueKind(parsed.def.kind, value, ctx, !!parsed.def.nullable);
}

export function resolveStatePath(state: GameState, path: string): unknown {
  const parsed = parseStatePath(path);
  if (!parsed) return undefined;
  try {
    return parsed.def.get(state, parsed.args);
  } catch {
    return undefined;
  }
}

function forceName(state: GameState, seat: number): string {
  return forceOf(state, seat)?.name || `P${seat}`;
}

export function formatStateValue(state: GameState, def: StatePathDef, value: unknown): string {
  if (value === null || value === undefined) return '无';
  switch (def.kind) {
    case 'bool':
      return value ? '是' : '否';
    case 'phase':
      return PHASE_LABELS[String(value)] ?? String(value);
    case 'terrain':
      return TERRAIN_LABELS[Number(value)] ?? String(value);
    case 'difficulty':
      return DIFFICULTY_LABELS[Number(value)] ?? String(value);
    case 'intent':
      return INTENT_LABELS[String(value)] ?? String(value);
    case 'textVisible':
      return value ? '展示' : '隐藏';
    case 'seat':
      return forceName(state, Number(value));
    case 'owner': {
      const owner = Number(value);
      if (owner === 0) return '野生';
      if (owner === 255) return '阻挡';
      return forceName(state, owner);
    }
    default:
      return String(value);
  }
}

const TOKEN_RE = /\{gamestate\.([^{}]+)\}/g;

export function stateTextTokens(template: string): string[] {
  const out: string[] = [];
  for (const match of template.matchAll(TOKEN_RE)) out.push(`gamestate.${match[1]}`);
  return out;
}

export function validateStateText(template: string, ctx: StatePathContext): boolean {
  for (const path of stateTextTokens(template)) {
    if (!validateStatePath(path, ctx)) return false;
  }
  return true;
}

export function formatStateText(state: GameState, template: string): string {
  return template.replace(TOKEN_RE, (token, path: string) => {
    const full = `gamestate.${path}`;
    const parsed = parseStatePath(full);
    if (!parsed) return token;
    const value = resolveStatePath(state, full);
    if (value === undefined) return token;
    return formatStateValue(state, parsed.def, value);
  });
}

export interface StateTextTokenInfo {
  /** 原文 token，含花括号。 */
  token: string;
  /** 去掉花括号的完整路径，形如 gamestate.tiles.12.terrain */
  path: string;
  /** 命中的字段定义；未知路径为 null。 */
  def: StatePathDef | null;
  /** 已填入的参数值。 */
  args: Record<string, string>;
  /** 运行期可解析（字段存在且不在 nullable 白名单外）。 */
  valid: boolean;
}

/** 文本编辑器：把路径模板 + 参数值拼成可插入的 `{gamestate...}` token。 */
export function stateTextToken(template: string, args: Record<string, string>): string {
  return `{${fillStatePath(template, args)}}`;
}

/** 文本编辑器：解析文本里的全部 `{gamestate...}` token（预览与提示用）。 */
export function parseStateTextTokens(template: string): StateTextTokenInfo[] {
  const infos: StateTextTokenInfo[] = [];
  for (const match of template.matchAll(TOKEN_RE)) {
    const path = `gamestate.${match[1]}`;
    const parsed = parseStatePath(path);
    infos.push({
      token: match[0],
      path,
      def: parsed?.def ?? null,
      args: parsed?.args ?? {},
      valid: !!parsed && statePathSupported(parsed.def),
    });
  }
  return infos;
}

// ---------- 类型映射（§6.5）：全部来自 gamestate 字段声明 ----------

/** 路径模板 → 值 kind；未知或暂不支持（nullable 白名单外）返回 undefined。 */
export function statePathValueKind(template: string): StateValueKind | undefined {
  const parsed = parseStatePath(template);
  if (!parsed || !statePathSupported(parsed.def)) return undefined;
  return parsed.def.kind;
}

/** 路径模板 → 值类型（字段声明的 type）。 */
export function statePathValueType(template: string): TypeId | undefined {
  const parsed = parseStatePath(template);
  if (!parsed || !statePathSupported(parsed.def)) return undefined;
  return parsed.def.type;
}

/** 路径模板 → 参数类型表（字段声明的 params）。 */
export function statePathArgTypes(template: string): Record<string, TypeId> | undefined {
  const parsed = parseStatePath(template);
  if (!parsed || !statePathSupported(parsed.def)) return undefined;
  return gamestateArgTypes(parsed.def);
}

/**
 * 无字段上下文的参数类型兜底（宏洞）：从字段声明里取该参数名第一次出现的类型。
 * 有字段时请用 gamestateParamType。
 */
export function stateArgTypeId(name: string): TypeId | undefined {
  for (const field of STATE_PATH_DEFS) {
    const param = field.params.find((entry) => entry.name === name);
    if (param) return param.type;
  }
  return undefined;
}

/** 该值类型允许的比较；只有 ordered 类型支持大小比较。 */
export function stateCompareValues(typeId: TypeId): string[] {
  return getTypeDef(typeId)?.ordered
    ? ['=', '!=', '>', '<', '>=', '<=', 'changed']
    : ['=', '!=', 'changed'];
}

/**
 * nullable 路径白名单：目前只支持 owner（可空 seat）。
 * 其余 nullable 路径从 statePath 域排除、校验期拒绝。
 */
export function statePathSupported(def: GamestateFieldDef): boolean {
  return gamestateSupported(def);
}

export function statePathOptions(): DomainOption[] {
  return STATE_PATH_DEFS.filter(statePathSupported).map((def) => ({
    value: def.template,
    label: def.label,
    group: def.group,
    meta: { kind: def.kind, params: def.params.map((param) => param.name) },
  }));
}
