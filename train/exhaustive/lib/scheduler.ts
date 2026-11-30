// scheduler.ts — 枚举调度（设计文档 §5 / §6）
// 职责：bootstrap 线、工作项队列、本层枚举、greedy 线、锚点收紧、标签级联、标注请求。
import type { GameState, PlayerIntent } from '@dl/shared';
import { encodeCanonical, hashKey, hashState, perspectiveOf, type Hash128 } from './identity.js';
import type { Params } from './params.js';
import { deriveSeed, mulberry32 } from './rng.js';
import { decideByScore, heuristicScore } from './score.js';
import {
  FLAG_ABANDONED,
  FLAG_EXPANDED,
  FLAG_WIN_EXPANDED,
  LABEL_BAD,
  LABEL_GOOD,
  LABEL_NONE,
  LSTATE_CONFIRMED,
  LSTATE_HYPOTHESIS,
  LSRC_HUMAN,
  LSRC_PROP,
  LSRC_SCORE,
  LSRC_TERMINAL,
  RunStore,
  type Outcome,
} from './store.js';
import { randomTurn, randomTurnAbove } from './turn.js';

export interface LineNode {
  id: number;
  state: GameState;
}

export interface LineResult {
  id: string;
  from: number;
  cand: number;
  seed: number;
  end: number;
  outcome: Outcome;
  turn: number;
  draws: number;
  path: number[];
  nodes: LineNode[];
}

export interface RunStats {
  /** 「占优走法表」补出的子局面数 */
  winExpanded?: number;
  workProcessed: number;
  lines: number;
  nodesAdded: number;
  requests: number;
  labels: number;
  workCreated: number;
}

function teamOf(state: GameState, seat: number): number | undefined {
  return state.forces.find((f) => f.seat === seat)?.team;
}

/** 开发用开关：=1 时退回旧的盲抽（不加锚点过滤），仅用于 A/B 对比性能 */
const PLAIN_SAMPLER = process.env.EXHAUSTIVE_PLAIN_SAMPLER === '1';

export class Scheduler {
  private queue: number[] = [];
  /** 待找「更高分走法」的节点 */
  private winQueue: number[] = [];
  /** 是否已对既有节点做过一次「回溯扫描」 */
  private winScanned = false;
  /** 每个工作项已经抽过的轮数（重启后重置，仅用于换种子） */
  private rounds = new Map<number, number>();
  private lineSeq = 0;
  private batch: number;
  private stats: RunStats = {
    workProcessed: 0,
    lines: 0,
    nodesAdded: 0,
    requests: 0,
    labels: 0,
    workCreated: 0,
    winExpanded: 0,
  };

  constructor(
    private readonly store: RunStore,
    private readonly params: Params,
    private readonly seed: number,
    batch = 1,
    private readonly verbose = false,
  ) {
    this.batch = batch;
  }

  get statsSoFar(): RunStats {
    return { ...this.stats };
  }

  // ---------- 对外 ----------

  run(maxWorkItems = Number.POSITIVE_INFINITY): RunStats {
    this.reconcile();
    if (this.store.edgeCount === 0) this.bootstrap();
    this.ensureRootWork();
    this.scanWinningMoves();

    const queued = new Set<number>(this.queue);
    for (const [node, item] of this.store.work) {
      if (item.status === 'open' && !queued.has(node)) {
        this.queue.push(node);
        queued.add(node);
      }
    }

    let processed = 0;
    const budget = this.params.maxLines ?? 0;
    while (processed < maxWorkItems) {
      // 「更高分走法」不产线，因此不受线数预算限制（否则跑满预算的段就补不了）
      const winNode = this.winQueue.shift();
      if (winNode !== undefined) {
        processed++;
        this.expandWinningMoves(winNode);
        continue;
      }
      if (this.queue.length === 0) break;
      // 全局线数预算：达到后不再产生新线（人工标注/级联仍可继续吸收）
      if (budget > 0 && this.store.lineCount >= budget) break;
      const node = this.queue.shift()!;
      processed++;
      this.processWorkItem(node);
    }
    this.stats.workProcessed += processed;
    this.store.flush();
    return { ...this.stats };
  }

