// 地图校验：保留旧 validate.js 的逐条错误文案，状态路径/取值校验复用 @dl/shared。
import { validateMapData, validateMapTriggerIssues } from '@dl/shared';
import type { MapFileData } from '@dl/shared';
import { NO_SOLDIER_TERRAIN, TILE_OWNER } from './constants';

export type IssueLevel = 'error' | 'warn';

export interface MapIssue {
  level: IssueLevel;
  text: string;
}

type AnyObj = Record<string, any>;

const TERRAINS = new Set([0, 1, 3, 4, 5]);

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

  const triggerIssues = validateMapTriggerIssues(m);
  for (const issue of triggerIssues) {
    if (issue.severity === 'hint') continue;
    issues.push({
      level: issue.severity === 'error' ? 'error' : 'warn',
      text: `${issue.message}${issue.path ? `（${issue.path}）` : ''}`,
    });
  }
  if (Array.isArray(m.triggers) && m.triggers.length > 0) {
    issues.push({ level: 'warn', text: `该地图包含 ${m.triggers.length} 个触发器；仅战役模式会执行` });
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
