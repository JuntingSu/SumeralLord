// policy.ts — W2 叫杀策略：候选 ranker 权重 + policy-guided beam + dRefute 验证
//
// 模型输入 = [global 状态特征(排序键) , 26 维动作特征]；输出候选 logit。
// 规划：每层用 policy 给候选排序，展开 topK；对 top 节点尝试“立即结束 ACTION + 加点”，
// 用 dRefute 验证。找到无反驳的回合即成功。
import fs from 'node:fs';
import { hexDistance, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import { childActions } from './beam.js';
import { dRefute } from './d-refute.js';
import { w2Check } from './w2.js';
import { extractW2Features } from './features.js';
import { allocateAPoints } from './points.js';
import type { ACandidate, PointAlloc } from './types.js';
import { applyIntentOk, applyPoints, ensureAddPoint, finishTurn } from './turn-ops.js';
import {
  attackPowerOfSoldier,
  canActNow,
  canAttackNextTurn,
  emptyCities,
  enemyStrongholds,
  geoOf,
} from './util.js';

export const ACTION_FEATURE_KEYS = [
  'type',
  'from',
  'to',
  'fromTerrain',
  'toTerrain',
  'soldierStrength',
  'soldierLinked',
  'soldierMovement',
  'targetExists',
  'targetStrength',
  'targetLinked',
  'targetIsStronghold',
  'targetOwnerIsD',
  'fromIsDAdjacent',
  'toIsDAdjacent',
  'toIsStronghold',
  'fromIsStronghold',
  'distDFrom',
  'distDTo',
  'distEmptyTo',
  'adjPowerATo',
  'adjPowerDTo',
  'killPowerAtTarget',
  'targetMargin',
  'neighborDCountTo',
  'isStop',
];

export interface PolicyModel {
  globalKeys: string[];
  actionKeys: string[];
  mean: number[];
  std: number[];
  layers: Array<{ w: number[][]; b: number[] }>;
}

export interface LevelCtx {
  geo: ReturnType<typeof geoOf>;
  dCities: number[];
  emptySet: Set<number>;
  nearestD: number[];
  nearestEmpty: number[];
  adjD: boolean[];
  neighborDCount: number[];
  adjPowerA: number[];
  adjPowerD: number[];
}

export function loadPolicyModel(path: string): PolicyModel {
  return JSON.parse(fs.readFileSync(path, 'utf8')) as PolicyModel;
}

export function buildLevelCtx(state: GameState, seat: number, dSeat: number): LevelCtx {
  const geo = geoOf(state);
  const dCities = enemyStrongholds(state, seat);
  const empties = emptyCities(state);
  const emptySet = new Set(empties);
  const n = state.tiles.length;
  const nearestD = new Array<number>(n).fill(99);
  const nearestEmpty = new Array<number>(n).fill(99);
  const adjD = new Array<boolean>(n).fill(false);
  const neighborDCount = new Array<number>(n).fill(0);
  const adjPowerA = new Array<number>(n).fill(0);
  const adjPowerD = new Array<number>(n).fill(0);
  const dSet = new Set(dCities);

  for (let i = 0; i < n; i++) {
    for (const c of dCities) {
      const d = hexDistance(i, c, geo);
      if (d < nearestD[i]!) nearestD[i] = d;
      if (d === 1) adjD[i] = true;
    }
    for (const e of empties) {
      const d = hexDistance(i, e, geo);
      if (d < nearestEmpty[i]!) nearestEmpty[i] = d;
    }
    for (const nb of neighborsOf(i, geo)) {
      if (dSet.has(nb)) neighborDCount[i]! += 1;
      const s = state.tiles[nb].soldier;
      if (!s) continue;
      if (s.owner === seat && canAttackNextTurn(s)) adjPowerA[i]! += attackPowerOfSoldier(s);
      if (s.owner === dSeat && canAttackNextTurn(s)) adjPowerD[i]! += attackPowerOfSoldier(s);
    }
  }
  return { geo, dCities, emptySet, nearestD, nearestEmpty, adjD, neighborDCount, adjPowerA, adjPowerD };
}

export function actionFeatures(
  state: GameState,
  seat: number,
  dSeat: number,
  intent: PlayerIntent,
  ctx: LevelCtx,
): number[] {
  const isStop = intent.intentType === 'SWITCH_PHASE';
  const isMove = intent.intentType === 'MOVE';
  const isAttack = intent.intentType === 'ATTACK';
  const from = isMove || isAttack ? intent.from : -1;
  const to = isMove || isAttack ? intent.to : -1;
  const fromTile = from >= 0 ? state.tiles[from]! : null;
  const toTile = to >= 0 ? state.tiles[to]! : null;
  const soldier = fromTile?.soldier ?? null;
  const target = toTile?.soldier ?? null;
  const terrainOf = (t: number) => (t < 0 || !state.tiles[t] ? 0 : state.tiles[t]!.terrain);
  const distOf = (arr: number[], t: number) => (t < 0 ? 9 : Math.min(8, arr[t]!));
  const targetIsD = !!target && target.owner === dSeat;

  let killPower = 0;
  if (isAttack && toTile && target) {
    for (const nb of neighborsOf(to, ctx.geo)) {
      const s = state.tiles[nb].soldier;
      if (s && s.owner === seat && canActNow(s)) killPower += attackPowerOfSoldier(s);
    }
  }
  const targetMargin = target && targetIsD && toTile ? (killPower - target.strength) / 20 : 0;

  return [
    isStop ? 2 : isAttack ? 1 : 0,
    from >= 0 ? from / 81 : 0,
    to >= 0 ? to / 81 : 0,
    terrainOf(from) / 5,
    terrainOf(to) / 5,
    (soldier?.strength ?? 0) / 20,
    soldier?.isLinked ? 1 : 0,
    soldier?.hasMovement ? 1 : 0,
    target ? 1 : 0,
    (target?.strength ?? 0) / 20,
    target?.isLinked ? 1 : 0,
    toTile && targetIsD ? 1 : 0,
    targetIsD ? 1 : 0,
    from >= 0 && ctx.adjD[from] ? 1 : 0,
    to >= 0 && ctx.adjD[to] ? 1 : 0,
    toTile && isStrongholdTerrain(toTile.terrain) ? 1 : 0,
    fromTile && isStrongholdTerrain(fromTile.terrain) ? 1 : 0,
    distOf(ctx.nearestD, from) / 9,
    distOf(ctx.nearestD, to) / 9,
    distOf(ctx.nearestEmpty, to) / 9,
    to >= 0 ? ctx.adjPowerA[to]! / 20 : 0,
    to >= 0 ? ctx.adjPowerD[to]! / 20 : 0,
    killPower / 20,
    targetMargin,
    to >= 0 ? ctx.neighborDCount[to]! / 6 : 0,
    isStop ? 1 : 0,
  ];
}

export function intentKey(it: PlayerIntent): string {
  switch (it.intentType) {
    case 'MOVE':
      return `M|${it.from}|${it.to}`;
    case 'ATTACK':
      return `A|${it.from}|${it.to}`;
    case 'ADD_POINT':
      return `P|${it.coordinate}|${it.amount}`;
    case 'SWITCH_PHASE':
      return 'S';
    case 'SURRENDER':
      return 'Q';
  }
}

export function makeCandidates(
  state: GameState,
  seat: number,
  dSeat: number,
  ctx: LevelCtx,
): Array<{ intent: PlayerIntent; key: string; f: number[] }> {
  const intents = [...childActions(state, seat), { intentType: 'SWITCH_PHASE' as const }];
  const out: Array<{ intent: PlayerIntent; key: string; f: number[] }> = [];
  const seen = new Set<string>();
  for (const intent of intents) {
    const key = intentKey(intent);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ intent, key, f: actionFeatures(state, seat, dSeat, intent, ctx) });
  }
  return out;
}