  /** 人工提交标签（优/劣） */
  applyHumanLabel(node: number, v: 1 | 2, by: string): void {
    this.store.emit({ k: 'human', node, v, by, at: new Date().toISOString() });
    this.stats.labels++;
    this.afterLabel(node);
  }

  /** 人工提交「无法评价」→ 该局面废弃 */
  applyUnable(node: number, by: string): void {
    this.store.emit({ k: 'unable', node, by, at: new Date().toISOString() });
    const item = this.store.work.get(node);
    if (item && item.status === 'open') this.emitWork(node, item.anchor, 'dropped');
  }

  /**
   * 对现有全部待标注局面按阈值补做代判（用于阈值调低后清掉本不该提问的局面）。
   * 来源记为 score，confirmed；命中后照常关闭请求并级联。
   */
  autoScorePending(high: number, low: number): { checked: number; decided: number } {
    const nodes: number[] = [];
    for (const [node, st] of this.store.requests) if (st === 'pending') nodes.push(node);
    let checked = 0;
    let decided = 0;
    for (const node of nodes) {
      if (this.store.requests.get(node) !== 'pending') continue; // 可能已被级联关闭
      if (this.store.labelOf(node) !== LABEL_NONE) continue;
      if ((this.store.flags[node]! & FLAG_ABANDONED) !== 0) continue;
      checked++;
      const state = this.store.stateOf(node);
      const verdict = decideByScore(state, high, low);
      if (!verdict.decided || verdict.winnerSeat === null) continue;
      const mover = perspectiveOf(state);
      const label = mover === verdict.winnerSeat ? LABEL_GOOD : LABEL_BAD;
      this.labelNode(node, label, LSTATE_CONFIRMED, LSRC_SCORE, {
        rule: 'auto-score-backfill',
        high,
        low,
      });
      decided++;
    }
    this.store.flush();
    return { checked, decided };
  }

  pendingRequests(): Array<{ node: number; turn: number }> {
    const out: Array<{ node: number; turn: number }> = [];
    for (const [node, st] of this.store.requests) if (st === 'pending') out.push({ node, turn: this.store.turns[node]! });
    return out.sort((a, b) => a.turn - b.turn || a.node - b.node);
  }

  // ---------- bootstrap ----------

  private bootstrap(): void {
    const root = this.store.meta.rootId;
    const rootState = this.store.stateOf(root);
    if (rootState.finished) return;
    const line = this.runLine(root, root, deriveSeed(this.seed, 0));
    this.recordLine(line);
    this.applyOutcome(line);
  }

  /**
   * 保证根局面有一个工作项。
   * 只有「某个子局面被判劣」时才会给根建工作项；而 bootstrap 的那条线若撞上限被标未定义，
   * 就一条标签都不会产生——此时整段会一个工作项都没有，进程空转到底（曾经真实发生过）。
   */
  private ensureRootWork(): void {
    const store = this.store;
    if (store.work.size > 0) return; // 已有任何工作项（open/done）→ 说明 bootstrap 正常产出过结论
    const root = store.meta.rootId;
    const state = store.stateOf(root);
    if (state.finished || state.turn > this.params.N) return;
    this.ensureWorkItem(root, -1);
  }

  /** 还有可处理的工作项吗（供常驻模式判断「本段是否已穷尽」） */
  hasWork(): boolean {
    if (this.queue.length > 0) return true;
    if (this.winQueue.length > 0) return true;
    for (const item of this.store.work.values()) if (item.status === 'open') return true;
    return false;
  }

  // ---------- 工作项 ----------

