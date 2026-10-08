// structure.ts — 结构距离预计算（il-ppo 技术文档 §2）
//
// 结构边 = 全图最短距离矩阵：地形静态，开局预计算一次。
// 可达判据 = 结构距离 ≤ 兵力 − 1（连/断兵一致，理想路径无兵阻挡，属"潜在联系"近似，
// 精确性由候选集兜底）。任意两地块间 BFS 最短步数（仅经非全断地块）。
import type { BoardGeometry } from '@dl/shared';
import { neighborsOf, isFullBreak } from '@dl/shared';

export interface StructureInfo {
  rows: number;
  columns: number;
  geometry: BoardGeometry;
  /** dist[i] = Int16Array，从 i 到各点结构距离；不可达 = -1 */
  dist: Int16Array[];
  /** 地块是否可通行（非全断） */
  passable: Uint8Array;
}

/** 全源 BFS：对每个可通行起点做一次 BFS（255 点 × O(V+E)，一次性开销） */
export function buildStructure(
  rows: number,
  columns: number,
  geometry: BoardGeometry,
  terrain: readonly number[],
): StructureInfo {
  const n = rows * columns;
  const passable = new Uint8Array(n);
  for (let i = 0; i < n; i++) passable[i] = isFullBreak(terrain[i]) ? 0 : 1;

  const dist: Int16Array[] = new Array(n);
  for (let s = 0; s < n; s++) {
    const d = new Int16Array(n);
    d.fill(-1);
    if (!passable[s]) {
      d[s] = 0;
      dist[s] = d;
      continue;
    }
    d[s] = 0;
    const queue: number[] = [s];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      for (const nb of neighborsOf(cur, geometry)) {
        if (passable[nb] && d[nb] < 0) {
          d[nb] = d[cur] + 1;
          queue.push(nb);
        }
      }
    }
    dist[s] = d;
  }
  return { rows, columns, geometry, dist, passable };
}
