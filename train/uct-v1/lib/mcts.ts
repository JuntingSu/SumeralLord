// mcts.ts — 回合级 MCTS 搜索引擎（设计方案 §4）
// 节点 = 回合边界，动作 = 候选回合计划（4 个）；深度 = 根势力 2 回合 + 对手 1 回合（3 层）；
// 叶 = 根势力第二个回合结束局面，E_te(叶局面, 该回合开始局面) 评估并按局面哈希缓存。
// 对抗语义：对手节点取 min（翻转符号的 UCB 选择）；价值始终以根视角存储与回传。
// UCB1 c=1.0；每决策 300 次模拟；树不复用；argmax 与温度采样两种根决策模式。
import { hashGameState, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { evalTe, type TeWeights } from './eval.js';
import { phiValue } from './phi.js';
import { planTurnCandidates, type TurnPlan, type TurnPlanOptions } from './turnplan.js';
import { planTurnUct } from './actionMcts.js';

export interface MctsOptions {
  /** 每决策模拟次数（默认 300） */
  simulations?: number;
  /** UCB1 探索常数（默认 1.0） */
  explorationC?: number;
  /** 候选生成参数透传 */
  turnPlan?: TurnPlanOptions;
  /** 根决策模式：argmax（基准/验收）| sample（自对弈，按访问比例^（1/τ）） */
  mode?: 'argmax' | 'sample';
  /** 温度采样 τ（mode=sample 时生效） */
  temperature?: number;
  /** 采样随机源（缺省 Math.random；训练对局不种子化） */
  rng?: () => number;
  /** 在线算力预算（毫秒）：到点即用已建树返回（与 simulations 双上限；缺省不限） */
  timeBudgetMs?: number;
  /** 叶评估器：`te` = E_te 加权（现状，权重可训练）/ `phi` = Φ 势函数（非训练、纯手设） */
  leafMode?: 'te' | 'phi';
  /** `leafMode='phi'` 的饱和尺度：`v = tanh(Φ / phiLeafScale)`，默认 3（把 Φ 压到 ±1 量级） */
  phiLeafScale?: number;
  /** `leafMode='phi'` 的归一化口径：
   *  `abs` 绝对 Φ；`root` 减去根 Φ（只留决策内增量）；`zscore` 按本次决策已见叶值在线标准化 */
  phiNorm?: 'abs' | 'root' | 'zscore';
  /** `leafMode='phi'` 的叫杀加成：命中叫杀（贴敌据点且兵力 > 敌连兵数）时加分，0 = 关闭 */
  phiKillBonus?: number;
  /** 行动相位搜索形态：`beam` = 原固定 beam DFS（默认）/ `uct` = 行动级 UCT（跨对手一回合） */
  actionSearch?: 'beam' | 'uct';
  /** `actionSearch='uct'` 的模拟数（默认 120） */
  actionSimulations?: number;
  /** `actionSearch='uct'` 的 UCB 常数（默认 1.0） */
  actionC?: number;
  /** `actionSearch='uct'` 的 ΔΦ 放大倍数（默认 5） */
  kDelta?: number;
  /** `actionSearch='uct'` 的先验：`uniform` / `phi`（ΔΦ 排序）/ `ape`（E_ape 排序） */
  actionPrior?: 'uniform' | 'phi' | 'ape';
  /** `actionSearch='uct'` 的 PUCT 探索系数（win 单位，默认 0.06） */
  actionCPuct?: number;
  /** `actionSearch='uct'` 的先验温度 */
  actionPriorTau?: number;
  /** `actionSearch='uct'` 的动作粒度：`chain`（默认，链级）/ `behavior`（单行为） */
  actionGranularity?: 'chain' | 'behavior';
  /** `actionSearch='uct'` 的链宽：每原点保留的链数（默认 10） */
  actionTopChains?: number;
  /** `actionSearch='uct'` 的单行为链枚举上限（默认 4） */
  actionMaxChainsPerBehavior?: number;
  /** `actionSearch='uct'` 的叶评估器（诊断）：`phi`（默认）/ `te`（E_te 折算，仅用于公平对照） */
  actionLeafEval?: 'phi' | 'te';
  /** `actionSearch='uct'` 的叶深度（交还手数；2 = 默认一回合，4 = 跨两轮对手） */
  /** `actionSearch='uct'` 是否启用新增的两种一步行为（`ocean_spread` / `toward_hold`）；默认 false */
  actionExtraKinds?: boolean;
  /** `actionSearch='uct'` 的加点改用 v3（候选 + ΔΦ + λκΔnet + (1−λ)κΔgrow）；默认 false */
  actionAddpointV3?: boolean;
  /** v3 的 Δnet 换算系数（默认 0.1245） */
  actionAddpointKappaNet?: number;
  /** v3 的 Δgrow 换算系数（默认 4.9091） */
  actionAddpointKappaGrow?: number;
  /** `actionSearch='uct'` 时把加点放进树（(位置,x∈{1,2,3,全部}) 动作 + 搜索决定）；默认 false */
  actionAddpointInTree?: boolean;
  /** 加点进树时的候选位置来源：`heuristic`（默认）/ `rule`（现行规则给出的位置） */
  actionAddpointPosMode?: 'heuristic' | 'rule' | 'all';
  /** `actionSearch='uct'`：只对"连兵加点"动作启用 PUCT 先验（按 ΔΦ(+1) softmax）；默认 false */
  actionAddpointPrior?: boolean;
  /** 加点先验的 softmax 温度（ΔΦ 单位；默认 0.02） */
  actionAddpointPriorTau?: number;
  /** 加点先验的 PUCT 探索常数（默认 0.2） */
  actionAddpointCPuct?: number;
  /** 加点先验里 open 候选的放大因数（默认 8） */
  actionAddpointOpenFactor?: number;
  /** 叶评估的"回合跨度"：1 = 我方下一回合 ADD_POINT 起点（默认）；2 = 再多一回合 */
  actionLeafTurns?: number;
  /** 动态 sims：先跑 actionSimChunk，根动作"已明确"就停，否则继续加块到上限/超时；默认 false */
  actionAdaptiveSims?: boolean;
  /** 动态 sims 每块大小（默认 1200） */
  actionSimChunk?: number;
  /** 动态 sims 时间上限（毫秒，默认 30000） */
  actionTimeBudgetMs?: number;
  /** "明确"判据的 z（默认 2） */
  actionGapZ?: number;
  /** 叶展开阈值：访问数 ≥ 该值的叶节点会继续向下展开（默认 0 = 关闭） */
  actionDeepenVisits?: number;
  /** 叶展开最多多走几个回合（默认 1） */
  actionDeepenExtraTurns?: number;
}

export interface MctsResult {
  plan: TurnPlan;
  /** 根各候选访问数 */
  visits: number[];
  /** 根动作（链/加点/切相位）及访问数、均值；仅行动级 UCT 提供 */
  rootActs?: Array<{
    intents: PlayerIntent[];
    visits: number;
    mean: number;
    childActs?: Array<{ intents: PlayerIntent[]; visits: number; mean: number }>;
  }>;
  /** 根各候选平均价值（根视角） */
  meanValues: number[];
  /** 搜索树节点数（诊断） */
  nodeCount: number;
  /** 实际执行的模拟数（动态 sims 时用；静态 sims 时为 simulations） */
  simsUsed?: number;
  /** 叶展开次数（诊断） */
  deepenCount?: number;
  /** 叶节点最大访问数（诊断） */
  maxLeafVisits?: number;
  /** 根各候选计划（自对弈采样/分析用） */
  plans: TurnPlan[];
}

interface MctsNode {
  state: GameState;
  seatToMove: number;
  /** 本回合开始局面（叶评估的"回合初"快照） */
  turnStart: GameState;
  depth: number;
  /** 叶评估点（深度 3）或无候选终态 */
  isLeaf: boolean;
  /** 终局已知值（根视角：胜 1 / 负 −1 / 平 0） */
  terminalValue: number | null;
  plans: TurnPlan[] | null;
  children: MctsNode[] | null;
  visits: number;
  valueSum: number;
}

/** 终局价值（根视角）：胜 +1 / 负 −1 / 平 0 */
function outcomeValue(state: GameState, rootSeat: number): number {
  if (!state.finished) return 0;
  const rootTeam = state.forces.find((f) => f.seat === rootSeat)?.team ?? -1;
  if (state.winningTeam === null || state.winningTeam < 0) return 0;
  return state.winningTeam === rootTeam ? 1 : -1;
}

function otherAliveSeat(state: GameState, seat: number): number {
  for (const f of state.forces) {
    if (f.alive && f.seat !== seat) return f.seat;
  }
  return seat; // 无其他存活势力（对局应已结束）
}

/** 叫杀：我有兵贴敌据点，且兵力 > 敌方连兵数（= 敌方下回合可加点上限）⇒ 下回合必下城 */
function hasKillShot(state: GameState, seat: number): boolean {
  let enemyLinked = 0;
  for (const t of state.tiles) {
    const s = t.soldier;
    if (s && s.owner !== seat && s.owner >= 1 && s.isLinked) enemyLinked++;
  }
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    if (!isStrongholdTerrain(t.terrain)) continue;
    const s = t.soldier;
    if (!s || s.owner === seat || s.owner < 1) continue; // 敌方驻兵据点
    for (const nb of neighborsOf(i, geo)) {
      const ns = state.tiles[nb].soldier;
      if (ns && ns.owner === seat && ns.strength > enemyLinked) return true;
    }
  }
  return false;
}

