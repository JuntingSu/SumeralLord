// networks.ts — 连兵网络 BFS + 点割集枚举（il-ppo 输入通道.md §token·连兵网络 token）
//
// 每帧从据点出发 BFS 获取全部连兵网络（成员 = 连兵且同势力，经邻接相连）；
// 点割集 = 删除大小 1~3 的点集后网络分裂且存在无据点部分；残集 = 无据点部分兵数。
// 割集枚举为 O(V³·(V+E))，按网络成员集合缓存重算（网络结构不变直接复用）。
import type { BoardGeometry } from '@dl/shared';
import { neighborsOf, isStrongholdTerrain } from '@dl/shared';
import type { GameState } from '@dl/shared';

export interface Network {
  owner: number;
  /** 成员 tile（含据点），升序 */
  members: number[];
  /** 据点 tile */
  strongholds: number[];
  /** 点割集列表（≤16），按残集兵数量降序；removed = 割集成员 tile */
  cutSets: Array<{ size: number; residual: number; removed: number[] }>;
  /** 每成员到最近据点的 BFS 距离（网络子图内步数，与 members 对齐） */
  strongDist: number[];
}

const MAX_CUTSETS = 16;

// 割集缓存：networkKey(members 有序串) → {cutSets, strongDist}
const cutsetCache = new Map<string, { cutSets: Network['cutSets']; strongDist: number[] }>();
export function clearNetworkCache(): void {
  cutsetCache.clear();
}

function networkKey(members: number[]): string {
  // 成员已升序；编码为定长串（逗号分隔），跨拍缓存命中
  return members.join(',');
}

/** 连通分量（BFS），返回每个分量的成员列表（扩展限定在网络成员内） */
function componentsOf(
  members: number[],
  removed: Set<number>,
  geo: BoardGeometry,
  neighbors?: readonly (readonly number[])[],
): number[][] {
  const memberSet = new Set(members);
  const comps: number[][] = [];
  const visited = new Set<number>();
  for (const start of members) {
    if (removed.has(start) || visited.has(start)) continue;
    const comp: number[] = [];
    const queue = [start];
    visited.add(start);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(cur);
      const nbs = neighbors ? neighbors[cur] : neighborsOf(cur, geo);
      for (const nb of nbs) {
        if (!memberSet.has(nb) || removed.has(nb) || visited.has(nb)) continue;
        visited.add(nb);
        queue.push(nb);
      }
    }
    comps.push(comp);
  }
  return comps;
}

/** 多源 BFS：每个成员到最近据点的步数（网络子图内） */
function strongholdDistances(
  members: number[],
  strongholdSet: Set<number>,
  geo: BoardGeometry,
  neighbors?: readonly (readonly number[])[],
): number[] {
  const idx = new Map<number, number>();
  members.forEach((t, i) => idx.set(t, i));
  const dist = new Array(members.length).fill(-1);
  const queue: number[] = [];
  for (const t of members) {
    if (strongholdSet.has(t)) {
      const i = idx.get(t)!;
      dist[i] = 0;
      queue.push(t);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const di = idx.get(cur)!;
    const nbs = neighbors ? neighbors[cur] : neighborsOf(cur, geo);
    for (const nb of nbs) {
      const ni = idx.get(nb);
      if (ni !== undefined && dist[ni] < 0) {
        dist[ni] = dist[di] + 1;
        queue.push(nb);
      }
    }
  }
  return dist;
}

/** 枚举网络点割集（大小 1~3），返回按残集兵数量降序的前 MAX_CUTSETS 个 */
function enumerateCutSets(
  members: number[],
  strongholdSet: Set<number>,
  geo: BoardGeometry,
  neighbors?: readonly (readonly number[])[],
): Network['cutSets'] {
  const n = members.length;
  const isStrong = (t: number): boolean => strongholdSet.has(t);
  const memberSet = new Set(members);
  const results: Array<{ size: number; residual: number; removed: number[] }> = [];

  const evalRemove = (removed: Set<number>): void => {
    const comps = componentsOf(members, removed, geo, neighbors);
    if (comps.length < 2) return;
    let withStrong = 0;
    let maxWithout = 0;
    for (const c of comps) {
      const hasStrong = c.some(isStrong);
      if (hasStrong) withStrong++;
      else if (c.length > maxWithout) maxWithout = c.length;
    }
    if (withStrong > 0 && maxWithout > 0) {
      results.push({ size: removed.size, residual: maxWithout, removed: [...removed].sort((x, y) => x - y) });
    }
  };

  // 大小 1
  for (let a = 0; a < n; a++) {
    const removed = new Set<number>([members[a]]);
    evalRemove(removed);
  }
  // 大小 2（剪枝：V>40 时仅枚举 1/2 点割集，控制 O(V³) 开销）
  const maxSize = n > 40 ? 2 : 3;
  if (maxSize >= 2) {
    for (let a = 0; a < n - 1; a++) {
      for (let b = a + 1; b < n; b++) {
        const removed = new Set<number>([members[a], members[b]]);
        evalRemove(removed);
      }
    }
  }
  // 大小 3
  if (maxSize >= 3) {
    for (let a = 0; a < n - 2; a++) {
      for (let b = a + 1; b < n - 1; b++) {
        for (let c = b + 1; c < n; c++) {
          const removed = new Set<number>([members[a], members[b], members[c]]);
          evalRemove(removed);
        }
      }
    }
  }

  results.sort((x, y) => y.residual - x.residual);
  return results.slice(0, MAX_CUTSETS);
}

/**
 * 计算全部连兵网络（每帧调用；割集/据点距离按成员集合缓存）。
 * 网络 = 从据点出发、经邻接连兵同势力兵可达的集合。
 */
export function computeNetworks(
  state: GameState,
  geo: BoardGeometry,
  neighbors?: readonly (readonly number[])[],
): Network[] {
  const nTiles = state.tiles.length;
  const assigned = new Uint8Array(nTiles);
  const networks: Network[] = [];

  for (let start = 0; start < nTiles; start++) {
    const s0 = state.tiles[start].soldier;
    if (!s0 || !s0.isLinked || assigned[start]) continue;
    if (!isStrongholdTerrain(state.tiles[start].terrain)) continue; // 网络必从据点出发
    const owner = s0.owner;
    // BFS 收集网络成员（邻接连兵同势力兵）
    const members: number[] = [];
    const queue = [start];
    assigned[start] = 1;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      members.push(cur);
      const nbs = neighbors ? neighbors[cur] : neighborsOf(cur, geo);
      for (const nb of nbs) {
        if (assigned[nb]) continue;
        const s = state.tiles[nb].soldier;
        if (s && s.isLinked && s.owner === owner) {
          assigned[nb] = 1;
          queue.push(nb);
        }
      }
    }
    members.sort((a, b) => a - b);
    const strongholds = members.filter((t) => isStrongholdTerrain(state.tiles[t].terrain));
    const strongholdSet = new Set(strongholds);

    const key = networkKey(members);
    let cached = cutsetCache.get(key);
    if (!cached) {
      cached = {
        cutSets: enumerateCutSets(members, strongholdSet, geo, neighbors),
        strongDist: strongholdDistances(members, strongholdSet, geo, neighbors),
      };
      // 防缓存无界增长（IL 全量提取会积累大量历史网络键）
      if (cutsetCache.size > 200_000) clearNetworkCache();
    }
    networks.push({ owner, members, strongholds, cutSets: cached.cutSets, strongDist: cached.strongDist });
  }
  return networks;
}
