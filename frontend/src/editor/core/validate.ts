// 地图校验：保留旧 validate.js 的逐条错误文案，状态路径/取值校验复用 @dl/shared。
import {
  parseStatePath,
  parseStatePathTemplate,
  validateStatePath,
  validateStateText,
  validateMapData,
  type StatePathContext,
  type StatePathDef,
  type StateValueKind,
} from '@dl/shared';
import type { MapFileData } from '@dl/shared';
import { NO_SOLDIER_TERRAIN, TILE_OWNER } from './constants';

export type IssueLevel = 'error' | 'warn';

export interface MapIssue {
  level: IssueLevel;
  text: string;
}

type AnyObj = Record<string, any>;

const PHASES = new Set(['PREPARE', 'ACTION', 'ADD_POINT', 'END']);
const TERRAINS = new Set([0, 1, 3, 4, 5]);
const DIFFICULTIES = new Set([1, 2, 3, 255]);
const INTENTS = new Set(['MOVE', 'ATTACK', 'ADD_POINT', 'SWITCH_PHASE', 'SURRENDER', 'CHOOSE_TEXT']);

function validateKindValue(
  kind: StateValueKind,
  value: unknown,
  ctx: StatePathContext,
  nullable = false,
  terrains: ReadonlySet<number> = TERRAINS,
): boolean {
  if (value === null) return !!nullable || kind === 'owner';
  switch (kind) {
    case 'int':
      return typeof value === 'number' && Number.isInteger(value);
    case 'bool':
      return typeof value === 'boolean';
    case 'text':
      return typeof value === 'string';
    case 'phase':
      return typeof value === 'string' && PHASES.has(value);
    case 'terrain':
      return typeof value === 'number' && terrains.has(value);
    case 'difficulty':
      return typeof value === 'number' && DIFFICULTIES.has(value);
    case 'seat':
      return value === 'player' || (typeof value === 'number' && ctx.seats.has(value));
    case 'owner':
      return (
        value === 'player' ||
        (typeof value === 'number' && (value === 0 || value === 255 || ctx.seats.has(value)))
      );
    case 'intent':
      return typeof value === 'string' && INTENTS.has(value);
    case 'textVisible':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

function checkStateConditions(
  c: unknown,
  label: string,
  ctx: StatePathContext,
  issues: MapIssue[],
  terrains: ReadonlySet<number> = TERRAINS,
): void {
  const cond = c as AnyObj | null;
  if (!cond || typeof cond !== 'object') return;
  if ((cond.op === 'and' || cond.op === 'or') && Array.isArray(cond.items)) {
    cond.items.forEach((x) => checkStateConditions(x, label, ctx, issues, terrains));
    return;
  }
  if (cond.op === 'not') {
    checkStateConditions(cond.item, label, ctx, issues, terrains);
    return;
  }
  if (cond.op === 'state_assert') {
    const templateDef: StatePathDef | null =
      typeof cond.path === 'string' ? parseStatePathTemplate(cond.path) : null;
    if (templateDef && templateDef.template === cond.path) {
      const args = cond.args && typeof cond.args === 'object' ? (cond.args as AnyObj) : {};
      for (const p of templateDef.params) {
        const arg = args[p];
        if (arg === undefined) {
          issues.push({ level: 'error', text: `${label}：筛选参数 ${p} 缺少取值` });
        } else if (arg && typeof arg === 'object' && typeof (arg as AnyObj).gamestate === 'string') {
          if (!validateStatePath(String((arg as AnyObj).gamestate), ctx)) {
            issues.push({ level: 'error', text: `${label}：筛选参数 ${p} 引用的 gamestate 变量非法` });
          }
        } else if (
          arg &&
          typeof arg === 'object' &&
          ((arg as AnyObj).any === true || typeof (arg as AnyObj).ref === 'string')
        ) {
          // 任意 / 条件引用由 shared 校验完整语义
        }
      }
    } else if (typeof cond.path !== 'string' || !validateStatePath(cond.path, ctx)) {
      issues.push({ level: 'error', text: `${label}：未知的 gamestate 变量 ${String(cond.path)}` });
    }
    if (cond.cmp !== 'changed') {
      const kind: StateValueKind | undefined = templateDef
        ? templateDef.kind
        : parseStatePath(String(cond.path || ''))?.def.kind;
      if (cond.value_ref !== undefined) {
        if (typeof cond.value_ref !== 'string' || !validateStatePath(cond.value_ref, ctx)) {
          issues.push({ level: 'error', text: `${label}：预期值引用的 gamestate 变量非法` });
        } else if (cond.cmp !== '=' && cond.cmp !== '!=') {
          const ref = parseStatePath(cond.value_ref);
          if (kind !== 'int' || !ref || ref.def.kind !== 'int') {
            issues.push({ level: 'error', text: `${label}：只有整数变量支持大小比较` });
          }
        }
      } else if (kind && !validateKindValue(kind, cond.value, ctx, !!templateDef?.nullable, terrains)) {
        issues.push({ level: 'error', text: `${label}：预期值与 gamestate 变量类型不匹配` });
      }
    }
  }
}

/** 返回逐条 error/warn；UI 只展示 error 数，warn 保留供兼容 */
export function collectMapIssues(map: unknown): MapIssue[] {
  const issues: MapIssue[] = [];
  if (!map || typeof map !== 'object') {
    issues.push({ level: 'error', text: '地图数据为空' });
    return issues;
  }
  const m = map as AnyObj;
  const customSlots = new Set<number>();
  if (Array.isArray(m.terrain_refs)) {
    for (const ref of m.terrain_refs as AnyObj[]) {
      if (ref && typeof ref.slot === 'number') customSlots.add(ref.slot);
    }
  }
  const allTerrains = new Set<number>([...TERRAINS, ...customSlots]);

  if (typeof m.title !== 'string') issues.push({ level: 'error', text: 'title 必须为字符串' });
  if (typeof m.row !== 'number' || !Number.isInteger(m.row) || m.row < 1) {
    issues.push({ level: 'error', text: 'row 必须为正整数' });
  }
  if (typeof m.column !== 'number' || !Number.isInteger(m.column) || m.column < 1) {
    issues.push({ level: 'error', text: 'column 必须为正整数' });
  }
  if (typeof m.player_num !== 'number' || !Number.isInteger(m.player_num)) {
    issues.push({ level: 'error', text: 'player_num 必须为整数' });
  }
  if (!Array.isArray(m.player_list) || m.player_list.length === 0) {
    issues.push({ level: 'error', text: 'player_list 必须为非空数组' });
  }
  if (!Array.isArray(m.battlefield)) {
    issues.push({ level: 'error', text: 'battlefield 必须为数组' });
  } else if (m.row > 0 && m.column > 0) {
    const expect = m.row * m.column;
    if (m.battlefield.length !== expect) {
      issues.push({
        level: 'error',
        text: `battlefield 长度 ${m.battlefield.length} ≠ row×column ${expect}`,
      });
    }
  }

  const seats = new Set<number>();
  if (Array.isArray(m.player_list)) {
    if (m.player_num !== m.player_list.length) {
      issues.push({
        level: 'error',
        text: `player_num(${m.player_num}) ≠ player_list 长度(${m.player_list.length})`,
      });
    }
    (m.player_list as AnyObj[]).forEach((p, i) => {
      if (!p || typeof p.name !== 'string') {
        issues.push({ level: 'error', text: `玩家 ${i + 1}：name 必须为字符串` });
      }
      for (const k of ['team', 'computer', 'seat', 'flag']) {
        if (typeof p[k] !== 'number' || !Number.isInteger(p[k])) {
          issues.push({ level: 'error', text: `玩家 ${i + 1}：${k} 必须为整数` });
        }
      }
      if (p && typeof p.seat === 'number') {
        if (p.seat < 1 || p.seat > 127) {
          issues.push({ level: 'error', text: `玩家 ${i + 1}：seat 须在 1..127` });
        } else if (seats.has(p.seat)) {
          issues.push({ level: 'error', text: `玩家 ${i + 1}：seat=${p.seat} 重复` });
        } else {
          seats.add(p.seat);
        }
      }
    });
  }

  const terrainOk = allTerrains;
  const ownerOk = (o: number): boolean =>
    o === TILE_OWNER.EMPTY || o === TILE_OWNER.BLOCKER || o === TILE_OWNER.WILD || (o >= 1 && o <= 127);
  let terrain2 = 0;
  let soldierOnBroken = 0;
  let soldierOnEmpty = 0;
  if (Array.isArray(m.battlefield)) {
    (m.battlefield as unknown[]).forEach((tile, i) => {
      if (!Array.isArray(tile) || tile.length !== 3) {
        issues.push({ level: 'error', text: `地块 ${i}：必须为 [地形,归属,兵力] 三元组` });
        return;
      }
      const [t, o, s] = tile as [number, number, number];
      const bad = !Number.isInteger(t) || !Number.isInteger(o) || !Number.isInteger(s);
      if (bad) issues.push({ level: 'error', text: `地块 ${i}：地形/归属/兵力必须为整数` });
      if (!terrainOk.has(t)) {
        if (t === 2) terrain2 += 1;
        issues.push({
          level: 'error',
          text: `地块 ${i}：地形值 ${t} 非法（合法 0/1/3/4/5 或已引用槽位 64..）`,
        });
      }
      if (!ownerOk(o)) {
        issues.push({ level: 'error', text: `地块 ${i}：归属值 ${o} 非法（合法 128/0/255 或 1..127）` });
      }
      if (s < 0) issues.push({ level: 'error', text: `地块 ${i}：兵力 ${s} 不能为负` });
      if (NO_SOLDIER_TERRAIN.has(t) && (o !== TILE_OWNER.EMPTY || s !== 0)) soldierOnBroken += 1;
      if (o === TILE_OWNER.EMPTY && s !== 0) soldierOnEmpty += 1;
    });
  }
  if (terrain2 > 0) issues.push({ level: 'warn', text: `发现 ${terrain2} 个废弃地形编码 2` });
  if (soldierOnBroken > 0) {
    issues.push({ level: 'warn', text: `${soldierOnBroken} 个山地/虚空格存在兵力（应无兵）` });
  }
  if (soldierOnEmpty > 0) {
    issues.push({ level: 'warn', text: `${soldierOnEmpty} 个无主格存在兵力（应 0）` });
  }

  if (m.triggers !== undefined) {
    if (!Array.isArray(m.triggers)) {
      issues.push({ level: 'error', text: 'triggers 必须为数组' });
    } else if (m.triggers.length > 0) {
      if (m.trigger_schema_version !== 2) {
        issues.push({ level: 'error', text: '含触发器的地图必须使用 trigger_schema_version = 2' });
      }
      const ids = new Set<string>();
      const texts = new Set<string>();
      const vars = new Set<string>();
      const pathCtx: StatePathContext = {
        total: m.row * m.column,
        seats,
        ids: new Set((m.triggers as AnyObj[]).map((t) => String((t && t.id) || ''))),
        texts,
        vars,
      };
      for (const t of m.triggers as AnyObj[]) {
        if (!t || !Array.isArray(t.effects)) continue;
        for (const e of t.effects as AnyObj[]) {
          if (
            e &&
            (e.op === 'show_text' || e.op === 'show_choice_text' || e.op === 'hide_text') &&
            e.text_id
          ) {
            texts.add(String(e.text_id));
          }
          if (e && e.op === 'declare' && e.var_id) vars.add(String(e.var_id));
        }
      }
      (m.triggers as AnyObj[]).forEach((t, i) => {
        if (!t || typeof t !== 'object') {
          issues.push({ level: 'error', text: `触发器 ${i + 1}：必须为对象` });
          return;
        }
        if (typeof t.id !== 'string' || t.id.length === 0) {
          issues.push({ level: 'error', text: `触发器 ${i + 1}：id 必须为非空字符串` });
        } else if (ids.has(t.id)) {
          issues.push({ level: 'error', text: `触发器 ${i + 1}：id=${t.id} 重复` });
        } else {
          ids.add(t.id);
        }
        if (!t.when || typeof t.when !== 'object') {
          issues.push({ level: 'error', text: `触发器 ${i + 1}：缺少 when` });
        } else {
          checkStateConditions(t.when, `触发器 ${i + 1}`, pathCtx, issues, allTerrains);
        }
        if (Array.isArray(t.effects)) {
          (t.effects as AnyObj[]).forEach((e) => {
            if (e && e.op === 'show_text' && typeof e.text === 'string') {
              if (!validateStateText(e.text, pathCtx)) {
                issues.push({
                  level: 'error',
                  text: `触发器 ${i + 1}：文本包含未知的 gamestate 变量`,
                });
              }
            }
          });
        }
        if (!Array.isArray(t.effects) || t.effects.length === 0) {
          issues.push({ level: 'error', text: `触发器 ${i + 1}：effects 须为非空数组` });
        }
        if (t.delay !== undefined) {
          const d = t.delay as AnyObj;
          if (
            !d ||
            !Number.isInteger(d.amount) ||
            (d.amount as number) <= 0 ||
            (d.unit !== 'intent' && d.unit !== 'turn' && d.unit !== 'round')
          ) {
            issues.push({ level: 'error', text: `触发器 ${i + 1}：delay 非法` });
          }
        }
      });
      issues.push({
        level: 'warn',
        text: `该地图包含 ${m.triggers.length} 个触发器；仅战役模式会执行`,
      });
    }
  }

  return issues;
}

/** 合法性以 @dl/shared 的 validateMapData 为准（与后端保存接口一致） */
export function isMapLegal(map: unknown): boolean {
  return validateMapData(map);
}

/**
 * 保存/PVE 前的硬校验：
 * - shared 判定合法 → 一律放行；
 * - shared 判定非法 → 优先返回本地详细中文错误；本地没有覆盖到时给通用错误。
 */
export function blockingIssues(map: unknown): MapIssue[] {
  if (validateMapData(map)) return [];
  const errors = collectMapIssues(map).filter((i) => i.level === 'error');
  if (errors.length) return errors;
  return [{ level: 'error', text: '地图结构校验未通过（shared validateMapData）' }];
}

export function errorCount(map: MapFileData | unknown): number {
  return blockingIssues(map).length;
}
