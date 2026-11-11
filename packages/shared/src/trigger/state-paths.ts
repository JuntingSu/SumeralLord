// gamestate 路径白名单（§6.5 / §5.2）：模板、读取、校验与格式化。
// 迁移说明：本文件在 P2 只被新内核内部引用，暂不从 trigger/index 导出，
// 避免包根与旧 game/trigger/state.ts 的导出同名冲突；P3 删除旧引擎后再导出。
import type { GameState } from '../game/types.js';
import { isTileFogged } from '../game/fog.js';
import type { DomainOption } from './domains.js';
import type { TypeId } from './model.js';
import { nullableOf } from './types/catalog.js';

export type StateValueKind =
  | 'int'
  | 'bool'
  | 'text'
  | 'phase'
  | 'terrain'
  | 'difficulty'
  | 'seat'
  | 'owner'
  | 'intent'
  | 'textVisible';

export type StatePathGroup = 'global' | 'force' | 'tile' | 'fog' | 'trigger' | 'text' | 'var';

export interface StatePathDef {
  /** 路径模板，如 gamestate.forces.{seat}.points */
  template: string;
  label: string;
  group: StatePathGroup;
  kind: StateValueKind;
  /** 该路径的取值可能为 null */
  nullable?: boolean;
  /** 模板里的动态参数，按出现顺序 */
  params: Array<'seat' | 'tile' | 'trigger' | 'text' | 'var'>;
  get: (state: GameState, args: Record<string, string>) => unknown;
}

const PHASE_LABELS: Record<string, string> = {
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

export const STATE_PATH_DEFS: StatePathDef[] = [
  {
    template: 'gamestate.turn',
    label: '当前回合',
    group: 'global',
    kind: 'int',
    params: [],
    get: (state) => state.turn,
  },
  {
    template: 'gamestate.phase',
    label: '当前阶段',
    group: 'global',
    kind: 'phase',
    params: [],
    get: (state) => state.phase,
  },
  {
    template: 'gamestate.currentSeat',
    label: '当前行动势力',
    group: 'global',
    kind: 'seat',
    params: [],
    get: (state) => state.currentSeat,
  },
  {
    template: 'gamestate.controlledSeat',
    label: '玩家控制势力',
    group: 'global',
    kind: 'seat',
    nullable: true,
    params: [],
    get: (state) => state.controlledSeat,
  },
  {
    template: 'gamestate.finished',
    label: '对局是否结束',
    group: 'global',
    kind: 'bool',
    params: [],
    get: (state) => state.finished,
  },
  {
    template: 'gamestate.winningTeam',
    label: '获胜队伍',
    group: 'global',
    kind: 'int',
    nullable: true,
    params: [],
    get: (state) => state.winningTeam,
  },
  {
    template: 'gamestate.intentSeq',
    label: '意图计数',
    group: 'global',
    kind: 'int',
    params: [],
    get: (state) => state.triggerRuntime?.intentSeq ?? 0,
  },
  {
    template: 'gamestate.turnSeq',
    label: '结束回合计数',
    group: 'global',
    kind: 'int',
    params: [],
    get: (state) => state.triggerRuntime?.turnSeq ?? 0,
  },
  {
    template: 'gamestate.lastIntentType',
    label: '上一个意图',
    group: 'global',
    kind: 'intent',
    nullable: true,
    params: [],
    get: (state) => state.triggerRuntime?.lastIntentType ?? null,
  },
  {
    template: 'gamestate.forces.{seat}.alive',
    label: '势力存活',
    group: 'force',
    kind: 'bool',
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['seat'],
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
    params: ['tile'],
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
    params: ['tile'],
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
    params: ['tile'],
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
    nullable: true,
    params: ['tile'],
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
    nullable: true,
    params: ['tile'],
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
    nullable: true,
    params: ['tile'],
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
    nullable: true,
    params: ['tile'],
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
    nullable: true,
    params: ['tile'],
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
    nullable: true,
    params: [],
    get: (state) => state.fogOverrides?.enabled ?? null,
  },
  {
    template: 'gamestate.triggerRuntime.firedCounts.{trigger}',
    label: '触发器已触发次数',
    group: 'trigger',
    kind: 'int',
    params: ['trigger'],
    get: (state, args) => state.triggerRuntime?.firedCounts[args.trigger ?? ''] ?? 0,
  },
  {
    template: 'gamestate.texts.{text}.visible',
    label: '文本状态',
    group: 'text',
    kind: 'textVisible',
    params: ['text'],
    get: (state, args) => !!state.triggerRuntime?.visibleTexts?.[args.text ?? ''],
  },
  {
    template: 'gamestate.texts.{text}.option',
    label: '已选选项',
    group: 'text',
    kind: 'int',
    params: ['text'],
    get: (state, args) => state.triggerRuntime?.choiceValues?.[args.text ?? ''],
  },
  {
    template: 'gamestate.vars.{var}',
    label: '数字变量',
    group: 'var',
    kind: 'int',
    params: ['var'],
    get: (state, args) => state.triggerRuntime?.numberVars?.[args.var ?? ''],
  },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileTemplate(def: StatePathDef): RegExp {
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
      args[param] = match[index + 1];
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
    const raw = parsed.args[param];
    if (param === 'seat') {
      if (raw === 'player') continue;
      const seat = Number(raw);
      if (!Number.isInteger(seat) || !ctx.seats.has(seat)) return false;
    } else if (param === 'tile') {
      const tile = Number(raw);
      if (!Number.isInteger(tile) || tile < 0 || tile >= ctx.total) return false;
    } else if (param === 'trigger') {
      if (!ctx.ids.has(raw)) return false;
    } else if (param === 'text') {
      if (!(ctx.texts ?? new Set<string>()).has(raw)) return false;
    } else if (param === 'var') {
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

// ---------- 类型映射（§6.5） ----------

/** StateValueKind → TypeId；nullable 只白名单 owner。 */
export function stateKindTypeId(kind: StateValueKind, nullable: boolean): TypeId {
  if (nullable && kind === 'owner') return nullableOf('seat');
  switch (kind) {
    case 'int':
      return 'int';
    case 'bool':
    case 'textVisible':
      return 'bool';
    case 'text':
      return 'string';
    case 'phase':
      return 'phase';
    case 'terrain':
      return 'terrain';
    case 'difficulty':
      return 'difficulty';
    case 'seat':
      return 'seat';
    case 'owner':
      return 'owner';
    case 'intent':
      return 'intentType';
  }
}

/**
 * nullable 路径白名单：目前只支持 owner（Nullable<seat>）。
 * 其余 nullable 路径从 statePath 域排除，校验期拒绝。
 */
export function statePathSupported(def: StatePathDef): boolean {
  return !def.nullable || def.kind === 'owner';
}

export function statePathOptions(): DomainOption[] {
  return STATE_PATH_DEFS.filter(statePathSupported).map((def) => ({
    value: def.template,
    label: def.label,
    group: def.group,
    meta: { kind: def.kind, params: def.params },
  }));
}

/** 路径模板参数 → TypeId（seat 参数只接受具体座次；player 由 current_player 组件表达）。 */
export function stateArgTypeId(param: StatePathDef['params'][number]): TypeId {
  switch (param) {
    case 'seat':
      return 'seat';
    case 'tile':
      return 'tile';
    case 'trigger':
      return 'triggerId';
    case 'text':
      return 'textId';
    case 'var':
      return 'varId';
  }
}
