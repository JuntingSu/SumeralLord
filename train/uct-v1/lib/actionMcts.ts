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
import { planAddPointsV3 } from './addpointV3.js';
import { deltaPhi, phiValue } from './phi.js';
import { evalApe } from './legacyApe.js';
import { evalTe } from './eval.js';
import type { TeWeights } from './eval.js';
import type { TurnPlan } from './turnplan.js';

export interface ActionUctOptions {
  /** 每次决策的模拟数（默认 120） */
  simulations?: number;
  /** UCB1 探索常数（uniform 先验时使用；默认 0.05——与候选差 σ 同量级） */
  explorationC?: number;
  /** ΔΦ → 价值单位的换算（默认 0.2 = v2 reward_scale） */
  kDelta?: number;
  /** 终局值幅度（与 kDelta 同一套单位；默认 1.0 = 一个胜场） */
  terminalScale?: number;
  /** 单侧回合内动作层数上限（默认 24） */
  maxPlyPerTurn?: number;
  /** 叶评估的"回合跨度"：1 = 我方下一回合 ADD_POINT 起点（默认）；2 = 再多一回合 */
  leafTurns?: number;
  /** 动态 sims：先跑 simChunk，根动作"已明确"就停，否则继续加球，直到 simulations(上限) 或 timeBudgetMs */
  adaptiveSims?: boolean;
  /** 动态 sims 的每块大小（默认 1200） */
  simChunk?: number;
  /** 动态 sims 的时间上限（毫秒，默认 30000） */
  timeBudgetMs?: number;
  /** "明确"判据的 z 值：best − second > z·SE（默认 2） */
  gapZ?: number;
  /** 叶展开阈值：访问数 ≥ 该值的叶节点会继续向下展开（默认 0 = 关闭） */
  deepenVisits?: number;
  /** 叶展开最多多走几个回合（默认 1） */
  deepenExtraTurns?: number;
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
  /** 加点用 v3（候选 + ΔΦ + λκΔnet + (1−λ)κΔgrow）；默认 false = 现行规则 */
  addpointV3?: boolean;
  /** v3 的 Δnet → Φ 单位换算系数（默认 0.1245） */
  addpointKappaNet?: number;
  /** v3 的 Δgrow → Φ 单位换算系数（默认 4.9091） */
  addpointKappaGrow?: number;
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
  addpointPosMode?: 'heuristic' | 'rule' | 'all';
  /**
   * 只对"连兵加点"动作启用 PUCT 先验：按 ΔΦ(+1) 的 softmax 作为初始访问概率。
   * 默认 false（走 UCB1）。注意：只作用于 ADD_POINT 节点，不影响链/其它节点。
   */
  addpointPrior?: boolean;
  /** 加点先验的 softmax 温度（ΔΦ 单位；默认 0.02） */
  addpointPriorTau?: number;
  /** 加点先验的 PUCT 探索常数（默认 0.2） */
  addpointCPuct?: number;
  /** `addpointPosMode='all'` 时 open 候选的先验放大因数（默认 8）；open=邻格有空平原/空据点 */
  addpointOpenFactor?: number;
}

export interface ActionUctResult {
  plan: TurnPlan;
  rootVisits: number[];
  rootValues: number[];
  /** 根动作（链 / 加点 / 切相位）及其访问数、均值（给分析页/诊断） */
  rootActs: Array<{
    intents: PlayerIntent[];
    visits: number;
    mean: number;
    /** 子节点（第一层动作的孩子）的动作分布，供树内诊断用 */
    childActs?: Array<{ intents: PlayerIntent[]; visits: number; mean: number }>;
  }>;
  nodeCount: number;
  /** 实际执行的模拟数（动态 sims 时可能小于 simulations 上限） */
  simsUsed: number;
  /** 叶展开次数（诊断） */
  deepenCount: number;
  /** 叶节点最大访问数（诊断） */
  maxLeafVisits: number;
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
  turnPly: number;
  turnStart: GameState;
  acts: Act[] | null;
  visits: number;
  valueSum: number;
  valueSqSum: number;
  terminal: number | null;
  leaf: boolean;
  /** 该节点的动作带先验（只用于 ADD_POINT 节点） */
  hasPrior: boolean;
}