function forward(model: PolicyModel, x: number[]): number {
  let h = x;
  for (let li = 0; li < model.layers.length; li++) {
    const layer = model.layers[li]!;
    const out = new Array<number>(layer.b.length).fill(0);
    for (let i = 0; i < layer.b.length; i++) {
      let z = layer.b[i]!;
      const row = layer.w[i]!;
      for (let j = 0; j < h.length; j++) z += row[j]! * h[j]!;
      out[i] = li === model.layers.length - 1 ? z : Math.max(0, z);
    }
    h = out;
  }
  return h[0] ?? 0;
}

export function scoreCandidates(
  state: GameState,
  seat: number,
  dSeat: number,
  model: PolicyModel,
): Array<{ intent: PlayerIntent; key: string; score: number }> {
  const ctx = buildLevelCtx(state, seat, dSeat);
  const feats = extractW2Features(state, seat, dSeat);
  const global = model.globalKeys.map((k) => feats[k] ?? 0);
  const cands = makeCandidates(state, seat, dSeat, ctx);
  const out: Array<{ intent: PlayerIntent; key: string; score: number }> = [];
  for (const c of cands) {
    const raw = [...global, ...c.f];
    const x = raw.map((v, i) => {
      const mu = model.mean[i] ?? 0;
      const sd = model.std[i] || 1;
      const base = Number.isFinite(v) ? v : 0;
      const z = (base - mu) / sd;
      return Math.max(-20, Math.min(20, z));
    });
    out.push({ intent: c.intent, key: c.key, score: forward(model, x) });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export interface PolicyPlanOptions {
  beamWidth: number;
  maxSteps: number;
  maxMs: number;
  /** 每个节点按 policy 展开几个动作 */
  expandPerNode: number;
  /** 每层评估多少个节点“立即结束” */
  evalPerDepth: number;
  /** dRefute 的额外预算参数 */
  dOptions?: Record<string, unknown>;
}

export const DEFAULT_POLICY_PLAN: PolicyPlanOptions = {
  beamWidth: 6,
  maxSteps: 10,
  maxMs: 500,
  expandPerNode: 3,
  evalPerDepth: 2,
};

interface PlanNode {
  state: GameState;
  intents: PlayerIntent[];
  depth: number;
  score: number;
}

function tryEndTurn(
  node: PlanNode,
  seat: number,
  dSeat: number,
): { candidate: ACandidate; success: boolean } | null {
  const add = ensureAddPoint(node.state, seat);
  if (!add) return null;
  for (const mode of ['defense-first', 'offense-first'] as const) {
    const points: PointAlloc[] = allocateAPoints(add, seat, dSeat, mode);
    const after = applyPoints(add, seat, points);
    if (!after) continue;
    const finished = finishTurn(after, seat);
    if (!finished) continue;
    if (finished.finished) {
      const f = finished.forces.find((x) => x.seat === seat);
      if (finished.winningTeam === (f?.team ?? -999)) return { candidate: { intents: node.intents, points, state: finished, label: 'policy' }, success: true };
      continue;
    }
    const ref = dRefute(finished, seat, dSeat);
    if (!ref.refutation && !ref.budgetExceeded) {
      return { candidate: { intents: node.intents, points, state: finished, label: 'policy' }, success: true };
    }
  }
  return null;
}

export interface SolveResult extends PolicyPlanResult {
  source: 'policy' | 'search' | 'none';
}

/** 混合求解：先跑策略；失败则回退到手工 W2 beam。 */
export function solveW2(
  state: GameState,
  seat: number,
  dSeat: number,
  model: PolicyModel,
  options: Partial<PolicyPlanOptions> & { searchMs?: number } = {},
): SolveResult {
  const p = planWithPolicy(state, seat, dSeat, model, options);
  if (p.success) return { ...p, source: 'policy' };
  const h = w2Check(state, seat, { maxMs: options.searchMs ?? 200 });
  if (h.verdict === 'true' && h.witness) {
    return {
      success: true,
      intents: h.witness.intents,
      points: h.witness.points,
      nodes: p.nodes,
      elapsedMs: p.elapsedMs + h.stats.elapsedMs,
      source: 'search',
    };
  }
  return { ...p, success: false, source: 'none' };
}

export interface PolicyPlanResult {
  success: boolean;
  intents: PlayerIntent[];
  points: PointAlloc[];
  nodes: number;
  elapsedMs: number;
}

export function planWithPolicy(
  state: GameState,
  seat: number,
  dSeat: number,
  model: PolicyModel,
  options: Partial<PolicyPlanOptions> = {},
): PolicyPlanResult {
  const opts: PolicyPlanOptions = { ...DEFAULT_POLICY_PLAN, ...options };
  const started = Date.now();
  const deadline = started + opts.maxMs;
  let nodes = 0;
  let beam: PlanNode[] = [{ state, intents: [], depth: 0, score: 0 }];
  const seen = new Set<string>();

  for (let depth = 0; depth <= opts.maxSteps; depth++) {
    if (Date.now() >= deadline) break;
    // 评估 top 节点立即结束
    for (let i = 0; i < Math.min(opts.evalPerDepth, beam.length); i++) {
      const hit = tryEndTurn(beam[i]!, seat, dSeat);
      if (hit?.success) {
        return { success: true, intents: hit.candidate.intents, points: hit.candidate.points, nodes, elapsedMs: Date.now() - started };
      }
    }
    if (depth === opts.maxSteps) break;

    const children: PlanNode[] = [];
    for (const node of beam) {
      if (Date.now() >= deadline) break;
      if (node.state.currentSeat !== seat || node.state.phase !== 'ACTION') continue;
      const scored = scoreCandidates(node.state, seat, dSeat, model);
      const nonStop = scored.filter((s) => s.intent.intentType !== 'SWITCH_PHASE').slice(0, opts.expandPerNode);
      for (const s of nonStop) {
        const next = applyIntentOk(node.state, seat, s.intent);
        if (!next) continue;
        nodes++;
        if (next.currentSeat !== seat || next.phase !== 'ACTION') continue;
        const key = `${next.currentSeat}|${next.phase}|${next.turn}|${JSON.stringify(next.tiles.map((t) => t.soldier && [t.soldier.owner, t.soldier.strength, t.soldier.isLinked, t.soldier.hasMovement]))}`;
        if (seen.has(key)) continue;
        seen.add(key);
        children.push({ state: next, intents: [...node.intents, s.intent], depth: depth + 1, score: s.score });
      }
    }
    if (children.length === 0) break;
    children.sort((a, b) => b.score - a.score);
    beam = children.slice(0, opts.beamWidth);
  }

  return { success: false, intents: [], points: [], nodes, elapsedMs: Date.now() - started };
}