  private processWorkItem(node: number): void {
    const store = this.store;
    const flags = store.flags[node]!;
    if (flags & FLAG_ABANDONED) {
      this.markDone(node);
      return;
    }
    if (store.labelOf(node) !== LABEL_NONE) {
      this.markDone(node);
      return;
    }
    const item = store.work.get(node);
    if (!item || item.status !== 'open') return;

    const state = store.stateOf(node);
    if (state.finished) {
      this.markDone(node);
      this.requestAnnotation(node);
      return;
    }
    if (state.turn > this.params.N) {
      this.markDone(node);
      this.onUnresolved(node, 'auto-limit');
      return;
    }

    // 锚点 = 所有已判「劣」的子局面中分数最高者（单调上移）
    const anchor = this.anchorOf(node, state);
    store.flags[node] = store.flags[node]! | FLAG_EXPANDED;

    // 每次 run(1) 只处理一轮：抽一批高于锚点的候选；若一个都抽不到，
    // 就从该节点另抽一条新路线继续枚举。工作项保持 open，直到被判定或手动停止。
    // 不再有「抽空判优」：抽样只覆盖抽到的分支，不等于该节点全部枚举完。
    const round = (this.rounds.get(node) ?? 0) + 1;
    this.rounds.set(node, round);
    if (this.verbose) {
      console.log(`[work] node=${node} round=${round} anchor=${anchor.score.toFixed(3)}`);
    }

    const seen = new Set<string>();
    if (anchor.node >= 0) seen.add(store.keyOf(anchor.node));
    const rng = mulberry32(deriveSeed(this.seed, node, round));
    const qualifying: Array<{ hash: Hash128; state: GameState; intents: PlayerIntent[] }> = [];
    let attempts = 0;
    while (qualifying.length < this.params.capPos && attempts < this.params.capDraw) {
      attempts++;
      // 带锚点抽样：超不过锚点的「行动方案」在加点阶段之前就被丢掉（分数对加点是单调的）。
      // EXHAUSTIVE_PLAIN_SAMPLER=1 可切回旧的盲抽，用于 A/B 对比。
      const sample = PLAIN_SAMPLER
        ? randomTurn(state, rng, this.params.maxIntentsPerTurn)
        : randomTurnAbove(state, rng, this.params.maxIntentsPerTurn, anchor.score);
      if (!sample || sample.intents.length === 0) continue;
      const h = hashState(sample.state, this.params.pointsMax);
      const k = hashKey(h);
      if (seen.has(k)) continue;
      seen.add(k);
      const sc = heuristicScore(sample.state, state.currentSeat);
      if (sc <= anchor.score) continue;
      qualifying.push({ hash: h, state: sample.state, intents: sample.intents });
    }

    if (qualifying.length === 0) {
      // 锚点以上抽不到走法 → 另抽一条路线（新种子，从头走一条完整 greedy 线）
      const line = this.runLine(node, node, deriveSeed(this.seed, node, 1_000_000 + round));
      this.recordLine(line);
      this.applyOutcome(line);
      store.clearStateCache();
      return;
    }

    const lineBudget = this.params.maxLines ?? 0;
    for (const cand of qualifying) {
      // 全局线数预算：一批高达 capPos 条线，必须在这层也卡住，否则预算会被单轮冲穿
      if (lineBudget > 0 && store.lineCount >= lineBudget) break;
      const before = store.nodeCount;
      const childId = store.internNode(cand.hash, cand.state.turn, this.batch, node);
      if (store.nodeCount > before) this.stats.nodesAdded += store.nodeCount - before;
      store.addEdge(node, childId, cand.intents);

      if (store.labelOf(childId) !== LABEL_NONE || (store.flags[childId]! & FLAG_ABANDONED) !== 0) {
        this.afterLabel(childId);
      } else {
        const line = this.runLine(node, childId, deriveSeed(this.seed, node, childId));
        this.recordLine(line);
        this.applyOutcome(line);
      }
      if (store.labelOf(node) !== LABEL_NONE || (store.flags[node]! & FLAG_ABANDONED) !== 0) break;
    }
    store.clearStateCache();
  }

