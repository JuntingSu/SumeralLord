// w1.ts — W1（当前回合直接终结）判定器
//
// 口径（doc/路线与术语.md §4.1）：
//   攻方在 ACTION 阶段，仅靠本回合的进攻，清掉所有敌方势力的全部据点兵。
//   - 进攻力：连兵 strength-1，断兵 strength。
//   - 贴脸：只有与据点在六边形邻接的兵能当回合进攻。
//   - 失败进攻按进攻力削减守军后死亡；因此同一据点的火力之和 >= 守军即可接力拆掉。
//   - 一个兵当回合最多参与一次进攻：进攻成功后要么占城、要么（连兵恰好打平）原地剩 1；
//     占城兵若与另一敌据点相邻会因接触失活失去移动力，否则也够不到更远的据点。
//   - 多个据点之间需要互不相交的兵分配。
//
// 静态判定（w1Check）是 O(据点邻居数) 的精确判定；w1Exact 用真实 reducer 搜索做交叉校验。
import { applyIntent, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent, SoldierState } from '@dl/shared';

export type W1Reason =
  | 'ok'
  | 'finished'
  | 'not-attacker-turn'
  | 'not-action-phase'
  | 'attacker-not-alive'
  | 'no-enemy'
  | 'no-enemy-stronghold'
  | 'enemy-without-stronghold';

export interface W1Options {
  /**
   * 把输入局面当作「攻方回合开始」：忽略 hasMovement，按准备阶段规则重新发放移动力
   * （兵力 1 连兵仍然不可行动）。默认 false，尊重局面里已有的移动力标记。
   */
  turnStart?: boolean;
}

export interface W1Attack {
  tile: number;
  strength: number;
  isLinked: boolean;
  /** 进攻力：连兵 strength-1，断兵 strength */
  power: number;
}

export interface W1TargetInfo {
  /** 守方据点格 */
  tile: number;
  seat: number;
  /** 据点兵当前兵力 */
  strength: number;
  /** 贴脸候选攻方兵（按进攻力降序） */
  candidates: W1Attack[];
  /** 候选火力之和（忽略跨据点共享），用于快速解释 false */
  adjacentPower: number;
}

export interface W1Plan {
  tile: number;
  seat: number;
  strength: number;
  attacks: W1Attack[];
  totalPower: number;
}

export interface W1Result {
  w1: boolean;
  /** 前置条件失败时为具体原因；'ok' 表示判定正常完成 */
  reason: W1Reason;
  attackerSeat: number;
  attackerTeam: number;
  enemySeats: number[];
  /** 每个守方据点的贴脸信息（w1=false 时也给出，便于诊断） */
  targets: W1TargetInfo[];
  /** w1=true 时的每个据点的进攻分配（互不相交） */
  plans: W1Plan[];
}

export interface W1ExactResult {
  w1: boolean;
  reason: W1Reason;
  attackerSeat: number;
  /** w1=true 时找到的一条真实 ATTACK 序列（直接喂给 applyIntent 即可复现） */
  line: PlayerIntent[];
  /** 搜索过的局面数 */
  nodes: number;
  /** 超过 maxNodes 预算：false 只表示「预算内没找到」，不是证明 */
  budgetExceeded: boolean;
}

export function attackPowerOf(s: SoldierState): number {
  return s.isLinked ? s.strength - 1 : s.strength;
}

/** 该兵当回合是否有资格发起进攻（不看目标） */
export function canAttackNow(s: SoldierState, opts?: W1Options): boolean {
  // 规则 §4.3：兵力 1 连兵始终不具有移动力
  if (s.isLinked && s.strength <= 1) return false;
  if (!opts?.turnStart && !s.hasMovement) return false;
  return attackPowerOf(s) > 0;
}

