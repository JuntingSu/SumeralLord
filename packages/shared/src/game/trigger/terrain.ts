// 地形触发器编译：把地形素材版本里的相对规则，按当前棋盘上的每个地形地块实例，
// 翻译成引擎可执行的内部 TriggerDef。相对坐标只在本文件换算为绝对地块下标。
// 实例 id 形如 terrain:<slot>:<tile>:<ruleId>，同时用于 once/状态监听/延时键。
import type { GameState } from '../types.js';
import type { TerrainRuntimeDef } from '../../terrain-catalog.js';
import type {
  TerrainRelativeTile,
  TerrainRule,
  TerrainRuleCondition,
  TerrainRuleEffect,
  TerrainStateValueRef,
} from '../../terrain-rules.js';
import type {
  TriggerCondition,
  TriggerDef,
  TriggerEffect,
  TriggerParamRef,
  TriggerPathArg,
  TriggerValueExpr,
} from './types.js';
import { fillStatePath, parseStatePathTemplate } from './state.js';

const INSTANCE_PREFIX = 'terrain:';

export function terrainTriggerId(slot: number, tile: number, ruleId: string): string {
  return `${INSTANCE_PREFIX}${slot}:${tile}:${ruleId}`;
}

export function terrainInstanceVarId(slot: number, tile: number, varId: string): string {
  return `${INSTANCE_PREFIX}${slot}:${tile}:${varId}`;
}