  /** 锚点 = 该节点所有已判「劣」的子局面中分数最高者；无则退回工作项记录的 anchor */
  private anchorOf(node: number, state: GameState): { node: number; score: number } {
    const store = this.store;
    const item = store.work.get(node);
    let best = item?.anchor ?? -1;
    let score = best >= 0 ? heuristicScore(store.stateOf(best), state.currentSeat) : Number.NEGATIVE_INFINITY;
    for (const child of store.childrenOf(node)) {
      if (store.labelOf(child) !== LABEL_BAD) continue;
      const sc = heuristicScore(store.stateOf(child), state.currentSeat);
      if (sc > score) {
        best = child;
        score = sc;
      }
    }
    // 还没有任何已输子局面是正常状态（例如新开一段的第一轮）：锚点为空，所有走法都合格
    return { node: best, score };
  }

  // ---------- 线 ----------

  private runLine(from: number, cand: number, seed: number): LineResult {
    const store = this.store;
    const rng = mulberry32(seed);
    const nodes: LineNode[] = [{ id: from, state: store.stateOf(from) }];
    let draws = 0;
    let outcome: Outcome = 'limit';

    for (;;) {
      const s = nodes[nodes.length - 1]!.state;
      if (s.finished) {
        outcome = this.winFor(from, s) ? 'win' : 'loss';
        break;
      }
      // 代判：任意时刻只要 |打分| 超过阈值，视同直接分出胜负
      if (decideByScore(s, this.params.autoJudgeHigh ?? 0.7, this.params.autoJudgeLow ?? -0.3).decided) {
        outcome = 'decided';
        break;
      }
      if (s.turn > this.params.N) {
        outcome = 'limit';
        break;
      }

      let best: { state: GameState; intents: PlayerIntent[]; score: number } | null = null;
      for (let i = 0; i < this.params.K; i++) {
        draws++;
        const sample = randomTurn(s, rng, this.params.maxIntentsPerTurn);
        if (sample.intents.length === 0) continue;
        const sc = heuristicScore(sample.state, s.currentSeat);
        if (!best || sc > best.score) best = { state: sample.state, intents: sample.intents, score: sc };
      }
      if (!best) break;

      const h = hashState(best.state, this.params.pointsMax);
      const before = store.nodeCount;
      const childId = store.internNode(h, best.state.turn, this.batch, nodes[nodes.length - 1]!.id);
      if (store.nodeCount > before) this.stats.nodesAdded += store.nodeCount - before;
      store.addEdge(nodes[nodes.length - 1]!.id, childId, best.intents);
      nodes.push({ id: childId, state: best.state });
    }

    const last = nodes[nodes.length - 1]!;
    const id = `L${this.batch}-${++this.lineSeq}`;
    return {
      id,
      from,
      cand,
      seed,
      end: last.id,
      outcome,
      turn: last.state.turn,
      draws,
      path: nodes.map((n) => n.id),
      nodes,
    };
  }

  /** 线的出发方是否属于胜方 */
  private winFor(from: number, terminal: GameState): boolean {
    const fromSeat = this.store.stateOf(from).currentSeat;
    const team = teamOf(terminal, fromSeat);
    return terminal.winningTeam !== null && team === terminal.winningTeam;
  }

  private recordLine(line: LineResult): void {
    this.stats.lines++;
    this.store.emit({
      k: 'line',
      id: line.id,
      from: line.from,
      cand: line.cand,
      seed: line.seed,
      end: line.end,
      outcome: line.outcome,
      turn: line.turn,
      draws: line.draws,
      path: line.path,
    });
  }