function geoOf(state: GameState): BoardGeometry {
  return { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
}

function forceOf(state: GameState, seat: number) {
  return state.forces.find((f) => f.seat === seat);
}

interface Prepared {
  reason: W1Reason;
  attackerSeat: number;
  attackerTeam: number;
  enemySeats: number[];
  targets: W1TargetInfo[];
  /** 候选兵 → 全局下标（同一格在多个据点共享） */
  candidateIndex: Map<number, number>;
  candidates: W1Attack[];
}

function prepare(state: GameState, attackerSeat: number, opts?: W1Options): Prepared {
  const attacker = forceOf(state, attackerSeat);
  const empty = (reason: W1Reason): Prepared => ({
    reason,
    attackerSeat,
    attackerTeam: attacker?.team ?? -1,
    enemySeats: [],
    targets: [],
    candidateIndex: new Map(),
    candidates: [],
  });

  if (state.finished) return empty('finished');
  if (!attacker || !attacker.exists || !attacker.alive) return empty('attacker-not-alive');
  if (state.currentSeat !== attackerSeat) return empty('not-attacker-turn');
  if (state.phase !== 'ACTION') return empty('not-action-phase');

  const enemies = state.forces.filter((f) => f.exists && f.alive && f.team !== attacker.team);
  if (enemies.length === 0) return empty('no-enemy');
  for (const e of enemies) {
    const hasStronghold = state.tiles.some(
      (t) => t.soldier !== null && t.soldier.owner === e.seat && isStrongholdTerrain(t.terrain),
    );
    // 没有据点兵的敌方势力无法在本回合被清除（正常对局不会出现，属防御性判断）
    if (!hasStronghold) return empty('enemy-without-stronghold');
  }

  const geo = geoOf(state);
  const candidateIndex = new Map<number, number>();
  const candidates: W1Attack[] = [];
  const targets: W1TargetInfo[] = [];

  for (let tile = 0; tile < state.tiles.length; tile++) {
    const t = state.tiles[tile];
    const d = t.soldier;
    if (!d || !isStrongholdTerrain(t.terrain)) continue;
    const ef = forceOf(state, d.owner);
    if (!ef || !ef.exists || !ef.alive || ef.team === attacker.team) continue;

    const list: W1Attack[] = [];
    for (const nb of neighborsOf(tile, geo)) {
      const s = state.tiles[nb].soldier;
      if (!s || s.owner !== attackerSeat || !canAttackNow(s, opts)) continue;
      const atk: W1Attack = {
        tile: nb,
        strength: s.strength,
        isLinked: s.isLinked,
        power: attackPowerOf(s),
      };
      list.push(atk);
      if (!candidateIndex.has(nb)) {
        candidateIndex.set(nb, candidates.length);
        candidates.push(atk);
      }
    }
    list.sort((a, b) => b.power - a.power);
    targets.push({
      tile,
      seat: d.owner,
      strength: d.strength,
      candidates: list,
      adjacentPower: list.reduce((n, a) => n + a.power, 0),
    });
  }

  if (targets.length === 0) return empty('no-enemy-stronghold');

  return {
    reason: 'ok',
    attackerSeat,
    attackerTeam: attacker.team,
    enemySeats: enemies.map((f) => f.seat).sort((a, b) => a - b),
    targets,
    candidateIndex,
    candidates,
  };
}

/**
 * 静态 W1 判定。
 *
 * 对每个守方据点，选择一组互不相交的贴脸攻方兵，使进攻力之和 >= 据点兵兵力。
 * 候选搜索按「最受限据点优先」做 DFS，并在单个据点内枚举恰好越过需求的子集；
 * 因为超出需求的兵不可能帮助其它据点（只会减少可用资源），越过需求即停止继续选兵。
 */
export function w1Check(state: GameState, attackerSeat?: number, opts?: W1Options): W1Result {
  const seat = attackerSeat ?? state.currentSeat;
  const p = prepare(state, seat, opts);
  if (p.reason !== 'ok') {
    return {
      w1: false,
      reason: p.reason,
      attackerSeat: seat,
      attackerTeam: p.attackerTeam,
      enemySeats: p.enemySeats,
      targets: p.targets,
      plans: [],
    };
  }

  const used = new Array<boolean>(p.candidates.length).fill(false);
  const plans: W1Plan[] = [];
  const order = [...p.targets].sort((a, b) => {
    if (a.candidates.length !== b.candidates.length) return a.candidates.length - b.candidates.length;
    return b.strength - a.strength;
  });
  const failed = new Set<string>();

  const dfs = (k: number): boolean => {
    if (k === order.length) return true;
    const t = order[k]!;

    const avail: W1Attack[] = [];
    for (const a of t.candidates) {
      const idx = p.candidateIndex.get(a.tile);
      if (idx === undefined || used[idx]) continue;
      avail.push(a);
    }
    // 已按进攻力降序（来自构造），这里保持顺序
    let total = 0;
    for (const a of avail) total += a.power;
    if (total < t.strength) return false;

    // 失败状态去重：k + 已用候选集
    const key = `${k}|${p.candidates.map((_, i) => (used[i] ? '1' : '0')).join('')}`;
    if (failed.has(key)) return false;

    const suffix = new Array<number>(avail.length + 1).fill(0);
    for (let i = avail.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1]! + avail[i]!.power;

    const chosen: W1Attack[] = [];
    const pick = (i: number, sum: number): boolean => {
      if (sum >= t.strength) {
        for (const a of chosen) used[p.candidateIndex.get(a.tile)!] = true;
        plans.push({
          tile: t.tile,
          seat: t.seat,
          strength: t.strength,
          attacks: [...chosen],
          totalPower: sum,
        });
        if (dfs(k + 1)) return true;
        plans.pop();
        for (const a of chosen) used[p.candidateIndex.get(a.tile)!] = false;
        return false;
      }
      if (i >= avail.length) return false;
      if (sum + suffix[i]! < t.strength) return false;

      chosen.push(avail[i]!);
      if (pick(i + 1, sum + avail[i]!.power)) return true;
      chosen.pop();

      if (pick(i + 1, sum)) return true;
      return false;
    };

    if (pick(0, 0)) return true;
    failed.add(key);
    return false;
  };

  const ok = dfs(0);
  return {
    w1: ok,
    reason: 'ok',
    attackerSeat: seat,
    attackerTeam: p.attackerTeam,
    enemySeats: p.enemySeats,
    targets: p.targets,
    plans: ok ? plans : [],
  };
}

// ---------- 精确校验：直接用 reducer 搜索真实进攻序列 ----------

export interface W1ExactOptions extends W1Options {
  /** 搜索局面上限（默认 20 万）；超过后返回 false + budgetExceeded */
  maxNodes?: number;
}

function movableForAttack(s: SoldierState): boolean {
  if (s.isLinked && s.strength <= 1) return false;
  if (!s.hasMovement) return false;
  return attackPowerOf(s) > 0;
}

/** 按准备阶段规则为攻方重新发放移动力（兵力 1 连兵除外），返回深拷贝 */
function grantMovement(state: GameState, seat: number): GameState {
  return {
    ...state,
    forces: state.forces.map((f) => ({ ...f })),
    tiles: state.tiles.map((t) => ({
      terrain: t.terrain,
      soldier: t.soldier
        ? {
            ...t.soldier,
            hasMovement:
              t.soldier.owner === seat
                ? !(t.soldier.isLinked && t.soldier.strength <= 1)
                : t.soldier.hasMovement,
          }
        : null,
    })),
    timeSettings: { ...state.timeSettings },
  };
}

/**
 * 用真实 reducer 搜索本回合内能终结对局的进攻序列。
 *
 * 只枚举「对敌方据点」的 ATTACK：击杀据点外的敌兵不会减少据点兵、也不会解除阻挡，
 * 对 W1 没有贡献；MOVE 后若贴到敌据点会因接触失活失去移动力，同样无法再进攻。
 * 因此该搜索在忽略无贡献动作的意义上是完备的；与 w1Check 的结果应一致。
 */
export function w1Exact(
  state: GameState,
  attackerSeat?: number,
  opts?: W1ExactOptions,
): W1ExactResult {
  const seat = attackerSeat ?? state.currentSeat;
  const p = prepare(state, seat, opts);
  if (p.reason !== 'ok') {
    return {
      w1: false,
      reason: p.reason,
      attackerSeat: seat,
      line: [],
      nodes: 0,
      budgetExceeded: false,
    };
  }

  const maxNodes = opts?.maxNodes ?? 200_000;
  const attackerTeam = p.attackerTeam;
  const root = opts?.turnStart ? grantMovement(state, seat) : state;
  const geo = geoOf(root);
  const line: PlayerIntent[] = [];
  const failed = new Set<string>();
  let nodes = 0;
  let budgetExceeded = false;

  const stateKey = (s: GameState): string => {
    const parts: string[] = [`${s.currentSeat}|${s.phase}`];
    for (let i = 0; i < s.tiles.length; i++) {
      const so = s.tiles[i].soldier;
      if (!so) continue;
      parts.push(`${i}:${so.owner},${so.strength},${so.isLinked ? 1 : 0},${so.hasMovement ? 1 : 0}`);
    }
    return parts.join(';');
  };

  const legalAttacks = (s: GameState): PlayerIntent[] => {
    const out: Array<{ intent: PlayerIntent; score: number }> = [];
    for (let tile = 0; tile < s.tiles.length; tile++) {
      const a = s.tiles[tile].soldier;
      if (!a || a.owner !== seat || !movableForAttack(a)) continue;
      const power = attackPowerOf(a);
      for (const nb of neighborsOf(tile, geo)) {
        const tt = s.tiles[nb];
        if (!isStrongholdTerrain(tt.terrain)) continue;
        const d = tt.soldier;
        if (!d || d.owner === seat) continue;
        const df = forceOf(s, d.owner);
        if (!df || !df.exists || !df.alive || df.team === attackerTeam) continue;
        // 能直接打掉的高优先，其次按溢出火力排序，只为更快找到 witness
        const score = power >= d.strength ? 1000 + power : power - d.strength;
        out.push({ intent: { intentType: 'ATTACK', from: tile, to: nb }, score });
      }
    }
    out.sort((x, y) => y.score - x.score);
    return out.map((x) => x.intent);
  };

  const dfs = (s: GameState): boolean => {
    if (s.finished) return s.winningTeam === attackerTeam;
    if (s.phase !== 'ACTION' || s.currentSeat !== seat) return false;

    const key = stateKey(s);
    if (failed.has(key)) return false;
    if (++nodes > maxNodes) {
      budgetExceeded = true;
      return false;
    }

    for (const intent of legalAttacks(s)) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent });
      if (!r.ok) continue;
      line.push(intent);
      if (dfs(r.state)) return true;
      line.pop();
    }

    failed.add(key);
    return false;
  };

  const w1 = dfs(root);
  return {
    w1,
    reason: 'ok',
    attackerSeat: seat,
    line: w1 ? [...line] : [],
    nodes,
    budgetExceeded,
  };
}
