// actionMcts.ts — 行动相位 UCT（把固定 beam 换成按预算分配的树搜索）
//
// 两种动作粒度：
// - `granularity:'chain'`（默认）：动作 = **链**（`expandChains` 的多段意图序列），
//   每原点保留前 `topChainsPerOrigin` 条（默认 10，可放宽到 30）——与 beam 的语义一致，
//   只是把"固定 top-K 全展开一次"换成"UCB 分配预算"。
// - `granularity:'behavior'`：动作 = 单个行为（旧实验路径）。
//
// 设计（已确认）：
// 1. 动作集按原语义：5 类行为及其链 + 「结束回合」宏（默认禁止不做动作就结束）。
// 2. 值 = K·(Φ(s, root) − Φ(root, root))，默认 K = 0.2（v2 `reward_scale`，与终局 ±1 同单位）。
// 3. 树跨「我方 → 对手」一回合，叶在我方下一个 ACTION 起点。
// 4. PUCT 先验：`prior:'phi'` 用链的 ΔΦ 排序、`prior:'ape'` 用 E_ape 排序（`legacyApe.ts`）。
import { applyIntent, neighborsOf, TERRAIN } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { enumerateBehaviors, expandChains } from './action.js';
import type { Ctx } from './action.js';
import { planAddPoints } from './addpoint.js';
import { deltaPhi, phiValue } from './phi.js';
import { evalApe } from './legacyApe.js';
import { evalTe } from './eval.js';
import type { TeWeights } from './eval.js';
import type { TurnPlan } from './turnplan.js';
import { tStart, tEnd } from './perf.js';

export interface ActionUctOptions {
  /** 每次决策的模拟数（默认 120） */
  simulations?: number;
  /** 单决策时间预算（毫秒）；到点即用已建树返回。缺省 = 不限制 */
  timeBudgetMs?: number;
  /** UCB1 探索常数（uniform 先验时使用；默认 0.05——与候选差 σ 同量级） */
  explorationC?: number;
  /** ΔΦ → 价值单位的换算（默认 0.2 = v2 reward_scale） */
  kDelta?: number;
  /** 终局值幅度（与 kDelta 同一套单位；默认 1.0 = 一个胜场） */
  terminalScale?: number;
  /** 单侧回合内动作层数上限（默认 24） */
  maxPlyPerTurn?: number;
  /** 是否允许"本回合不做动作就结束"（默认 false） */
  allowIdleEndTurn?: boolean;
  /** 先验：uniform / phi（链的 ΔΦ 排序）/ ape（E_ape 排序） */
  prior?: 'uniform' | 'phi' | 'ape';
  /** PUCT 探索系数（win 单位；默认 0.06 ≈ σ） */
  cPuct?: number;
  /** 先验 softmax 温度（Φ 默认 0.1；E_ape 默认 100） */
  priorTau?: number;
  /** 动作粒度：`chain`（默认，链级）/ `behavior`（单行为） */
  granularity?: 'chain' | 'behavior';
  /** 每原点保留的链数（链级粒度；默认 10） */
  topChainsPerOrigin?: number;
  /** 单行为的链枚举上限（默认 4） */
  maxChainsPerBehavior?: number;
  /** 诊断：返回根动作数 */
  topK?: number;
  /** 是否生成新增的两种一步行为（`ocean_spread` / `toward_hold`）；默认 false（与 beam 默认一致） */
  extraKinds?: boolean;
  /** 叶评估器（诊断用）：`phi`（默认，0.2·ΔΦ）/ `te`（E_te 折算，仅用于与 beam 公平对照） */
  leafEval?: 'phi' | 'te';
  /** `leafEval='te'` 时的归一化分母（E_te 原始值除以它；默认 1e5，即叫杀门控量级） */
  teLeafScale?: number;
  /** 叶的深度：交还几次手后取叶（2 = 我方→对手→我方；4 = 两轮对手，默认 2） */
  leafHandovers?: number;
  /**
   * 加点进树（默认 false）：ACTION 节点只生成 SWITCH_PHASE，转入 ADD_POINT 节点；
   * ADD_POINT 节点生成 (位置, x∈{1,2,3,全部}) + SWITCH_PHASE，由搜索决定分配。
   */
  addpointInTree?: boolean;
  /**
   * 加点候选位置来源（`addpointInTree` 时生效）：
   * `heuristic`（默认）= 最强/贴身/发育三个位置；`rule` = 现行规则 `planAddPoints` 给出的位置。
   * 用来隔离“位置选得不好”与“搜索估不准”这两个原因。
   */
  addpointPosMode?: 'heuristic' | 'rule';
}