  /**
   * 外部（工作台）写入的标签只在重开时重放到 labels，不会自带级联。
   * 这里对所有已标注节点重跑一次级联：补建缺失的工作项、补推可推导的父标签。
   * 已存在的工作项（work.has）不会被重复创建，因此是幂等的。
   */
  private reconcile(): void {
    const store = this.store;
    for (let id = 0; id < store.nodeCount; id++) {
      if (store.labelOf(id) !== LABEL_NONE) this.cascade(id);
    }
  }

  private applyOutcome(line: LineResult): void {
    const last = line.nodes[line.nodes.length - 1]!;
    const terminal = last.state;
    let winnerSeat: number | null = null;
    let endSource = LSRC_TERMINAL;

    if (terminal.finished) {
      const wt = terminal.winningTeam;
      if (wt === null || wt < 0) return; // 平局 / 无胜方：不产出结论
      winnerSeat = terminal.forces.find((f) => f.exists && f.alive && f.team === wt)?.seat ?? null;
    } else {
      // 到达回合上限且未自然终局：用打分阈值代判（启发式，来源记为 score）
      const verdict = decideByScore(terminal, this.params.autoJudgeHigh ?? 0.7, this.params.autoJudgeLow ?? -0.3);
      if (!verdict.decided || verdict.winnerSeat === null) {
        this.onUnresolved(line.end, terminal.turn > this.params.N ? 'auto-limit' : 'undecided');
        return;
      }
      winnerSeat = verdict.winnerSeat;
      endSource = LSRC_SCORE;
    }
    if (winnerSeat === null) {
      this.onUnresolved(line.end, terminal.turn > this.params.N ? 'auto-limit' : 'undecided');
      return;
    }

    // 起点本身就是已判定局面（含「任意时刻代判」的零长度线）
    if (line.nodes.length === 1) {
      const v = perspectiveOf(terminal) === winnerSeat ? LABEL_GOOD : LABEL_BAD;
      this.labelNode(line.end, v as 1 | 2, LSTATE_CONFIRMED, endSource, { line: line.id });
      return;
    }

    const n = line.nodes.length;
    for (let i = 0; i < n - 1; i++) {
      const parent = line.nodes[i]!;
      const child = line.nodes[i + 1]!;
      const maker = parent.state.currentSeat;
      const v = maker === winnerSeat ? LABEL_GOOD : LABEL_BAD;
      const before = this.store.labelOf(child.id);
      if (before === LABEL_NONE) {
        if (!child.state.finished && perspectiveOf(child.state) !== maker) {
          throw new Error(`标签视角不一致：node ${child.id}`);
        }
        const isEnd = i + 1 === n - 1;
        const st = isEnd ? LSTATE_CONFIRMED : LSTATE_HYPOTHESIS;
        const src = isEnd ? endSource : LSRC_PROP;
        this.labelNode(child.id, v as 1 | 2, st, src, { line: line.id });
      }
      if (v === LABEL_BAD) this.ensureWorkItem(parent.id, child.id);
    }
  }

  // ---------- 标签与级联 ----------

  private labelNode(node: number, v: 1 | 2, st: 1 | 2, src: number, w?: unknown): void {
    // 前 hypothesisSkipTurns 回合只接受确定结论（terminal/score/human），不收递推假设
    if (st === LSTATE_HYPOTHESIS && (this.store.turns[node] ?? 0) <= (this.params.hypothesisSkipTurns ?? 4)) {
      return;
    }
    const before = this.store.labelOf(node);
    const beforeSt = this.store.labelStateOf(node);
    // 已经存在同级或更强的标签时不要重复发事件（reconcile 会对所有已标注节点重跑级联，否则会刷爆 events.jsonl）
    if (before !== LABEL_NONE) {
      const curRank = beforeSt * 10 + (before === LABEL_BAD ? 2 : 1);
      const newRank = st * 10 + (v === LABEL_BAD ? 2 : 1);
      if (newRank <= curRank) return;
    }
    this.store.emit({ k: 'label', node, v, st, src, w });
    this.afterLabel(node);
    // 「找更高分走法」：按 winMovesOn 决定在哪种标签的节点上做
    if ((this.params.winMoves ?? 0) > 0 && v === this.winMovesTriggerLabel()) this.enqueueWinningMoves(node);
  }

