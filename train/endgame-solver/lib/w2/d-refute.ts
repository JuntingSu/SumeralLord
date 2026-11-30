// d-refute.ts — D 的反驳搜索
//
// D 的目标：到达一个 A 下回合 W1 不成立的终局。
// 只枚举对 W1 判定面有影响的 D 操作：
//   - d 反杀：ACTION 开始时已贴 A 据点的兵（静态 W1，直接复用 w1Check）；
//   - b 造点：移动到 D 可达空城并停留；新据点若无 A 覆盖则不可杀；
//   - c 实战削弱：攻击 D 据点旁 / 空城旁的 A 兵；
//   - a 加点：据点兵加点（跨据点小规模枚举）；
//   - b+c：先杀覆盖兵再在空城造点。
//
// 返回 refutation=null 表示“在这个模型内没找到反驳”，不是严格证明；
// budgetExceeded=true 时调用方不能据此返回 true。
import { neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { w1Check } from '../w1.js';
import type { DRefutation, DPlan } from './types.js';
import {
  adjacentPowerAt,
  findDPointRefutation,
} from './points.js';
import { reachableEmptyCities, reachableTiles } from './reach.js';
import { applyAttack, applyIntentOk, applyPath } from './turn-ops.js';
import {
  attackPowerOfSoldier,
  canActNow,
  canAttackNextTurn,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  ownStrongholds,
  w2ProfileKey,
} from './util.js';
import { isStrongholdTerrain } from '@dl/shared';

export interface DRefuteOptions {
  /** 最多尝试多少个空城 plant */
  maxPlants: number;
  /** 最多尝试多少个 A 目标（c） */
  maxKillTargets: number;
  /** 最多尝试多少组 b+c */
  maxPlantAfterKill: number;
  /** 点数枚举 cap */
  pointCap: number;
  /** 多头攻击组合深度；0 = 关闭（诊断用） */
  maxComboDepth: number;
  /** 诊断用：跳过“不可杀空城”硬检查 */
  skipHardB: boolean;
}

export const DEFAULT_D_OPTIONS: DRefuteOptions = {
  maxPlants: 12,
  maxKillTargets: 8,
  maxPlantAfterKill: 4,
  pointCap: 2000,
  maxComboDepth: 2,
  skipHardB: false,
};

export interface DRefuteResult {
  refutation: DRefutation | null;
  budgetExceeded: boolean;
  plans: number;
}

function pathIntents(path: number[]): PlayerIntent[] {
  const out: PlayerIntent[] = [];
  for (let i = 1; i < path.length; i++) out.push({ intentType: 'MOVE', from: path[i - 1]!, to: path[i]! });
  return out;
}

function dWon(state: GameState, defenderSeat: number): boolean {
  const f = forceOf(state, defenderSeat);
  return state.finished && state.winningTeam === (f?.team ?? -999);
}

function aLost(state: GameState, attackerSeat: number): boolean {
  const f = forceOf(state, attackerSeat);
  return state.finished && state.winningTeam !== (f?.team ?? -999);
}

/** D 贴脸 A 兵的可攻击方式（含先移动） */
interface DAttackOption {
  from: number;
  path: number[];
  power: number;
  strength: number;
  isLinked: boolean;
}

function findDAttacksOn(state: GameState, defenderSeat: number, target: number): DAttackOption[] {
  const geo = geoOf(state);
  const options: DAttackOption[] = [];

  for (let from = 0; from < state.tiles.length; from++) {
    const s = state.tiles[from].soldier;
    if (!s || s.owner !== defenderSeat || !canActNow(s)) continue;

    // 原地攻击
    if (neighborsOf(from, geo).includes(target)) {
      options.push({
        from,
        path: [from],
        power: attackPowerOfSoldier(s),
        strength: s.strength,
        isLinked: s.isLinked,
      });
    }

    // 移动后攻击：落点邻接 target，且落点仍有移动力
    const reach = reachableTiles(state, from);
    for (const [tile, r] of reach) {
      if (tile === from) continue;
      if (!r.canContinue) continue;
      if (!neighborsOf(tile, geo).includes(target)) continue;
      options.push({
        from: tile,
        path: r.path,
        power: attackPowerOfSoldier({ strength: r.strength, isLinked: r.isLinked }),
        strength: r.strength,
        isLinked: r.isLinked,
      });
    }
  }

  options.sort((a, b) => b.power - a.power || a.path.length - b.path.length);
  return options;
}

function applyDAttackOption(state: GameState, defenderSeat: number, target: number, opt: DAttackOption): GameState | null {
  let cur: GameState = state;
  if (opt.path.length > 1) {
    const moved = applyPath(cur, defenderSeat, opt.path);
    if (!moved) return null;
    cur = moved;
  }
  if (cur.currentSeat !== defenderSeat || cur.phase !== 'ACTION') return null;
  return applyAttack(cur, defenderSeat, opt.from, target);
}

/** 带点数的终局判定：如果 D 能加点使 A 的 W1 失败，返回反驳 */
function tryPointRefutation(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  opts: DRefuteOptions,
  label: string,
  intents: PlayerIntent[],
  ctx: { budgetExceeded: boolean },
): DRefutation | null {
  const pr = findDPointRefutation(state, attackerSeat, defenderSeat, opts.pointCap);
  if (!pr.complete) ctx.budgetExceeded = true;
  if (pr.alloc === null) return null;
  return {
    kind: 'point-allocate',
    detail: `${label}；D 加点 ${JSON.stringify(pr.alloc)} 后 A 无 W1`,
    intents: [...intents, ...pr.alloc.map((a) => ({ intentType: 'ADD_POINT' as const, coordinate: a.tile, amount: a.amount }))],
  };
}

/** 是否已经能直接判定 D 赢 / A 赢 */
function terminalVerdict(state: GameState, attackerSeat: number, defenderSeat: number): DRefutation | 'aLost' | null {
  if (!state.finished) return null;
  if (dWon(state, defenderSeat)) return { kind: 'counter-kill', detail: '终局：D 已获胜' };
  if (aLost(state, attackerSeat)) return { kind: 'counter-kill', detail: '终局：A 已被清除' };
  return null;
}

export function dRefute(
  postA: GameState,
  attackerSeat: number,
  defenderSeat: number,
  options: Partial<DRefuteOptions> = {},
): DRefuteResult {
  const opts: DRefuteOptions = { ...DEFAULT_D_OPTIONS, ...options };
  let plans = 0;
  const ctx = { budgetExceeded: false };

  if (postA.finished) {
    const t = terminalVerdict(postA, attackerSeat, defenderSeat);
    return { refutation: t === 'aLost' ? null : t, budgetExceeded: ctx.budgetExceeded, plans: 0 };
  }

  const dForce = forceOf(postA, defenderSeat);
  const aForce = forceOf(postA, attackerSeat);
  if (!dForce || !dForce.alive || !aForce) return { refutation: null, budgetExceeded: ctx.budgetExceeded, plans: 0 };

  // ---------- hard 1：D 反杀（静态 W1） ----------
  const ck = w1Check(postA, defenderSeat, { turnStart: true });
  if (ck.w1) {
    return {
      refutation: { kind: 'counter-kill', detail: `D 在回合开始即有 W1（${ck.plans.length} 个据点可清）` },
      budgetExceeded: ctx.budgetExceeded,
      plans: 1,
    };
  }

  // ---------- hard 2：不可杀空城 ----------
  const emptySet = new Set(emptyCities(postA));
  const reachEmpty = reachableEmptyCities(postA, defenderSeat, (t) => emptySet.has(t));
  const pointsD = dForce.points ?? 0;

  let unkillable: DRefutation | null = null;
  for (const [tile, rc] of reachEmpty) {
    if (opts.skipHardB) break;
    plans++;
    const coverage = adjacentPowerAt(postA, tile, attackerSeat);
    const need = Math.max(0, coverage - rc.strength + 1);
    if (need <= pointsD) {
      unkillable = {
        kind: 'unkillable-empty-city',
        detail:
          `D 可从 ${rc.from} 走到空城 ${tile}（剩 ${rc.strength}），` +
          `A 覆盖火力 ${coverage}，D 再加 ${need} 点后不可杀`,
        intents: pathIntents(rc.path),
      };
      break;
    }
  }
  if (unkillable) return { refutation: unkillable, budgetExceeded: ctx.budgetExceeded, plans };

  // ---------- D 纯加点：让当前据点不可杀 ----------
  {
    const r = tryPointRefutation(postA, attackerSeat, defenderSeat, opts, '当前据点加点', [], ctx);
    plans++;
    if (r) return { refutation: { ...r, kind: 'point-allocate' }, budgetExceeded: ctx.budgetExceeded, plans };
  }

  // ---------- b：对每个可达空城造点 ----------
  const emptyCitiesByCoverage = [...reachEmpty.values()]
    .map((rc) => ({ rc, coverage: adjacentPowerAt(postA, rc.tile, attackerSeat) }))
    .sort((a, b) => a.coverage - b.coverage || b.rc.strength - a.rc.strength)
    .slice(0, opts.maxPlants);

  for (const { rc } of emptyCitiesByCoverage) {
    plans++;
    const moved = applyPath(postA, defenderSeat, rc.path);
    if (!moved) continue;
    const term = terminalVerdict(moved, attackerSeat, defenderSeat);
    if (term && term !== 'aLost') return { refutation: term, budgetExceeded: ctx.budgetExceeded, plans };
    if (term === 'aLost') continue;
    const r = tryPointRefutation(
      moved,
      attackerSeat,
      defenderSeat,
      opts,
      `D 在空城 ${rc.tile} 造点`,
      pathIntents(rc.path),
      ctx,
    );
    if (r) return { refutation: { ...r, kind: 'plant' }, budgetExceeded: ctx.budgetExceeded, plans };
  }

  const geo = geoOf(postA);
  const initialEmptyTiles = [...reachEmpty.values()].map((r) => r.tile);

  interface AttackCandidate {
    kind: 'field' | 'city';
    target: number;
    intents: PlayerIntent[];
    score: number;
    label: string;
    apply: (s: GameState) => GameState | null;
  }

  const buildAttackCandidates = (state: GameState): AttackCandidate[] => {
    const out: AttackCandidate[] = [];
    const fieldTargets = new Map<number, { power: number; reasons: string[] }>();
    const mark = (tile: number, reason: string) => {
      const s = state.tiles[tile].soldier;
      if (!s || s.owner !== attackerSeat) return;
      if (!canAttackNextTurn(s)) return;
      // A 据点上的兵属于 d/夺回，不在 c 的 field 目标里
      if (isStrongholdTerrain(state.tiles[tile].terrain)) return;
      const cur = fieldTargets.get(tile) ?? { power: attackPowerOfSoldier(s), reasons: [] };
      cur.reasons.push(reason);
      fieldTargets.set(tile, cur);
    };

    for (const c of enemyStrongholds(state, attackerSeat)) {
      for (const nb of neighborsOf(c, geo)) mark(nb, `贴 D 据点 ${c}`);
    }
    for (const e of initialEmptyTiles) {
      for (const nb of neighborsOf(e, geo)) mark(nb, `覆盖空城 ${e}`);
    }

    const fieldList = [...fieldTargets.entries()]
      .sort((a, b) => b[1].power - a[1].power || a[0] - b[0])
      .slice(0, 5);
    for (const [target, info] of fieldList) {
      for (const opt of findDAttacksOn(state, defenderSeat, target).slice(0, 2)) {
        const pathMoves = pathIntents(opt.path);
        out.push({
          kind: 'field',
          target,
          intents: [...pathMoves, { intentType: 'ATTACK', from: opt.from, to: target }],
          score: (opt.power >= info.power ? 2000 : 0) + opt.power * 10 - info.power,
          label: `D 攻击 A 兵 ${target}（${info.reasons.join('、')}，火力 ${opt.power}）`,
          apply: (s) => {
            let cur = s;
            for (const it of pathMoves) {
              const n = applyIntentOk(cur, defenderSeat, it);
              if (!n) return null;
              cur = n;
            }
            return applyAttack(cur, defenderSeat, opt.from, target);
          },
        });
      }
    }

    // 夺回/攻击 A 据点：必须从当前相邻格起手；只取能成功的（失败不会新增 D 据点）
    for (const ac of ownStrongholds(state, attackerSeat)) {
      const aSoldier = state.tiles[ac].soldier;
      if (!aSoldier) continue;
      for (const nb of neighborsOf(ac, geo)) {
        const ds = state.tiles[nb].soldier;
        if (!ds || ds.owner !== defenderSeat || !canActNow(ds)) continue;
        const power = attackPowerOfSoldier(ds);
        if (power < aSoldier.strength) continue;
        out.push({
          kind: 'city',
          target: ac,
          intents: [{ intentType: 'ATTACK', from: nb, to: ac }],
          score: 3000 + power - aSoldier.strength,
          label: `D 从 ${nb} 攻击/夺回 A 据点 ${ac}（火力 ${power}）`,
          apply: (s) => applyAttack(s, defenderSeat, nb, ac),
        });
      }
    }

    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 8);
  };

  const comboBudget = { nodes: 0, max: 120, exceeded: false };
  const comboVisited = new Set<string>();
  const searchCombos = (state: GameState, depth: number, intents: PlayerIntent[]): DRefutation | null => {
    if (comboBudget.exceeded) return null;
    const key = `${depth}|${w2ProfileKey(state)}`;
    if (comboVisited.has(key)) return null;
    comboVisited.add(key);

    for (const cand of buildAttackCandidates(state)) {
      if (++comboBudget.nodes > comboBudget.max) {
        comboBudget.exceeded = true;
        return null;
      }
      const after = cand.apply(state);
      if (!after) continue;
      const term = terminalVerdict(after, attackerSeat, defenderSeat);
      if (term && term !== 'aLost') return term;
      if (term === 'aLost') continue;

      const line = [...intents, ...cand.intents];
      const r = tryPointRefutation(after, attackerSeat, defenderSeat, opts, cand.label, line, ctx);
      if (r) {
        return { ...r, kind: cand.kind === 'city' ? 'recapture' : 'kill-coverage' };
      }
      if (depth > 1) {
        const sub = searchCombos(after, depth - 1, line);
        if (sub) return sub;
      }
    }
    return null;
  };

  if (opts.maxComboDepth > 0) {
    plans += comboBudget.nodes;
    const comboRef = searchCombos(postA, opts.maxComboDepth, []);
    if (comboBudget.exceeded) ctx.budgetExceeded = true;
    if (comboRef) return { refutation: comboRef, budgetExceeded: ctx.budgetExceeded, plans };
  }

  // ---------- b+c：先杀空城覆盖兵，再在该空城造点 ----------
  let combos = 0;
  for (const { rc } of emptyCitiesByCoverage) {
    if (combos >= opts.maxPlantAfterKill) break;
    const coverTiles = neighborsOf(rc.tile, geo)
      .map((nb) => ({ tile: nb, s: postA.tiles[nb].soldier }))
      .filter((x): x is { tile: number; s: NonNullable<typeof x.s> } => !!x.s && x.s.owner === attackerSeat && canAttackNextTurn(x.s))
      .sort((a, b) => attackPowerOfSoldier(b.s) - attackPowerOfSoldier(a.s));
    if (coverTiles.length === 0) continue;
    const cover = coverTiles[0]!;

    for (const opt of findDAttacksOn(postA, defenderSeat, cover.tile).slice(0, 2)) {
      combos++;
      plans++;
      const afterKill = applyDAttackOption(postA, defenderSeat, cover.tile, opt);
      if (!afterKill) continue;
      if (afterKill.finished) {
        const term = terminalVerdict(afterKill, attackerSeat, defenderSeat);
        if (term && term !== 'aLost') return { refutation: term, budgetExceeded: ctx.budgetExceeded, plans };
        if (term === 'aLost') continue;
      }
      // 杀完后重新计算到该空城的 plant
      const stillEmpty = !afterKill.tiles[rc.tile].soldier;
      if (!stillEmpty) continue;
      const re = reachableEmptyCities(afterKill, defenderSeat, (t) => t === rc.tile).get(rc.tile);
      if (!re) continue;
      const moved = applyPath(afterKill, defenderSeat, re.path);
      if (!moved) continue;
      const r = tryPointRefutation(
        moved,
        attackerSeat,
        defenderSeat,
        opts,
        `D 先杀覆盖兵 ${cover.tile}，再在空城 ${rc.tile} 造点`,
        [
          ...pathIntents(opt.path),
          { intentType: 'ATTACK', from: opt.from, to: cover.tile },
          ...pathIntents(re.path),
        ],
        ctx,
      );
      if (r) return { refutation: { ...r, kind: 'plant-after-kill' }, budgetExceeded: ctx.budgetExceeded, plans };
    }
  }

  return { refutation: null, budgetExceeded: ctx.budgetExceeded, plans };
}