/** UCB1 选择：对手节点翻转价值符号取 min（根视角存储的标准对抗惯例） */
function selectChild(node: MctsNode, rootSeat: number, c: number): MctsNode {
  const sign = node.seatToMove === rootSeat ? 1 : -1;
  const logN = Math.log(Math.max(1, node.visits));
  let best = node.children![0];
  let bestScore = -Infinity;
  for (const ch of node.children!) {
    let score: number;
    if (ch.visits === 0) {
      score = Infinity; // 未访问优先
    } else {
      score = sign * (ch.valueSum / ch.visits) + c * Math.sqrt(logN / ch.visits);
    }
    if (score > bestScore) {
      bestScore = score;
      best = ch;
    }
  }
  return best;
}

/** 按访问比例^(1/τ) 采样根动作 */
function sampleByVisits(visits: number[], tau: number, rng: () => number): number {
  if (visits.length === 1) return 0;
  const t = Math.max(0.01, tau);
  const weights = visits.map((n) => Math.pow(Math.max(1, n), 1 / t));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i];
    if (roll < 0) return i;
  }
  return weights.length - 1;
}

/** 回合级 MCTS 决策（每决策从零建树，不复用） */
export function mctsDecide(state: GameState, rootSeat: number, weights: TeWeights, opts?: MctsOptions): MctsResult {
  // 行动级 UCT：直接产出本回合完整计划（树已跨对手一回合），不走回合级候选树
  if (opts?.actionSearch === 'uct') {
    const r = planTurnUct(state, rootSeat, weights, {
      simulations: opts.actionSimulations,
      explorationC: opts.actionC,
      kDelta: opts.kDelta,
      prior: opts.actionPrior,
      cPuct: opts.actionCPuct,
      priorTau: opts.actionPriorTau,
      granularity: opts.actionGranularity,
      topChainsPerOrigin: opts.actionTopChains,
      maxChainsPerBehavior: opts.actionMaxChainsPerBehavior,
      leafEval: opts.actionLeafEval,
      extraKinds: opts.actionExtraKinds,
      addpointV3: opts.actionAddpointV3,
      addpointKappaNet: opts.actionAddpointKappaNet,
      addpointKappaGrow: opts.actionAddpointKappaGrow,
  addpointInTree: opts.actionAddpointInTree,
  addpointPosMode: opts.actionAddpointPosMode,
  addpointPrior: opts.actionAddpointPrior,
  addpointPriorTau: opts.actionAddpointPriorTau,
  addpointCPuct: opts.actionAddpointCPuct,
  addpointOpenFactor: opts.actionAddpointOpenFactor,
  leafTurns: opts.actionLeafTurns,
  adaptiveSims: opts.actionAdaptiveSims,
  simChunk: opts.actionSimChunk,
  timeBudgetMs: opts.actionTimeBudgetMs,
  gapZ: opts.actionGapZ,
  deepenVisits: opts.actionDeepenVisits,
  deepenExtraTurns: opts.actionDeepenExtraTurns,
  });
    return {
      plan: r.plan,
      visits: r.rootVisits,
      rootActs: r.rootActs,
      meanValues: r.rootValues,
  nodeCount: r.nodeCount,
  simsUsed: r.simsUsed,
  deepenCount: r.deepenCount,
  maxLeafVisits: r.maxLeafVisits,
      plans: [r.plan],
    };
  }
  const simulations = opts?.simulations ?? 300;
  const c = opts?.explorationC ?? 1.0;
  const leafMode: 'te' | 'phi' = opts?.leafMode ?? 'te';
  const phiScale = opts?.phiLeafScale ?? 3;
  const phiNorm: 'abs' | 'root' | 'zscore' = opts?.phiNorm ?? 'abs';
  const phiKillBonus = opts?.phiKillBonus ?? 0;
  // Φ 的根值只算一次（`root` 归一化与非零叫杀加成都要用）
  const phiRoot = leafMode === 'phi' ? phiValue({ state, seat: rootSeat }) : 0;
  // zscore 口径的在线统计（Welford；MCTS 内按访问顺序流式更新，确定性可复现）
  const zs = { n: 0, mean: 0, m2: 0 };
  /** 叶评估：E_te（可训练加权）或 Φ（手设势函数，可归一化 + 叫杀门控） */
  const evalLeaf = (n: MctsNode): number => {
    if (leafMode === 'te') {
      const key = `${hashGameState(n.state)}|${hashGameState(n.turnStart)}|${rootSeat}`;
      let v = evalCache.get(key);
      if (v === undefined) {
        v = evalTe(n.state, n.turnStart, rootSeat, weights);
        evalCache.set(key, v);
      }
      return v;
    }
    // Φ 只需叶局面本身（同深叶之间可比）；tanh 压到 ±1，与终局 ±1 同尺度
    const key = `p|${phiNorm}|${phiScale}|${phiKillBonus}|${hashGameState(n.state)}|${rootSeat}`;
    let v = evalCache.get(key);
    if (v !== undefined) return v;
    let raw = phiValue({ state: n.state, seat: rootSeat });
    if (phiNorm === 'root') {
      raw -= phiRoot;
      v = Math.tanh(raw / phiScale);
    } else if (phiNorm === 'zscore') {
      zs.n++;
      const d = raw - zs.mean;
      zs.mean += d / zs.n;
      zs.m2 += d * (raw - zs.mean);
      const sd = Math.sqrt(zs.m2 / Math.max(1, zs.n - 1)) || 1;
      // 标准化后用固定温度 2 压到 ±1 量级；叶值离散度因此与 Φ 的绝对平移无关
      v = Math.tanh((raw - zs.mean) / (phiScale * sd));
    } else {
      v = Math.tanh(raw / phiScale);
    }
    if (phiKillBonus !== 0 && hasKillShot(n.state, rootSeat)) v += phiKillBonus;
    evalCache.set(key, v);
    return v;
  };
  const timeBudgetMs = opts?.timeBudgetMs;
  const t0 = timeBudgetMs !== undefined ? Date.now() : 0;
  const evalCache = new Map<string, number>();
  let nodeCount = 1;

  const root: MctsNode = {
    state,
    seatToMove: rootSeat,
    turnStart: state,
    depth: 0,
    isLeaf: false,
    terminalValue: state.finished ? outcomeValue(state, rootSeat) : null,
    plans: null,
    children: null,
    visits: 0,
    valueSum: 0,
  };

  for (let sim = 0; sim < simulations; sim++) {
    if (timeBudgetMs !== undefined && Date.now() - t0 > timeBudgetMs) break; // 在线算力预算：到点即用已建树返回
    const path: MctsNode[] = [root];
    let node = root;
    let value: number;
    for (;;) {
      if (node.terminalValue !== null) {
        value = node.terminalValue;
        break;
      }
      if (node.isLeaf) {
        value = evalLeaf(node);
        break;
      }
      if (node.children === null) {
        // 扩展：生成候选回合计划并创建子节点
        if (node.state.finished) {
          node.terminalValue = outcomeValue(node.state, rootSeat);
          value = node.terminalValue;
          break;
        }
        if (node.depth >= 3) {
          node.isLeaf = true; // 根势力第 2 回合结束 → 叶评估点
          value = evalLeaf(node);
          break;
        }
        const plans = planTurnCandidates(node.state, node.seatToMove, weights, opts?.turnPlan);
        if (plans.length === 0) {
          node.isLeaf = true; // 无候选（防御性兜底）
          value = evalLeaf(node);
          break;
        }
        node.plans = plans;
        node.children = plans.map((p) => {
          nodeCount++;
          return {
            state: p.resultState,
            seatToMove: otherAliveSeat(p.resultState, node.seatToMove),
            turnStart: p.resultState, // 子回合的开始局面 = 本回合结束局面
            depth: node.depth + 1,
            isLeaf: false,
            terminalValue: p.resultState.finished ? outcomeValue(p.resultState, rootSeat) : null,
            plans: null,
            children: null,
            visits: 0,
            valueSum: 0,
          };
        });
      }
      node = selectChild(node, rootSeat, c);
      path.push(node);
    }
    for (const n of path) {
      n.visits++;
      n.valueSum += value;
    }
  }

  // 根决策
  const children = root.children;
  if (!children || children.length === 0 || root.plans === null) {
    // 无候选（对局已结束等）：返回空计划
    return {
      plan: { actionIntents: [], addPointIntents: [], resultState: state },
      visits: [],
      meanValues: [],
      nodeCount,
      plans: [],
    };
  }
  const visits = children.map((ch) => ch.visits);
  const meanValues = children.map((ch) => (ch.visits > 0 ? ch.valueSum / ch.visits : 0));
  let picked = 0;
  if (opts?.mode === 'sample') {
    picked = sampleByVisits(visits, opts.temperature ?? 1, opts.rng ?? Math.random);
  } else {
    // argmax：访问数优先，平局取平均价值，再取索引（确定性）
    for (let i = 1; i < children.length; i++) {
      if (visits[i] > visits[picked] || (visits[i] === visits[picked] && meanValues[i] > meanValues[picked])) {
        picked = i;
      }
    }
  }
  return { plan: root.plans[picked], visits, meanValues, nodeCount, plans: root.plans };
}