  /**
   * 回溯扫描：对「已有枚举结果」里的节点补做，而不只是本次新产生的标签。
   * 条件是标签匹配 + turn ∈ [winMovesFrom, winMovesTo] + 尚未补过（FLAG_WIN_EXPANDED）。
   */
  private scanWinningMoves(): void {
    if (this.winScanned) return;
    this.winScanned = true;
    if ((this.params.winMoves ?? 0) <= 0) return;
    const want = this.winMovesTriggerLabel();
    const from = this.params.winMovesFrom ?? 0;
    const to = this.params.winMovesTo ?? 12;
    let queued = 0;
    for (let id = 0; id < this.store.nodeCount; id++) {
      if (this.store.labelOf(id) !== want) continue;
      const t = this.store.turns[id]!;
      if (t < from || t > to) continue;
      if (this.store.flags[id]! & FLAG_WIN_EXPANDED) continue;
      this.winQueue.push(id);
      queued++;
    }
    if (queued > 0 && this.verbose) {
      console.log(`[win] 回溯扫描入队 ${queued} 个节点（turn ${from}…${to}）`);
    }
  }

  /** winMovesOn='bad' → 在标「劣」的节点上做（数据视角：刚走完的一方输 = 行动方占优） */
  private winMovesTriggerLabel(): number {
    return (this.params.winMovesOn ?? 'bad') === 'good' ? LABEL_GOOD : LABEL_BAD;
  }

  /** 把节点排进队列（每个节点只补一次，靠 FLAG_WIN_EXPANDED 去重） */
  private enqueueWinningMoves(node: number): void {
    if (this.store.flags[node]! & FLAG_WIN_EXPANDED) return;
    if (this.store.flags[node]! & FLAG_ABANDONED) return;
    this.winQueue.push(node);
  }

  /**
   * 找「更高分走法」：以节点自身打分为底线（`winMovesBar='parent'`，默认），
   * 抽样出行动方回合末打分超过该底线的多种走法，落成子局面并连边；
   * 其中分数同时超过 autoJudgeHigh 的子局面才标「优」（不伪造标签，其余只建边）。
   */
  private expandWinningMoves(node: number): void {
    const store = this.store;
    if (store.flags[node]! & FLAG_WIN_EXPANDED) return;
    const cap = this.params.winMoves ?? 0;
    const state = store.stateOf(node);
    let added = 0;
    const from = this.params.winMovesFrom ?? 0;
    const to = this.params.winMovesTo ?? 12;
    const budget = this.params.winMovesBudget ?? 0;
    const inRange = !state.finished && state.turn >= from && state.turn <= to;
    const headroom = budget > 0 ? budget - (this.stats.winExpanded ?? 0) : Number.POSITIVE_INFINITY;
    if (inRange && cap > 0 && headroom > 0) {
      const seat = state.currentSeat;
      const high = this.params.autoJudgeHigh ?? 0.4;
      // 底线：默认用该节点「行动方视角」的当前打分；high 模式用 0.4
      const bar =
        (this.params.winMovesBar ?? 'parent') === 'high' ? high : heuristicScore(state, seat);
      const limit = Math.min(cap, headroom);
      const rng = mulberry32(deriveSeed(this.seed, node, 0x7715));
      const seen = new Set<string>();
      for (let i = 0; i < (this.params.winMovesSamples ?? 64) && added < limit; i++) {
        const sample = randomTurnAbove(state, rng, this.params.maxIntentsPerTurn, bar);
        if (!sample) continue;
        const h = hashState(sample.state, this.params.pointsMax);
        const k = hashKey(h);
        if (seen.has(k)) continue;
        seen.add(k);
        const childId = store.internNode(h, sample.state.turn, this.batch, node);
        store.addEdge(node, childId, sample.intents);
        added++;
        if (store.labelOf(childId) !== LABEL_NONE) continue;
        if (store.flags[childId]! & FLAG_ABANDONED) continue;
        // 只有分数同时过「优」线的子局面才打标；其余保留为未定的分枝（边已记录）
        if (heuristicScore(sample.state, seat) > high) {
          this.labelNode(childId, LABEL_GOOD, LSTATE_CONFIRMED, LSRC_SCORE, {
            rule: 'higher-score-move',
            bar,
            high,
            seat,
          });
        }
      }
      store.clearStateCache();
    }
    store.emit({ k: 'win', node, added, batch: this.batch });
    this.stats.winExpanded = (this.stats.winExpanded ?? 0) + added;
  }