const TURN_INTENTS_GUARD = 24;

/** 诊断计数：加点节点中"有剩余点数但没有任何位置候选"的次数 / 加点节点总数 */
export let addPointNodeCount = 0;
export let addPointNoPosCount = 0;
export function resetAddPointStats(): void {
  addPointNodeCount = 0;
  addPointNoPosCount = 0;
  uctPlanCount = 0;
  uctPlanWithAddPoint = 0;
  uctPlanResidual = 0;
  uctPlanEnded = 0;
  leafTurnDelta.clear();
  leafKind.clear();
}

/** 诊断计数：UCT 决策总数 / 其中最终计划包含 ADD_POINT 的次数 */
export let uctPlanCount = 0;
export let uctPlanWithAddPoint = 0;
/** 诊断：计划把回合交还给对手时，我方剩余点数合计 / 这类计划数 */
export let uctPlanResidual = 0;
export let uctPlanEnded = 0;
/** 诊断：叶评估时 (state.turn − rootTurn) 的分布 */
export const leafTurnDelta = new Map<number, number>();
/** 诊断：叶按 "相位/座位" 归类（判断是否被层数上限截在回合中途） */
export const leafKind = new Map<string, number>();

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

/** 候选 = 所有"我方连兵"（据点上的优先），去重后最多 8 个 */
function allAddPointPositions(state: GameState, seat: number): number[] {
  const arr: Array<{ t: number; strong: boolean; str: number }> = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const s = state.tiles[t].soldier;
    if (!s || s.owner !== seat || !s.isLinked) continue;
    arr.push({ t, strong: state.tiles[t].terrain === TERRAIN.CITY, str: s.strength });
  }
  arr.sort((a, b) => Number(b.strong) - Number(a.strong) || b.str - a.str || a.t - b.t);
  return arr.slice(0, 8).map((x) => x.t);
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

/** 用现行规则（planAddPoints）给出的加点位置作为候选（去重、最多 3 个） */
/**
 * 规则加点的位置候选（去重、最多 3 个）。按**回合**缓存：该回合第一个加点局面
 * （= 行动结束后的局面，正是规则期望的输入）现算一次，后续节点复用并过滤已失效位置。
 * 否则每个加点节点都要跑一次 ~0.3 ms 的规则，一次决策上万次会拖垮整局。
 */
const ruleTilesCache = new WeakMap<GameState, number[]>();

