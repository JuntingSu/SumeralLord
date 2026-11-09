// 战争迷雾三档计算（前端规划 §4.3）：visible / explored / hidden。
// 装饰性定位（WS 明文含全部意图），由房间 fogMode 开关决定是否启用。
// 滚筒地图（cylindrical）：邻居计算需列 wrap——复用 shared neighborsOf。
import type { BoardGeometry, TerrainRuntimeDef } from '@dl/shared';
import { TerrainCatalog, neighborsOf } from '@dl/shared';

export type FogLevel = 'visible' | 'explored' | 'hidden';

/** 计算指定视角（观战/无迷雾时全 visible）下各地块的迷雾档位 */
export interface FogOverrides {
  enabled?: boolean;
  revealed: number[];
  hidden: number[];
  /** 逐地块强制状态：fog=强制设雾，open=强制开雾；缺失=跟随全局 */
  tiles?: Record<number, 'fog' | 'open'>;
}

export function computeFog(
  rows: number,
  columns: number,
  cylindrical: boolean,
  /** 视角所属势力的所有兵所在地块（观战/null → 全 visible） */
  mySoldierTiles: number[],
  fogEnabled: boolean,
  /** 上一回合的 explored 集合（跨回合保留已探索记忆） */
  prevExplored: ReadonlySet<number>,
  /** 战役触发器覆盖：enabled 强制开关；revealed 永久揭示；hidden 强制隐藏；revealed 优先 */
  overrides?: FogOverrides | null,
  /** 自定义地形：地块地形值查询（省略则只按标准六邻） */
  terrainAt?: ((index: number) => number) | null,
  /** 自定义地形运行时定义 */
  terrainDefs?: TerrainRuntimeDef[] | null,
): { levels: FogLevel[]; explored: Set<number> } {
  const total = rows * columns;
  const levels: FogLevel[] = new Array(total).fill('hidden');
  const enabled = overrides?.enabled ?? fogEnabled;
  const explored = new Set<number>();
  if (enabled) {
    const geo: BoardGeometry = { rows, columns, cylindrical };
    const visible = new Set<number>();
    const hasCustom = (terrainDefs?.length ?? 0) > 0 && !!terrainAt;
    const catalog = hasCustom ? new TerrainCatalog(terrainDefs ?? []) : null;
    for (const t of mySoldierTiles) {
      visible.add(t);
      if (catalog && terrainAt) {
        for (const n of catalog.visibleTiles(t, terrainAt, geo)) visible.add(n);
      } else {
        for (const n of neighborsOf(t, geo)) visible.add(n);
      }
    }
    for (const t of visible) explored.add(t);
    for (const t of prevExplored) explored.add(t);
    for (let i = 0; i < total; i++) {
      if (visible.has(i)) levels[i] = 'visible';
      else if (explored.has(i)) levels[i] = 'explored';
    }
  } else {
    levels.fill('visible');
  }
  if (overrides) {
    // 旧「设置迷雾」效果的显式列表只在迷雾开启时生效
    if (enabled) {
      for (const t of overrides.hidden) {
        if (t < 0 || t >= total) continue;
        levels[t] = 'hidden';
        explored.delete(t);
      }
      for (const t of overrides.revealed) {
        if (t < 0 || t >= total) continue;
        levels[t] = 'visible';
        explored.add(t);
      }
    }
    // 新「设置迷雾地块」的逐地块强制状态独立于全局迷雾开关
    for (const [raw, mode] of Object.entries(overrides.tiles ?? {})) {
      const t = Number(raw);
      if (!Number.isInteger(t) || t < 0 || t >= total) continue;
      if (mode === 'fog') {
        levels[t] = 'hidden';
        explored.delete(t);
      } else if (mode === 'open') {
        levels[t] = 'visible';
        explored.add(t);
      }
    }
  }
  return { levels, explored };
}