export interface ActionUctResult {
  plan: TurnPlan;
  rootVisits: number[];
  rootValues: number[];
  nodeCount: number;
  pv: PlayerIntent[];
}

interface Act {
  intents: PlayerIntent[];
  endTurn: boolean;
  /** 先验用的原始分（链的 ΔΦ 或 E_ape） */
  score: number;
  prior: number;
  /** 已知的子局面（链动作自带；行为动作为 null，展开时现算） */
  childState: GameState | null;
  child: ANode | null;
}

interface ANode {
  state: GameState;
  seat: number;
  ply: number;
  handovers: number;
  turnPly: number;
  turnStart: GameState;
  acts: Act[] | null;
  visits: number;
  valueSum: number;
  terminal: number | null;
  leaf: boolean;
}

const TURN_INTENTS_GUARD = 24;

/**
 * 加点位置候选（便宜启发式，不调 threatField）：
 * ① 最强连兵（清盘/防守）② 贴身连兵（邻敌最多，进攻）③ 1 兵力且有空地邻格（发育）。
 */
function addPointPositions(state: GameState, seat: number): number[] {
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  const mine: number[] = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const s = state.tiles[t].soldier;
    if (s && s.owner === seat && s.isLinked) mine.push(t);
  }
  if (mine.length === 0) return [];
  const out: number[] = [];
  const push = (t: number | null): void => {
    if (t !== null && !out.includes(t)) out.push(t);
  };
  // ① 最强
  let strongest = -1;
  let bestStr = -1;
  for (const t of mine) {
    const s = state.tiles[t].soldier!;
    if (s.strength > bestStr) {
      bestStr = s.strength;
      strongest = t;
    }
  }
  push(strongest);
  // ② 贴身（邻敌最多）
  let front = -1;
  let bestEnemy = 0;
  for (const t of mine) {
    let n = 0;
    for (const nb of neighborsOf(t, geo)) {
      const so = state.tiles[nb].soldier;
      if (so && so.owner !== seat && so.owner !== 0 && so.owner !== 255) n++;
    }
    if (n > bestEnemy) {
      bestEnemy = n;
      front = t;
    }
  }
  push(front);
  // ③ 发育（1 兵力 + 有空陆地邻格）
  let grow = -1;
  let bestEmpty = 0;
  for (const t of mine) {
    const s = state.tiles[t].soldier!;
    if (s.strength !== 1) continue;
    let n = 0;
    for (const nb of neighborsOf(t, geo)) {
      const tt = state.tiles[nb];
      if (!tt.soldier && (tt.terrain === TERRAIN.PLAIN || tt.terrain === TERRAIN.CITY)) n++;
    }
    if (n > bestEmpty) {
      bestEmpty = n;
      grow = t;
    }
  }
  push(grow);
  return out;
}

function applySeq(state: GameState, seat: number, intents: PlayerIntent[]): { state: GameState; applied: number } {
  let cur = state;
  let applied = 0;
  for (const intent of intents) {
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
    if (r.ok) {
      cur = r.state;
      applied++;
    }
  }
  return { state: cur, applied };
}

/**
 * 用现行规则（planAddPoints）给出的加点位置作为候选（去重、最多 3 个）。
 * 按**回合**缓存：取该回合第一个加点局面（即行动结束后的局面，正是规则期望的输入）现算一次，
 * 同一回合后续加点节点复用，并过滤掉已不再是连兵的位置（不合法就退回启发式）。
 * 这样既贴近"规则位置"的语义，又避免每个加点节点都跑一次 ~0.3 ms 的规则。
 */
const ruleTilesCache = new WeakMap<GameState, number[]>();

function ruleAddPointTiles(
  state: GameState,
  turnStart: GameState,
  seat: number,
  weights: TeWeights,
): number[] {
  const __t = tStart();
  try {
    const hit = ruleTilesCache.get(turnStart);
    if (hit) {
      const valid = hit.filter((t) => {
        const s = state.tiles[t]?.soldier;
        return !!s && s.owner === seat && s.isLinked;
      });
      return valid; // 空 = 本回合这个节点没有规则位置可用（只留 SWITCH）
    }
    const computed = ruleAddPointTilesImpl(state, turnStart, seat, weights);
    ruleTilesCache.set(turnStart, computed);
    return computed;
  } finally {
    tEnd('ruleAddPointTiles', __t);
  }
}

