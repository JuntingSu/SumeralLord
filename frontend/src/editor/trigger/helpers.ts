// 触发器新 UI 的构建辅助：把旧 scripteditor 中与渲染无关的小函数集中到这里。
import type { CatalogNode, CatalogParam } from '../legacy/catalog';
import StatePaths from '../legacy/statepaths';
import * as ValueModel from '../legacy/trigger-value-model';

/** 无地图模式：所有座位/地块/触发器/文本/变量 id 都视为合法 */
const ALWAYS_HAS = { has: () => true } as unknown as ReadonlySet<never>;

export function relaxedStateCtx() {
  return {
    total: Number.MAX_SAFE_INTEGER,
    seats: ALWAYS_HAS as unknown as ReadonlySet<number>,
    ids: ALWAYS_HAS as unknown as ReadonlySet<string>,
    texts: ALWAYS_HAS as unknown as ReadonlySet<string>,
    vars: ALWAYS_HAS as unknown as ReadonlySet<string>,
  };
}

export function relaxedBuildCtx() {
  return {
    total: Number.MAX_SAFE_INTEGER,
    seats: ALWAYS_HAS as unknown as ReadonlySet<number>,
    teams: ALWAYS_HAS as unknown as ReadonlySet<number>,
    seatCount: Number.MAX_SAFE_INTEGER,
    ids: ALWAYS_HAS as unknown as ReadonlySet<string>,
    texts: ALWAYS_HAS as unknown as ReadonlySet<string>,
    vars: ALWAYS_HAS as unknown as ReadonlySet<string>,
  };
}

export function patchParamsOf(def: CatalogNode | null | undefined): CatalogParam[] {
  return (def?.params || []).filter((p) => p.patch);
}

export function patchDefaultValue(param: CatalogParam): string {
  if (param.unchanged) return 'unchanged';
  if (param.def !== undefined && param.def !== '') return param.def;
  if (param.type === 'bool') return 'false';
  return '';
}

export function mapStateCtx(
  map: { row: number; column: number; player_list: Array<{ seat: number }>; triggers?: Array<{ id: string }> } | null,
  collectTextIds: () => Set<string>,
  collectVarIds: () => Set<string>,
) {
  return {
    total: map ? map.row * map.column : 0,
    seats: map ? [...map.player_list].sort((a, b) => a.seat - b.seat) : [],
    ids: map ? (map.triggers || []).map((t) => t.id) : [],
    texts: [...collectTextIds()],
    vars: [...collectVarIds()],
  };
}

export function defaultPathArg(
  kind: string,
  ctx: { seats: Array<{ seat: number }>; texts?: string[]; vars?: string[]; ids?: string[] },
): string {
  if (kind === 'seat') return ctx.seats.length ? String(ctx.seats[0].seat) : 'player';
  if (kind === 'tile') return '0';
  if (kind === 'int') return '0';
  if (kind === 'text') return ctx.texts?.[0] ?? '';
  if (kind === 'var') return ctx.vars?.[0] ?? '';
  return ctx.ids?.[0] ?? '';
}

export function specialPathComponent(path: string): Record<string, unknown> | undefined {
  const raw = String(path || '');
  if (!raw) return undefined;
  if (/^gamestate\.vars\./.test(raw)) return { mode: 'variable', varId: raw.slice('gamestate.vars.'.length) };
  const parsed = StatePaths.parse(raw);
  if (parsed && parsed.def.params.length > 0) {
    const args: Record<string, unknown> = {};
    for (const p of parsed.def.params) args[p] = parsed.args[p];
    return { mode: 'state', path: parsed.def.template, args };
  }
  return { mode: 'state', path: raw };
}

export function specialComponentPath(
  comp: unknown,
  data: { defaultArg?: (kind: string) => unknown },
): string | null {
  if (!ValueModel.isComponent(comp)) return null;
  const mode = ValueModel.modeOf(comp);
  if (mode === 'variable') return `gamestate.vars.${(comp as { varId: string }).varId}`;
  if (mode !== 'state') return null;
  const def = StatePaths.DEFS.find((d) => d.template === (comp as { path?: string }).path);
  if (!def) return (comp as { path?: string }).path || null;
  const args: Record<string, unknown> = {};
  for (const p of def.params) {
    const v = (comp as { args?: Record<string, unknown> }).args?.[p];
    if (v !== null && typeof v === 'object') return null;
    args[p] = v !== undefined ? v : data.defaultArg ? data.defaultArg(p) : defaultPathArg(p, { seats: [] });
  }
  return StatePaths.fill(def.template, args as Record<string, string>);
}