interface CompileCtx {
  slot: number;
  tile: number;
  rows: number;
  columns: number;
  cylindrical: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRelativeTile(value: unknown): value is TerrainRelativeTile {
  return isRecord(value) && typeof value.q === 'number' && typeof value.r === 'number';
}

/** odd-r offset → axial（与 distance.ts 的 axialOf 一致） */
function axialOf(row: number, col: number): { q: number; r: number } {
  return { q: col - ((row - (row & 1)) >> 1), r: row };
}

/** 锚点 + 轴向偏移 → 绝对地块下标；越界返回 null；滚筒地图按列 wrap */
function absoluteTile(relative: TerrainRelativeTile, ctx: CompileCtx): number | null {
  const anchorRow = Math.floor(ctx.tile / ctx.columns);
  const anchorCol = ctx.tile % ctx.columns;
  const anchor = axialOf(anchorRow, anchorCol);
  const row = anchor.r + relative.r;
  if (row < 0 || row >= ctx.rows) return null;
  let col = anchor.q + relative.q + ((row - (row & 1)) >> 1);
  if (col < 0 || col >= ctx.columns) {
    if (!ctx.cylindrical || ctx.columns <= 0) return null;
    col = ((col % ctx.columns) + ctx.columns) % ctx.columns;
  }
  return row * ctx.columns + col;
}

/** 永远不成立的条件：相对目标越界时使用 */
function falseCondition(): TriggerCondition {
  return {
    op: 'state_assert',
    path: 'gamestate.tiles.{tile}.soldier.strength',
    args: { tile: 0 },
    cmp: '=',
    value: -1,
  };
}

function translateValueExpr(value: unknown, ctx: CompileCtx): TriggerValueExpr {
  if (!isRecord(value)) return value as TriggerValueExpr;
  if (Array.isArray(value.list)) {
    return {
      ...value,
      list: value.list.map((item) => translateValueExpr(item, ctx)),
    } as TriggerValueExpr;
  }
  if (isRecord(value.assert)) {
    const assert = value.assert;
    const args = isRecord(assert.args) ? translateArgs(assert.args, ctx) : undefined;
    return { ...value, assert: { ...assert, args } } as TriggerValueExpr;
  }
  return value as TriggerValueExpr;
}

function translateArgs(args: Record<string, unknown>, ctx: CompileCtx): Record<string, TriggerPathArg> {
  const out: Record<string, TriggerPathArg> = {};
  for (const [key, raw] of Object.entries(args)) {
    if (key === 'tile' && isRelativeTile(raw)) {
      const abs = absoluteTile(raw, ctx);
      if (abs !== null) out[key] = abs;
      continue;
    }
    if (key === 'var' && typeof raw === 'string') {
      out[key] = terrainInstanceVarId(ctx.slot, ctx.tile, raw);
      continue;
    }
    if (isRecord(raw)) {
      out[key] = translateValueExpr(raw, ctx) as TriggerPathArg;
      continue;
    }
    out[key] = raw as TriggerPathArg;
  }
  return out;
}

function translateRefs(
  refs: unknown,
  ctx: CompileCtx,
): Record<string, TriggerParamRef> | undefined {
  if (!isRecord(refs)) return undefined;
  const out: Record<string, TriggerParamRef> = {};
  for (const [key, raw] of Object.entries(refs)) {
    if (!isRecord(raw) || typeof raw.gamestate !== 'string') continue;
    const ref = raw as unknown as TerrainStateValueRef;
    const args = ref.args ? translateArgs(ref.args as Record<string, unknown>, ctx) : undefined;
    out[key] = {
      gamestate: ref.gamestate,
      ...(args && Object.keys(args).length > 0 ? { args } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 把地形规则里的“当前值”引用转成地图 DSL 的 value_ref 具体路径 */
function translateRefToPath(ref: unknown, ctx: CompileCtx): string | undefined {
  if (!isRecord(ref) || typeof ref.gamestate !== 'string') return undefined;
  const path = ref.gamestate;
  if (!path.includes('{')) return path;
  const def = parseStatePathTemplate(path);
  if (!def) return undefined;
  const args = translateArgs(isRecord(ref.args) ? ref.args : {}, ctx);
  const filled: Record<string, string> = {};
  for (const key of def.params) {
    const value = args[key];
    if (value === undefined || value === null || typeof value === 'object') return undefined;
    filled[key] = String(value);
  }
  return fillStatePath(def.template, filled);
}

function translateCondition(cond: TerrainRuleCondition, ctx: CompileCtx): TriggerCondition {
  const c = cond as unknown as Record<string, unknown>;
  const refs = translateRefs(c.refs, ctx);
  const base = refs ? { refs } : {};
  switch (cond.op) {
    case 'and':
    case 'or':
      return { op: cond.op, items: cond.items.map((item) => translateCondition(item, ctx)) } as TriggerCondition;
    case 'not':
      return { op: 'not', item: translateCondition(cond.item, ctx) } as TriggerCondition;
    case 'soldier_enter':
    case 'soldier_leave':
      return { op: cond.op, tile: ctx.tile } as TriggerCondition;
    case 'turn_start':
      return { ...base, op: 'turn_start', turn: cond.turn } as TriggerCondition;
    case 'phase_start':
    case 'phase_end':
      return {
        ...base,
        op: cond.op,
        force: cond.force,
        phase: cond.phase,
        turn: cond.turn,
      } as TriggerCondition;
    case 'var_assert': {
      const valueRef = translateRefToPath(
        (cond as unknown as { refs?: Record<string, unknown> }).refs?.value,
        ctx,
      );
      return {
        op: 'state_assert',
        path: 'gamestate.vars.{var}',
        args: { var: terrainInstanceVarId(ctx.slot, ctx.tile, cond.var_id) },
        cmp: cond.cmp,
        ...(valueRef ? { value_ref: valueRef } : { value: cond.value }),
      } as TriggerCondition;
    }
    case 'soldier_assert': {
      const abs = absoluteTile(cond.tile, ctx);
      if (abs === null) return falseCondition();
      const attrPath =
        cond.attr === 'strength'
          ? 'gamestate.tiles.{tile}.soldier.strength'
          : cond.attr === 'isLinked'
            ? 'gamestate.tiles.{tile}.soldier.isLinked'
            : cond.attr === 'hasMovement'
              ? 'gamestate.tiles.{tile}.soldier.hasMovement'
              : 'gamestate.tiles.{tile}.soldier.counter';
      const valueRef = translateRefToPath(
        (cond as unknown as { refs?: Record<string, unknown> }).refs?.value,
        ctx,
      );
      return {
        op: 'state_assert',
        path: attrPath,
        args: { tile: abs },
        cmp: cond.cmp,
        ...(valueRef ? { value_ref: valueRef } : { value: cond.value }),
      } as TriggerCondition;
    }
  }
}

function translateEffects(effect: TerrainRuleEffect, ctx: CompileCtx): TriggerEffect[] {
  const refs = translateRefs((effect as unknown as Record<string, unknown>).refs, ctx);
  const base = refs ? { refs } : {};
  switch (effect.op) {
    case 'update_soldier':
      return effect.tiles
        .map((tile) => absoluteTile(tile, ctx))
        .filter((tile): tile is number => tile !== null)
        .map((tile) => ({
          ...base,
          op: 'update_soldier',
          tile,
          patch: { ...effect.patch },
        }) as TriggerEffect);
    case 'spawn_soldier':
      return effect.tiles
        .map((tile) => absoluteTile(tile, ctx))
        .filter((tile): tile is number => tile !== null)
        .map((tile) => ({
          ...base,
          op: 'spawn_soldier',
          tile,
          force: effect.force,
          strength: effect.strength,
          movement: effect.movement,
        }) as TriggerEffect);
    case 'remove_soldier':
      return effect.tiles
        .map((tile) => absoluteTile(tile, ctx))
        .filter((tile): tile is number => tile !== null)
        .map((tile) => ({ ...base, op: 'remove_soldier', tile }) as TriggerEffect);
    case 'declare':
      return [
        {
          ...base,
          op: 'declare',
          var_id: terrainInstanceVarId(ctx.slot, ctx.tile, effect.var_id),
          init: effect.init,
        } as TriggerEffect,
      ];
    case 'change':
      return [
        {
          ...base,
          op: 'change',
          var_id: terrainInstanceVarId(ctx.slot, ctx.tile, effect.var_id),
          operator: effect.operator,
          param: effect.param,
        } as TriggerEffect,
      ];
    case 'set_tile_fog':
      return effect.tiles
        .map((tile) => absoluteTile(tile, ctx))
        .filter((tile): tile is number => tile !== null)
        .map((tile) => ({ ...base, op: 'set_tile_fog', tile, mode: effect.mode }) as TriggerEffect);
    case 'clear_force':
      return [{ ...base, op: 'clear_force', force: effect.force } as TriggerEffect];
    case 'update_force':
      return [
        {
          ...base,
          op: 'update_force',
          force: effect.force,
          patch: { ...effect.patch },
        } as TriggerEffect,
      ];
  }
}

function compileRule(
  slot: number,
  tile: number,
  rule: TerrainRule,
  state: GameState,
): TriggerDef | null {
  const ctx: CompileCtx = {
    slot,
    tile,
    rows: state.rows,
    columns: state.columns,
    cylindrical: state.cylindrical,
  };
  const effects = rule.effects.flatMap((effect) => translateEffects(effect, ctx));
  if (effects.length === 0) return null;
  return {
    id: terrainTriggerId(slot, tile, rule.id),
    priority: rule.priority,
    once: rule.once,
    repeatable: rule.repeatable,
    delay: rule.delay,
    when: translateCondition(rule.when, ctx),
    effects,
    terrain: { slot, tile, rule_id: rule.id },
  };
}

/** 当前棋盘上所有地形规则实例编译结果（按槽位/地块/规则顺序稳定生成） */
export function compileTerrainTriggers(state: GameState): TriggerDef[] {
  const defs = state.terrainDefs ?? [];
  if (defs.length === 0) return [];
  const out: TriggerDef[] = [];
  const slots = [...defs].sort((a, b) => a.slot - b.slot);
  for (const def of slots) {
    const rules = def.logic.rules ?? [];
    if (rules.length === 0) continue;
    for (let tile = 0; tile < state.tiles.length; tile += 1) {
      if (state.tiles[tile].terrain !== def.slot) continue;
      for (const rule of rules) {
        const compiled = compileRule(def.slot, tile, rule, state);
        if (compiled) out.push(compiled);
      }
    }
  }
  return out;
}

/** 地图/地形定义是否含任何地形规则（用于 triggerMode 判定） */
export function hasTerrainRules(defs: readonly TerrainRuntimeDef[] | undefined): boolean {
  return (defs ?? []).some((def) => (def.logic.rules ?? []).length > 0);
}