function ruleAddPointTilesImpl(
  state: GameState,
  turnStart: GameState,
  seat: number,
  weights: TeWeights,
): number[] {
  const out: number[] = [];
  try {
    for (const it of planAddPoints(state, turnStart, seat, weights)) {
      if (it.intentType !== 'ADD_POINT') continue;
      const tile = (it as { coordinate: number }).coordinate;
      if (!out.includes(tile)) out.push(tile);
      if (out.length >= 3) break;
    }
  } catch {
    // 规则内部异常时退回启发式
  }
  return out.length > 0 ? out : addPointPositions(state, seat);
}

/** 只切相位（ACTION → ADD_POINT），加点留给 ADD_POINT 节点 */
function switchPhaseOnly(state: GameState, seat: number): { state: GameState; intents: PlayerIntent[] } | null {
  if (state.finished || state.currentSeat !== seat) return null;
  if (state.phase !== 'ACTION') return null;
  const intent: PlayerIntent = { intentType: 'SWITCH_PHASE' };
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
  if (!r.ok) return null;
  return { state: r.state, intents: [intent] };
}

/**
 * 兜底加点（不依赖任何规则模块）：只切相位 → 把全部剩余点数给"最强连兵" → 收尾切相位。
 * 用于主变例没有走到回合结束的情形（例如树在加点节点被截断）。
 */
function fallbackEndTurn(
  state: GameState,
  seat: number,
): { state: GameState; intents: PlayerIntent[] } | null {
  if (state.finished || state.currentSeat !== seat) return null;
  const intents: PlayerIntent[] = [];
  let cur = state;
  const submit = (intent: PlayerIntent): boolean => {
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
    if (!r.ok) return false;
    cur = r.state;
    intents.push(intent);
    return true;
  };
  if (cur.phase === 'ACTION') {
    if (!submit({ intentType: 'SWITCH_PHASE' })) return null;
  }
  if (cur.phase === 'ADD_POINT' && !cur.finished) {
    const pts = cur.forces.find((f) => f.seat === seat)?.points ?? 0;
    if (pts > 0) {
      let best = -1;
      let bestStr = -1;
      for (let t = 0; t < cur.tiles.length; t++) {
        const s = cur.tiles[t].soldier;
        if (!s || s.owner !== seat || !s.isLinked) continue;
        if (s.strength > bestStr) {
          bestStr = s.strength;
          best = t;
        }
      }
      if (best >= 0) submit({ intentType: 'ADD_POINT', coordinate: best, amount: pts });
    }
  }
  if (cur.phase === 'ADD_POINT') submit({ intentType: 'SWITCH_PHASE' });
  return intents.length > 0 ? { state: cur, intents } : null;
}

/** 结束回合宏：ACTION →(SWITCH_PHASE)→ ADD_POINT →（规则加点）→ SWITCH_PHASE */
function endTurnMacro(
  state: GameState,
  seat: number,
  turnStart: GameState,
  weights: TeWeights,
  opts?: ActionUctOptions,
): { state: GameState; intents: PlayerIntent[] } | null {
  if (state.finished) return null;
  if (state.currentSeat !== seat) return null;
  const intents: PlayerIntent[] = [];
  let cur = state;
  const submit = (intent: PlayerIntent): boolean => {
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
    if (!r.ok) return false;
    cur = r.state;
    intents.push(intent);
    return true;
  };
  if (cur.phase === 'ACTION') {
    if (!submit({ intentType: 'SWITCH_PHASE' })) return null;
  }
  if (cur.phase === 'ADD_POINT' && !cur.finished) {
    const planned = planAddPoints(cur, turnStart, seat, weights);
    for (const intent of planned) {
      if (cur.phase !== 'ADD_POINT') break;
      if (!submit(intent)) break;
    }
  }
  if (cur.phase === 'ADD_POINT') submit({ intentType: 'SWITCH_PHASE' });
  if (intents.length === 0) return null;
  return { state: cur, intents };
}

function outcomeValue(state: GameState, rootSeat: number, scale: number): number {
  if (!state.finished) return 0;
  if (state.winningTeam === null || state.winningTeam < 0) return 0;
  const team = state.forces.find((f) => f.seat === rootSeat)?.team ?? -1;
  return state.winningTeam === team ? scale : -scale;
}