  private afterLabel(node: number): void {
    this.stats.labels++;
    if (this.store.labelOf(node) !== LABEL_NONE) {
      const item = this.store.work.get(node);
      if (item && item.status === 'open') this.emitWork(node, item.anchor, 'dropped');
      // 该局面已有结论 → 关闭工作台上仍挂着的标注请求
      if (this.store.requests.get(node) === 'pending') {
        this.store.emit({ k: 'close', node, reason: 'other', at: new Date().toISOString() });
      }
    }
    this.cascade(node);
  }


  private cascade(node: number): void {
    const lab = this.store.labelOf(node);
    if (lab === LABEL_NONE) return;
    const st = this.store.labelStateOf(node) as 1 | 2;
    for (const parent of this.store.parentsOf(node)) {
      if (lab === LABEL_GOOD) {
        // 存在优子局面 ⇒ 父局面劣
        this.labelNode(parent, LABEL_BAD, st, LSRC_PROP, { from: node });
      } else {
        // 劣子局面：为父建工作项（父局面是否判优需等全部分支枚举完，不在抽样阶段下结论）
        this.ensureWorkItem(parent, node);
      }
    }
  }

  private ensureWorkItem(node: number, anchor: number): void {
    const store = this.store;
    if (store.work.has(node)) return;
    if (store.labelOf(node) !== LABEL_NONE) return;
    if (store.flags[node]! & FLAG_ABANDONED) return;
    this.emitWork(node, anchor, 'open');
    this.queue.push(node);
    this.stats.workCreated++;
  }

  private emitWork(node: number, anchor: number, status: 'open' | 'done' | 'dropped'): void {
    this.store.emit({ k: 'work', node, anchor, status, batch: this.batch });
  }

  private markDone(node: number, rounds?: number): void {
    const item = this.store.work.get(node);
    if (!item || item.status !== 'open') return;
    this.store.emit({ k: 'work', node, anchor: item.anchor, status: 'done', batch: this.batch, ...(rounds === undefined ? {} : { rounds }) });
  }

  // ---------- 标注请求 ----------

  /**
   * 线走到回合上限仍未判定：按 onLimit 策略处理。
   * abandon（默认）：该局面标「未定义」（= unable，永久废弃），这条路径放弃；
   * request：下发人工标注请求。
   */
  private onUnresolved(node: number, by: string): void {
    if ((this.params.onLimit ?? 'abandon') === 'abandon') {
      this.applyUnable(node, by);
      return;
    }
    this.requestAnnotation(node);
  }

  private requestAnnotation(node: number): void {
    const store = this.store;
    if (store.flags[node]! & FLAG_ABANDONED) return;
    if (store.labelOf(node) !== LABEL_NONE) return; // 已判定（含优）→ 永不再问
    if (store.requests.get(node) === 'pending') return;
    if (store.requests.get(node) === 'closed') return;
    const state = store.stateOf(node);
    const proj = encodeCanonical(state, this.params.pointsMax).toString('base64');
    store.emit({ k: 'req', node, turn: state.turn, state: proj, at: new Date().toISOString() });
    this.stats.requests++;
  }
}