function ruleAddPointTiles(
  state: GameState,
  turnStart: GameState,
  seat: number,
  weights: TeWeights,
): number[] {
  // key 必须是"加点局面"本身：不同分支（铺场/不铺场）的加点局面不同，
  // 用 turnStart 做 key 会让先访问的分支把自己的候选集合污染给其它分支。
  const hit = ruleTilesCache.get(state);
  if (hit) return hit;
  const out: number[] = [];
  try {
    for (const it of planAddPoints(state, turnStart, seat, weights)) {
      if (it.intentType !== 'ADD_POINT') continue;
      const tile = (it as { coordinate: number }).coordinate;
      if (!out.includes(tile)) out.push(tile);
      if (out.length >= 8) break;
    }
  } catch {
    // 规则内部异常时退回启发式
  }
  const result = out.length > 0 ? out : addPointPositions(state, seat);
  ruleTilesCache.set(state, result);
  return result;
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
    const planned = opts?.addpointV3
      ? planAddPointsV3(cur, seat, {
          kappa: opts.addpointKappaNet ?? 0.1245,
          kappaGrow: opts.addpointKappaGrow ?? 4.9091,
        }).intents
      : planAddPoints(cur, turnStart, seat, weights);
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
  const c = opts?.explorationC ?? 0.05;
  const kDelta = opts?.kDelta ?? 0.2;
  const terminalScale = opts?.terminalScale ?? 1.0;
  // `maxPlyPerTurn` 语义：**每回合**可展开的层数（不是总层数）。
  // 旧实现把它和总深度 node.ply 比较，导致"一次加 1 点"的多步动作更早撞上限、
  // 提前变成叶而被系统性低估（表现为明明加点 Φ 恒为正却选择跳过）。
  const maxPly = opts?.maxPlyPerTurn ?? TURN_INTENTS_GUARD;
  const leafTurns = Math.max(1, opts?.leafTurns ?? 1);
  const deepenVisits = opts?.deepenVisits ?? 0;
  const deepenExtraTurns = deepenVisits > 0 ? Math.max(1, opts?.deepenExtraTurns ?? 1) : 0;
  const totalPlyCap = maxPly * (2 * (leafTurns + deepenExtraTurns) + 2); // 叶在我方第 leafTurns 个下一回合的 ADD_POINT 起点；总层数防跑飞
  const priorMode = opts?.prior ?? 'uniform';
  const cPuct = opts?.cPuct ?? 0.06;
  const cPuctAddPoint = opts?.addpointCPuct ?? 0.2;
  const priorTau = opts?.priorTau ?? (priorMode === 'ape' ? 100 : 0.1);
  const granularity = opts?.granularity ?? 'chain';
  const topChains = opts?.topChainsPerOrigin ?? 10;
  const maxChainsPerBehavior = opts?.maxChainsPerBehavior ?? 4;
  const leafEval = opts?.leafEval ?? 'phi';
  const teLeafScale = opts?.teLeafScale ?? 1e5;
  // 叶 = 我方下一回合 ADD_POINT 阶段起点（第一个加点操作之前），
  // 用 ψ=1（中性口径：1 兵力 = 1 点）评估，避免 me/opp 的 λ 不对称。
  const rootTurn = state.turn;
  // 初值：我回合 ACTION 起点、未执行任何 action ⇒ ψ=0
  const phiRoot = phiValue({ state, seat: rootSeat, psi: 0 });
  const leafValue = (s: GameState): number =>
    leafEval === 'te'
      ? // 与 beam 的叶口径一致：evalTe(叶, 叶)（此时 f2=0），再按 1e5 折算到 ~±1 量级
        evalTe(s, s, rootSeat, weights) / teLeafScale
      : (() => {
          // 叶：我方下一回合 ADD_POINT 起点、未执行任何 addpoint ⇒ ψ=1
          const d = s.turn - rootTurn;
          leafTurnDelta.set(d, (leafTurnDelta.get(d) ?? 0) + 1);
          const kind = `${s.phase}/${s.currentSeat === rootSeat ? 'me' : 'opp'}`;
          leafKind.set(kind, (leafKind.get(kind) ?? 0) + 1);
          return kDelta * (phiValue({ state: s, seat: rootSeat, psi: 1 }) - phiRoot);
        })();

  const root: ANode = {
    state,
    seat: rootSeat,
    ply: 0,
    turnPly: 0,
    turnStart: state,
    acts: null,
    visits: 0,
    valueSum: 0,
    valueSqSum: 0,
    terminal: state.finished ? outcomeValue(state, rootSeat, terminalScale) : null,
    leaf: false,
    hasPrior: false,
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
      turnPly: seatChanged ? 0 : node.turnPly + 1,
      turnStart: seatChanged ? childState : node.turnStart,
      acts: null,
      visits: 0,
      valueSum: 0,
      valueSqSum: 0,
      terminal: childState.finished ? outcomeValue(childState, rootSeat, terminalScale) : null,
      leaf: false,
      hasPrior: false,
    };
  };

  const buildActs = (node: ANode): void => {
    const acts: Act[] = [];
    // ---- 加点节点：生成 (位置, x) 动作 + 结束加点 ----
    if (!node.state.finished && node.state.phase === 'ADD_POINT' && (opts?.addpointInTree ?? false)) {
      const pts = node.state.forces.find((f) => f.seat === node.seat)?.points ?? 0;
      addPointNodeCount++;
      if (pts > 0) {
        // 先算出位置，供下面的候选生成与诊断共用
      }
      if (pts > 0) {
        const amounts = [1, 2, 3, pts].filter((x, i, arr) => x > 0 && x <= pts && arr.indexOf(x) === i);
        const posMode = opts?.addpointPosMode ?? 'all';
        const posTiles =
          posMode === 'rule'
            ? ruleAddPointTiles(node.state, node.turnStart, node.seat, weights)
            : posMode === 'heuristic'
              ? addPointPositions(node.state, node.seat)
              : allAddPointPositions(node.state, node.seat);
        if (posTiles.length === 0) addPointNoPosCount++;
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
        // 只对加点动作：ΔΦ 用"把当前点数全加进去"计算；open 作为放大因数（不改变 open 候选之间的相对比例）
        if (opts?.addpointPrior) {
          // τ 决定"open 偏置"的强度：τ=0.5 时 open 候选先验约为 closed 的 e²≈7.4 倍（有偏但不封死）
          const tau = opts.addpointPriorTau ?? 0.5;
          const geo = { rows: node.state.rows, columns: node.state.columns, cylindrical: node.state.cylindrical };
          // 开放性：周围有空格（空平原 / 空据点）记 1，否则 0——鼓励先搜索可铺开的兵
          const openOf = (tile: number): number => {
            for (const nb of neighborsOf(tile, geo)) {
              const t = node.state.tiles[nb];
              if (!t.soldier && (t.terrain === TERRAIN.PLAIN || t.terrain === TERRAIN.CITY)) return 1;
            }
            return 0;
          };
          const fullPts = Math.max(1, pts);
          const raw = new Map<number, number>();
          for (const tile of posTiles) {
            const r = applySeq(node.state, node.seat, [{ intentType: 'ADD_POINT', coordinate: tile, amount: fullPts }]);
            const st1 = r.applied > 0 ? r.state : node.state;
            raw.set(tile, deltaPhi(st1, node.turnStart, node.seat));
          }
          const mx = Math.max(...raw.values());
          const k = opts.addpointOpenFactor ?? 8;
          let sum = 0;
          const w = new Map<number, number>();
          for (const [t, v] of raw) {
            const e = Math.exp((v - mx) / tau) * (openOf(t) ? k : 1);
            w.set(t, e);
            sum += e;
          }
          if (sum > 0) {
            for (const a of acts) {
              const it = a.intents[0];
              if (it.intentType !== 'ADD_POINT') continue;
              const tile = (it as { coordinate: number }).coordinate;
              a.prior = (w.get(tile) ?? 0) / sum;
            }
            node.hasPrior = true;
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
      return;
    }
  if (!node.state.finished && node.turnPly < maxPly && node.ply < totalPlyCap) {
      const ctx: Ctx = {
        seat: node.seat,
        turnStart: node.turnStart,
        applies: 0,
        maxApplies: 12000,
        leaves: 0,
        maxLeaves: 100,
        maxChainsPerBehavior,
        topChainsPerOrigin: topChains,
        // 与 action.ts 的语义一致：默认开启 ocean_spread / toward_hold（显式 false 才退回旧 5 类）
        extraKinds: opts?.extraKinds ?? true,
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
  // 默认允许"不动、直接切相位结束回合"（及时止损的选项）；显式传 false 可关
  const idleAllowed = opts?.allowIdleEndTurn ?? true;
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
      if (node.hasPrior) {
        // 加点节点：PUCT（先验来自 ΔΦ 的 softmax），未访问也按先验排序
        const q = n > 0 ? a.child!.valueSum / n : 0;
        score = sign * q + (cPuctAddPoint * a.prior * Math.sqrt(node.visits)) / (1 + n);
      } else if (n === 0) score = Infinity;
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

  const adaptive = opts?.adaptiveSims ?? false;
  const simChunk = Math.max(1, opts?.simChunk ?? 1200);
  const gapZ = opts?.gapZ ?? 2;
  const timeBudgetMs = opts?.timeBudgetMs ?? 30000;
  const deadline = adaptive ? performance.now() + timeBudgetMs : Number.POSITIVE_INFINITY;
  /** 根动作是否已经"明确"：首名访问占比 > 90%，或 best − second > gapZ·SE */
  const rootClear = (): boolean => {
    const acts = root.acts;
    if (!acts || acts.length === 0) return true;
    let total = 0;
    let topV = 0;
    const stats: Array<{ n: number; m: number; v: number }> = [];
    for (const a of acts) {
      const ch = a.child;
      const n = ch?.visits ?? 0;
      total += n;
      if (n > topV) topV = n;
      if (n === 0) continue;
      const m = ch!.valueSum / n;
      const sq = ch!.valueSqSum / n;
      stats.push({ n, m, v: Math.max(0, sq - m * m) });
    }
    if (total > 0 && topV / total > 0.9) return true;
    if (stats.length < 2) return stats.length === 1;
    stats.sort((a, b) => b.m - a.m);
    const s1 = stats[0];
    const s2 = stats[1];
    const se = Math.sqrt(s1.v / s1.n + s2.v / s2.n);
    return s1.m - s2.m > gapZ * se;
  };
  let simsUsed = 0;
  let deepenCount = 0;
  let maxLeafVisits = 0;
  for (let sim = 0; sim < simulations; sim++) {
    simsUsed++;
    let node = root;
    const path: ANode[] = [root];
    let value = 0;
    for (;;) {
      if (node.terminal !== null) {
        value = node.terminal;
        break;
      }
      if (node.leaf) {
        // 热分支叶展开：访问数够多的叶节点允许继续向下展开（再多搜 deepenExtraTurns 回合）
        const branchVisits = path.length > 1 ? path[1].visits : node.visits;
        const canReopen =
          deepenVisits > 0 &&
          branchVisits >= deepenVisits &&
          node.state.turn < rootTurn + leafTurns + deepenExtraTurns &&
          node.state.currentSeat === rootSeat &&
          node.state.phase === 'ADD_POINT';
        if (!canReopen) {
          if (node.visits > maxLeafVisits) maxLeafVisits = node.visits;
          value = leafValue(node.state);
          break;
        }
        node.leaf = false;
        deepenCount++;
      }
      if (node.acts === null) {
        // 叶判定：我方第 leafTurns 个下一回合的 ADD_POINT 起点（行动阶段已结束、第一个加点操作之前）。
        // `state.turn` 是轮次（外圈 wrap 才 +1），所以"下一回合"= turn >= rootTurn + leafTurns；
        // 同一轮的对手回合因座位不同被排除，本回合自己的 ADD_POINT 因 turn 相等被排除。
        if (
          node.state.turn >= rootTurn + leafTurns &&
          node.state.currentSeat === rootSeat &&
          node.state.phase === 'ADD_POINT'
        ) {
          const canDeepen =
            deepenVisits > 0 &&
            (path.length > 1 ? path[1].visits : node.visits) >= deepenVisits &&
            node.state.turn < rootTurn + leafTurns + deepenExtraTurns;
          if (!canDeepen) {
            node.leaf = true;
            value = leafValue(node.state);
            break;
          }
          deepenCount++;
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
      n.valueSqSum += value * value;
    }
    if (adaptive) {
      if ((sim + 1) % 64 === 0 && performance.now() >= deadline) break;
      if ((sim + 1) % simChunk === 0 && (rootClear() || performance.now() >= deadline)) break;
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

  // 校验：从根状态重放 PV，丢弃被拒的意图（防止计划与实际状态分歧）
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
  uctPlanCount++;
  if (addPointIntents.some((it) => it.intentType === 'ADD_POINT')) uctPlanWithAddPoint++;
  if (resultState.currentSeat !== rootSeat && !resultState.finished) {
    uctPlanEnded++;
    uctPlanResidual += resultState.forces.find((f) => f.seat === rootSeat)?.points ?? 0;
  }

  const rootActs = root.acts ?? [];
  return {
    plan: { actionIntents, addPointIntents, resultState },
    rootVisits: rootActs.map((a) => (a.child ? a.child.visits : 0)),
    rootValues: rootActs.map((a) => (a.child && a.child.visits > 0 ? a.child.valueSum / a.child.visits : 0)),
    rootActs: rootActs.map((a) => ({
      intents: a.intents,
      visits: a.child ? a.child.visits : 0,
    mean: a.child && a.child.visits > 0 ? a.child.valueSum / a.child.visits : 0,
    childActs: a.child?.acts
      ? a.child.acts.map((b) => ({
          intents: b.intents,
          visits: b.child ? b.child.visits : 0,
          mean: b.child && b.child.visits > 0 ? b.child.valueSum / b.child.visits : 0,
        }))
      : undefined,
    })),
  nodeCount,
  simsUsed,
  deepenCount,
  maxLeafVisits,
    pv: pvIntents,
  };
}
