// a-gen.ts — A 的候选回合生成（构造式 + 少量变体）
//
// 目标不是穷尽所有 A 走法，而是优先构造“可能让 D 无法反驳”的回合：
//   1) 本回合从初始相邻格打 D 据点（可选）；
//   2) 覆盖/占领 D 可达的空城（硬约束：否则 D 造点后 A 下回合杀不掉）；
//   3) 把剩余兵贴到 D 据点邻格，建立下回合 W1 火力；
//   4) 加点：先防 D 反杀，再补 W1 缺口。
//
// 每个候选都落到真实 reducer 上，返回 A 回合结束、D 回合开始的状态。
import { linkedCountOf, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import type { ACandidate, PointAlloc } from './types.js';
import { adjacentPowerAt, allocateAPoints } from './points.js';
import { reachableEmptyCities, reachableTiles } from './reach.js';
import { applyAttack, applyPath, ensureAddPoint, applyPoints, finishTurn } from './turn-ops.js';
import {
  attackPowerOfSoldier,
  canActNow,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  w2ProfileKey,
} from './util.js';

export interface AGenOptions {
  maxCandidates: number;
  attackVariants: boolean;
  coverageModes: Array<'occupy' | 'cover'>;
  targetOrders: Array<'strongest' | 'weakest'>;
  pointModes: Array<'defense-first' | 'offense-first'>;
  coverCandidates: number;
  /** 额外生成“不移动、只加点”的候选（保留当前贴脸火力） */
  passVariants: boolean;
}

export const DEFAULT_A_OPTIONS: AGenOptions = {
  maxCandidates: 24,
  attackVariants: true,
  coverageModes: ['occupy', 'cover'],
  targetOrders: ['strongest', 'weakest'],
  pointModes: ['defense-first', 'offense-first'],
  coverCandidates: 6,
  passVariants: true,
};

function pathToIntents(path: number[]): PlayerIntent[] {
  const out: PlayerIntent[] = [];
  for (let i = 1; i < path.length; i++) out.push({ intentType: 'MOVE', from: path[i - 1]!, to: path[i]! });
  return out;
}

/** 尝试从当前状态打掉一个 D 据点；返回新状态与意图 */
function tryKillStronghold(
  state: GameState,
  attackerSeat: number,
  tile: number,
): { state: GameState; intents: PlayerIntent[] } | null {
  const geo = geoOf(state);
  const target = state.tiles[tile].soldier;
  if (!target) return null;
  const strength = target.strength;

  const attackers: Array<{ tile: number; power: number }> = [];
  for (const nb of neighborsOf(tile, geo)) {
    const s = state.tiles[nb].soldier;
    if (!s || s.owner !== attackerSeat || !canActNow(s)) continue;
    const p = attackPowerOfSoldier(s);
    if (p <= 0) continue;
    attackers.push({ tile: nb, power: p });
  }
  attackers.sort((a, b) => b.power - a.power);
  let sum = 0;
  const chosen: typeof attackers = [];
  for (const a of attackers) {
    chosen.push(a);
    sum += a.power;
    if (sum >= strength) break;
  }
  if (sum < strength) return null;

  let cur = state;
  const intents: PlayerIntent[] = [];
  for (const a of chosen) {
    if (cur.phase !== 'ACTION' || cur.currentSeat !== attackerSeat) break;
    const now = cur.tiles[tile].soldier;
    if (!now || now.owner === attackerSeat) break;
    const s = cur.tiles[a.tile].soldier;
    if (!s || s.owner !== attackerSeat || !canActNow(s)) continue;
    const next = applyAttack(cur, attackerSeat, a.tile, tile);
    if (!next) continue;
    intents.push({ intentType: 'ATTACK', from: a.tile, to: tile });
    cur = next;
  }
  return intents.length > 0 ? { state: cur, intents } : null;
}

/** 覆盖/占领一个空城；返回新状态、意图、出发兵 */
function tryCoverCity(
  state: GameState,
  attackerSeat: number,
  city: number,
  mode: 'occupy' | 'cover',
  committed: Set<number>,
  limit: number,
): { state: GameState; intents: PlayerIntent[]; from: number } | null {
  const geo = geoOf(state);
  const candidates: Array<{
    from: number;
    path: number[];
    strength: number;
    power: number;
    isLinked: boolean;
    kind: 'occupy' | 'cover';
  }> = [];

  for (let from = 0; from < state.tiles.length; from++) {
    const s = state.tiles[from].soldier;
    if (!s || s.owner !== attackerSeat || !canActNow(s)) continue;
    if (committed.has(from)) continue;

    // 已经贴在该空城旁：不需要移动，直接作为 cover 候选
    if (neighborsOf(city, geo).includes(from)) {
      candidates.push({
        from,
        path: [from],
        strength: s.strength,
        power: attackPowerOfSoldier(s),
        isLinked: s.isLinked,
        kind: 'cover',
      });
    }

    const reach = reachableTiles(state, from);

    const occ = reach.get(city);
    if (occ && occ.strength > 0) {
      candidates.push({
        from,
        path: occ.path,
        strength: occ.strength,
        power: attackPowerOfSoldier({ strength: occ.strength, isLinked: occ.isLinked }),
        isLinked: occ.isLinked,
        kind: 'occupy',
      });
    }

    for (const [tile, r] of reach) {
      if (tile === from) continue;
      if (!neighborsOf(city, geo).includes(tile)) continue;
      if (r.strength <= 0) continue;
      candidates.push({
        from,
        path: r.path,
        strength: r.strength,
        power: attackPowerOfSoldier({ strength: r.strength, isLinked: r.isLinked }),
        isLinked: r.isLinked,
        kind: 'cover',
      });
    }
  }

  const pointsA = forceOf(state, attackerSeat)?.points ?? 0;
  const score = (c: (typeof candidates)[number]) =>
    (c.kind === mode ? 1_000_000 : 0) +
    (c.power + (c.isLinked ? Math.min(pointsA, 4) : 0)) * 1000 +
    c.strength * 10 -
    c.path.length;
  candidates.sort((a, b) => score(b) - score(a));

  for (const c of candidates.slice(0, limit)) {
    const next = applyPath(state, attackerSeat, c.path);
    if (!next) continue;
    return { state: next, intents: pathToIntents(c.path), from: c.from };
  }
  return null;
}

/** 把剩余兵贴到一个 D 据点邻格，补足下回合火力 */
function tryRepositionToCity(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  tile: number,
  committed: Set<number>,
  limit: number,
  targetOrder: 'strongest' | 'weakest',
): { state: GameState; intents: PlayerIntent[]; from: number; addedPower: number } | null {
  const geo = geoOf(state);
  const current = state.tiles[tile].soldier;
  if (!current) return null;
  // D 下回合会按连兵数拿点并给据点加点；A 的火力必须把“守军 + D 点数”一起超过
  const dPoints = linkedCountOf(state, defenderSeat);
  const need = current.strength + dPoints - adjacentPowerAt(state, tile, attackerSeat);
  if (need <= 0) return null;
  const pointsA = forceOf(state, attackerSeat)?.points ?? 0;

  const options: Array<{ from: number; path: number[]; power: number; strength: number; isLinked: boolean }> = [];
  for (let from = 0; from < state.tiles.length; from++) {
    const s = state.tiles[from].soldier;
    if (!s || s.owner !== attackerSeat || !canActNow(s)) continue;
    if (committed.has(from)) continue;
    const reach = reachableTiles(state, from);
    let best: { path: number[]; power: number; strength: number; isLinked: boolean } | null = null;
    for (const [t, r] of reach) {
      if (t === from) continue;
      if (!neighborsOf(tile, geo).includes(t)) continue;
      if (r.strength <= 0) continue;
      const p = attackPowerOfSoldier({ strength: r.strength, isLinked: r.isLinked });
      if (p <= 0) continue;
      // 连兵可以接收 A 的加点；把“火力 + 可加点提升”作为价值
      const value = p + (r.isLinked ? Math.min(pointsA, Math.max(0, need - p)) : 0);
      const bestValue = best
        ? best.power + (best.isLinked ? Math.min(pointsA, Math.max(0, need - best.power)) : 0)
        : -1;
      if (!best || value > bestValue || (value === bestValue && p > best.power)) {
        best = { path: r.path, power: p, strength: r.strength, isLinked: r.isLinked };
      }
    }
    if (best) options.push({ from, ...best });
  }
  if (options.length === 0) return null;
  const finalValue = (o: (typeof options)[number]) =>
    o.power + (o.isLinked ? Math.min(pointsA, Math.max(0, need - o.power)) : 0);
  options.sort((a, b) =>
    targetOrder === 'strongest'
      ? finalValue(b) - finalValue(a) || b.power - a.power
      : finalValue(a) - finalValue(b) || a.power - b.power,
  );

  for (const opt of options.slice(0, limit)) {
    const next = applyPath(state, attackerSeat, opt.path);
    if (!next) continue;
    return { state: next, intents: pathToIntents(opt.path), from: opt.from, addedPower: opt.power };
  }
  return null;
}

function buildVariant(
  start: GameState,
  attackerSeat: number,
  defenderSeat: number,
  opts: AGenOptions,
  attackMode: boolean,
  coverageMode: 'occupy' | 'cover',
  targetOrder: 'strongest' | 'weakest',
  pointMode: 'defense-first' | 'offense-first',
): ACandidate | null {
  let cur = start;
  const intents: PlayerIntent[] = [];
  const committed = new Set<number>();

  // ---------- 1. 本回合打 D 据点 ----------
  if (attackMode) {
    const targets = enemyStrongholds(start, attackerSeat).slice();
    targets.sort((a, b) => {
      const sa = start.tiles[a].soldier!.strength;
      const sb = start.tiles[b].soldier!.strength;
      return targetOrder === 'strongest' ? sb - sa : sa - sb;
    });
    for (const t of targets) {
      if (cur.phase !== 'ACTION' || cur.currentSeat !== attackerSeat) break;
      const hit = tryKillStronghold(cur, attackerSeat, t);
      if (!hit) continue;
      for (const it of hit.intents) {
        intents.push(it);
        if (it.intentType === 'MOVE' || it.intentType === 'ATTACK') committed.add(it.from);
      }
      cur = hit.state;
    }
  }

  // ---------- 2. 覆盖 D 可达空城 ----------
  // 注意用 cur：A 本回合打掉的据点会变空，D 下一回合可以直接造点，
  // 所以这些“新空城”也必须被占/覆盖。
  const emptySet = new Set(emptyCities(cur));
  const dReach = reachableEmptyCities(cur, defenderSeat, (t) => emptySet.has(t), { ignoreMovement: true });
  const emptyList = [...dReach.values()].sort((a, b) => {
    const ca = adjacentPowerAt(cur, a.tile, attackerSeat);
    const cb = adjacentPowerAt(cur, b.tile, attackerSeat);
    return ca - cb || b.strength - a.strength;
  });

  for (const rc of emptyList) {
    if (cur.phase !== 'ACTION' || cur.currentSeat !== attackerSeat) break;
    if (cur.tiles[rc.tile].soldier) continue; // 已被占
    const covered = tryCoverCity(cur, attackerSeat, rc.tile, coverageMode, committed, opts.coverCandidates);
    if (!covered) continue;
    for (const it of covered.intents) intents.push(it);
    committed.add(covered.from);
    cur = covered.state;
  }

  // ---------- 3. 贴脸补火力 ----------
  const remainingD = enemyStrongholds(cur, attackerSeat);
  remainingD.sort((a, b) => {
    const sa = cur.tiles[a].soldier!.strength;
    const sb = cur.tiles[b].soldier!.strength;
    return targetOrder === 'strongest' ? sb - sa : sa - sb;
  });
  for (const t of remainingD) {
    if (cur.phase !== 'ACTION' || cur.currentSeat !== attackerSeat) break;
    for (let guard = 0; guard < 4; guard++) {
      const target = cur.tiles[t].soldier;
      if (!target) break;
      const need = target.strength - adjacentPowerAt(cur, t, attackerSeat);
      if (need <= 0) break;
      const rep = tryRepositionToCity(cur, attackerSeat, defenderSeat, t, committed, opts.coverCandidates, targetOrder);
      if (!rep) break;
      for (const it of rep.intents) intents.push(it);
      committed.add(rep.from);
      cur = rep.state;
    }
  }

  // ---------- 4. 加点 + 结束回合 ----------
  const addPhase = ensureAddPoint(cur, attackerSeat);
  if (!addPhase) return null;
  cur = addPhase;
  const points: PointAlloc[] = allocateAPoints(cur, attackerSeat, defenderSeat, pointMode);
  const afterPoints = applyPoints(cur, attackerSeat, points);
  if (!afterPoints) return null;
  cur = afterPoints;

  const finished = finishTurn(cur, attackerSeat);
  if (!finished) return null;

  return {
    intents,
    points,
    state: finished,
    label: `attack=${attackMode} cover=${coverageMode} order=${targetOrder} points=${pointMode}`,
  };
}

function buildPassVariant(
  start: GameState,
  attackerSeat: number,
  defenderSeat: number,
  pointMode: 'defense-first' | 'offense-first',
): ACandidate | null {
  const addPhase = ensureAddPoint(start, attackerSeat);
  if (!addPhase) return null;
  const points = allocateAPoints(addPhase, attackerSeat, defenderSeat, pointMode);
  const afterPoints = applyPoints(addPhase, attackerSeat, points);
  if (!afterPoints) return null;
  const finished = finishTurn(afterPoints, attackerSeat);
  if (!finished) return null;
  return {
    intents: [],
    points,
    state: finished,
    label: `pass points=${pointMode}`,
  };
}

export function generateACandidates(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  options: Partial<AGenOptions> = {},
): ACandidate[] {
  const opts: AGenOptions = { ...DEFAULT_A_OPTIONS, ...options };
  const out: ACandidate[] = [];
  const seen = new Set<string>();

  if (opts.passVariants) {
    for (const pointMode of opts.pointModes) {
      const c = buildPassVariant(state, attackerSeat, defenderSeat, pointMode);
      if (!c) continue;
      const key = w2ProfileKey(c.state);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
      if (out.length >= opts.maxCandidates) return out;
    }
  }

  for (const attackMode of opts.attackVariants ? [false, true] : [false]) {
    for (const coverageMode of opts.coverageModes) {
      for (const targetOrder of opts.targetOrders) {
        for (const pointMode of opts.pointModes) {
          const c = buildVariant(state, attackerSeat, defenderSeat, opts, attackMode, coverageMode, targetOrder, pointMode);
          if (!c) continue;
          const key = w2ProfileKey(c.state);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(c);
          if (out.length >= opts.maxCandidates) return out;
        }
      }
    }
  }

  return out;
}