/** 行动相位 UCT：返回本回合完整计划（行动意图 + 加点意图 + 回合边界状态） */
export function planTurnUct(
  state: GameState,
  rootSeat: number,
  weights: TeWeights,
  opts?: ActionUctOptions,
): ActionUctResult {
  const simulations = opts?.simulations ?? 120;
  const deadline = opts?.timeBudgetMs ? Date.now() + opts.timeBudgetMs : 0;
  const c = opts?.explorationC ?? 0.05;
  const kDelta = opts?.kDelta ?? 0.2;
  const terminalScale = opts?.terminalScale ?? 1.0;
  const maxPly = opts?.maxPlyPerTurn ?? TURN_INTENTS_GUARD;
  const priorMode = opts?.prior ?? 'uniform';
  const cPuct = opts?.cPuct ?? 0.06;
  const priorTau = opts?.priorTau ?? (priorMode === 'ape' ? 100 : 0.1);
  const granularity = opts?.granularity ?? 'chain';
  const topChains = opts?.topChainsPerOrigin ?? 10;
  const maxChainsPerBehavior = opts?.maxChainsPerBehavior ?? 4;
  const leafEval = opts?.leafEval ?? 'phi';
  const teLeafScale = opts?.teLeafScale ?? 1e5;
  const leafHandovers = opts?.leafHandovers ?? 2;

  const phiRoot = phiValue({ state, seat: rootSeat });
  const leafValue = (s: GameState): number =>
    leafEval === 'te'
      ? // 与 beam 的叶口径一致：evalTe(叶, 叶)（此时 f2=0），再按 1e5 折算到 ~±1 量级
        evalTe(s, s, rootSeat, weights) / teLeafScale
      : kDelta * (phiValue({ state: s, seat: rootSeat }) - phiRoot);

  const root: ANode = {
    state,
    seat: rootSeat,
    ply: 0,
    handovers: 0,
    turnPly: 0,
    turnStart: state,
    acts: null,
    visits: 0,
    valueSum: 0,
    terminal: state.finished ? outcomeValue(state, rootSeat, terminalScale) : null,
    leaf: false,
  };
  let nodeCount = 1;

  const makeChild = (node: ANode, act: Act): ANode => {
    let childState: GameState;
    if (act.childState) childState = act.childState;
    else {
      const r = applySeq(node.state, node.seat, act.intents);
      childState = r.applied > 0 ? r.state : node.state;
    }
    const seatChanged = childState.currentSeat !== node.seat;
    nodeCount++;
    return {
      state: childState,
      seat: childState.currentSeat,
      ply: node.ply + 1,
      handovers: node.handovers + (seatChanged ? 1 : 0),
      turnPly: seatChanged ? 0 : node.turnPly + 1,
      turnStart: seatChanged ? childState : node.turnStart,
      acts: null,
      visits: 0,
      valueSum: 0,
      terminal: childState.finished ? outcomeValue(childState, rootSeat, terminalScale) : null,
      leaf: false,
    };
  };

  const buildActs = (node: ANode): void => {
    const acts: Act[] = [];
    // ---- 加点节点：生成 (位置, x) 动作 + 结束加点 ----
    if (!node.state.finished && node.state.phase === 'ADD_POINT' && (opts?.addpointInTree ?? false)) {
      const pts = node.state.forces.find((f) => f.seat === node.seat)?.points ?? 0;
      if (pts > 0) {
        const amounts = [1, 2, 3, pts].filter((x, i, arr) => x > 0 && x <= pts && arr.indexOf(x) === i);
        const posMode = opts?.addpointPosMode ?? 'heuristic';
        const posTiles =
          posMode === 'rule'
            ? ruleAddPointTiles(node.state, node.turnStart, node.seat, weights)
            : addPointPositions(node.state, node.seat);
        for (const tile of posTiles) {
          for (const x of amounts) {
            acts.push({
              intents: [{ intentType: 'ADD_POINT', coordinate: tile, amount: x }],
              endTurn: false,
              score: 0,
              prior: 0,
              childState: null,
              child: null,
            });
          }
        }
      }
      acts.push({
        intents: [{ intentType: 'SWITCH_PHASE' }],
        endTurn: true,
        score: 0,
        prior: 0,
        childState: null,
        child: null,
      });
      node.acts = acts;
      // 先验：ΔΦ
      if (priorMode !== 'uniform') {
        const raw: number[] = [];
        for (const a of acts) {
          const r = applySeq(node.state, node.seat, a.intents);
          a.childState = r.applied > 0 ? r.state : node.state;
          raw.push(priorMode === 'ape' ? evalApe(a.childState, node.turnStart, node.seat) : deltaPhi(a.childState, node.turnStart, node.seat));
        }
        const mx = Math.max(...raw);
        let sum = 0;
        for (let i = 0; i < acts.length; i++) {
          acts[i].prior = Math.exp((raw[i] - mx) / priorTau);
          sum += acts[i].prior;
        }
        if (sum > 0) for (const a of acts) a.prior /= sum;
      }
      // 丢掉"应用后局面没有变化"的动作（ADD_POINT 被拒）——否则子节点等于父节点，树会自我循环
      const alive = node.acts.filter((a) => a.childState !== null && a.childState !== node.state);
      if (alive.length > 0) node.acts = alive;
      return;
    }
    if (!node.state.finished && node.ply < maxPly) {
      const ctx: Ctx = {
        seat: node.seat,
        turnStart: node.turnStart,
        applies: 0,
        maxApplies: 12000,
        leaves: 0,
        maxLeaves: 100,
        maxChainsPerBehavior,
        topChainsPerOrigin: topChains,
        extraKinds: opts?.extraKinds ?? false,
      };
      const behaviors = enumerateBehaviors(ctx, node.state, null);
      // 原点级剪枝（原语义）：存在自杀/兑换 → 只保留该二类
      const hasSuicideOrExchange = behaviors.some((b) => b.kind === 'suicide' || b.kind === 'exchange');
      const branches = hasSuicideOrExchange
        ? behaviors.filter((b) => b.kind === 'suicide' || b.kind === 'exchange')
        : behaviors;
      if (granularity === 'chain') {
        for (const b of branches) {
          for (const chain of expandChains(ctx, node.state, b)) {
            acts.push({
              intents: chain.intents,
              endTurn: false,
              score: deltaPhi(chain.state, node.turnStart, node.seat),
              prior: 0,
              childState: chain.state,
              child: null,
            });
          }
        }
        // 只保留前 topChains 条链（按 ΔΦ；平局按更短、再按字典序，与 beam 同序）
        acts.sort(
          (x, y) =>
            y.score - x.score ||
            x.intents.length - y.intents.length ||
            (JSON.stringify(x.intents) < JSON.stringify(y.intents) ? -1 : 1),
        );
        acts.length = Math.min(acts.length, topChains);
      } else {
        for (const b of branches) {
          acts.push({
            intents: b.intents,
            endTurn: false,
            score: 0,
            prior: 0,
            childState: null,
            child: null,
          });
        }
      }
      const idleAllowed = opts?.allowIdleEndTurn ?? false;
      if (acts.length === 0 || idleAllowed || node.turnPly > 0) {
        // 加点进树：这里只切相位，加点交给 ADD_POINT 节点；否则走「切换+加点+切换」宏
        const end = (opts?.addpointInTree ?? false)
          ? switchPhaseOnly(node.state, node.seat)
          : endTurnMacro(node.state, node.seat, node.turnStart, weights, opts);
        if (end) {
          acts.push({
            intents: end.intents,
            endTurn: true,
            score: priorMode === 'phi' ? deltaPhi(end.state, node.turnStart, node.seat) : 0,
            prior: 0,
            childState: end.state,
            child: null,
          });
        }
      }
    }
    if (acts.length === 0) {
      node.leaf = true;
      return;
    }
    // 先验：需要每个动作的分（链级已有 score；行为级现算）
    if (priorMode !== 'uniform') {
      const raw: number[] = [];
      for (const a of acts) {
        if (!a.childState) {
          const r = applySeq(node.state, node.seat, a.intents);
          a.childState = r.applied > 0 ? r.state : node.state;
        }
        if (priorMode === 'ape') {
          raw.push(evalApe(a.childState, node.turnStart, node.seat));
        } else {
          raw.push(deltaPhi(a.childState, node.turnStart, node.seat));
        }
      }
      const mx = Math.max(...raw);
      let sum = 0;
      for (let i = 0; i < acts.length; i++) {
        acts[i].prior = Math.exp((raw[i] - mx) / priorTau);
        sum += acts[i].prior;
      }
      if (sum > 0) for (const a of acts) a.prior /= sum;
    }
    node.acts = acts;
  };

  const select = (node: ANode): Act => {
    const sign = node.seat === rootSeat ? 1 : -1;
    const logN = Math.log(Math.max(1, node.visits));
    let best = node.acts![0];
    let bestScore = -Infinity;
    for (const a of node.acts!) {
      const n = a.child ? a.child.visits : 0;
      let score: number;
      if (n === 0) score = Infinity;
      else if (priorMode === 'uniform') {
        score = sign * (a.child!.valueSum / n) + c * Math.sqrt(logN / n);
      } else {
        score = sign * (a.child!.valueSum / n) + (cPuct * a.prior * Math.sqrt(node.visits)) / (1 + n);
      }
      if (score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
    return best;
  };

  for (let sim = 0; sim < simulations; sim++) {
    if (deadline > 0 && Date.now() > deadline) break; // 时间预算：到点即用已建树返回
    let node = root;
    const path: ANode[] = [root];
    let value = 0;
    for (;;) {
      if (node.terminal !== null) {
        value = node.terminal;
        break;
      }
      if (node.leaf) {
        value = leafValue(node.state);
        break;
      }
      if (node.acts === null) {
        // 叶判定：已交还两回合（我方 → 对手 → 我方）且回到我方 ACTION 起点
        if (node.handovers >= leafHandovers && node.state.currentSeat === rootSeat && node.state.phase === 'ACTION') {
          node.leaf = true;
          value = leafValue(node.state);
          break;
        }
        buildActs(node);
        if (node.leaf) {
          value = leafValue(node.state);
          break;
        }
      }
      const act = select(node);
      if (!act.child) act.child = makeChild(node, act);
      node = act.child;
      path.push(node);
    }
    for (const n of path) {
      n.visits++;
      n.valueSum += value;
    }
  }

  // 主变例：沿访问数最大的动作走，直到本回合结束；必要时补结束回合宏
  const pvIntents: PlayerIntent[] = [];
  let cur = root;
  let resultState = state;
  let turnEnded = state.currentSeat !== rootSeat || state.finished;
  for (let guard = 0; guard < maxPly * 2; guard++) {
    if (cur.acts === null || cur.terminal !== null || cur.leaf) break;
    let best: Act | null = null;
    for (const a of cur.acts) {
      if (!a.child || a.child.visits === 0) continue;
      if (!best || a.child.visits > best.child!.visits) best = a;
    }
    if (!best) break;
    pvIntents.push(...best.intents);
    cur = best.child!;
    resultState = cur.state;
    if (cur.state.currentSeat !== rootSeat || cur.state.finished) {
      turnEnded = true;
      break;
    }
  }
  if (!turnEnded) {
    if (opts?.addpointInTree ?? false) {
      // 主变例可能停在 ACTION 或 ADD_POINT：用不依赖规则模块的兜底收尾
      const tail = fallbackEndTurn(resultState, rootSeat);
      if (tail) {
        pvIntents.push(...tail.intents);
        resultState = tail.state;
      }
    } else {
      const tail = endTurnMacro(resultState, rootSeat, state, weights, opts);
      if (tail) {
        pvIntents.push(...tail.intents);
        resultState = tail.state;
      }
    }
  }

  // 校验：从根状态重放 PV，丢弃被拒的意图（防止计划与实际状态分歧导致大量 rejects）
  {
    const validated: PlayerIntent[] = [];
    let cur2 = state;
    for (const it of pvIntents) {
      if (cur2.finished) break;
      const r = applyIntent(cur2, { actor: { kind: 'PLAYER', seat: rootSeat }, intent: it });
      if (!r.ok) break;
      cur2 = r.state;
      validated.push(it);
    }
    pvIntents.length = 0;
    pvIntents.push(...validated);
    resultState = cur2;
    // 校验后若仍未结束本回合，用兜底补齐
    if (!cur2.finished && cur2.currentSeat === rootSeat) {
      const tail = fallbackEndTurn(cur2, rootSeat);
      if (tail) {
        pvIntents.push(...tail.intents);
        resultState = tail.state;
      }
    }
  }

  const actionIntents: PlayerIntent[] = [];
  const addPointIntents: PlayerIntent[] = [];
  let switched = false;
  for (const it of pvIntents) {
    if (!switched && it.intentType === 'SWITCH_PHASE') {
      switched = true;
      addPointIntents.push(it);
      continue;
    }
    if (switched) addPointIntents.push(it);
    else actionIntents.push(it);
  }

  const rootActs = root.acts ?? [];
  return {
    plan: { actionIntents, addPointIntents, resultState },
    rootVisits: rootActs.map((a) => (a.child ? a.child.visits : 0)),
    rootValues: rootActs.map((a) => (a.child && a.child.visits > 0 ? a.child.valueSum / a.child.visits : 0)),
    nodeCount,
    pv: pvIntents,
  };
}
