// w2.ts — W2 判定器入口（可靠正例 / unknown）
//
// 流程：
//   1) W1 快判；
//   2) 构造式 A 候选（pass / 打据点 / 占空城 / 贴脸 / 加点），每个候选先跑便宜 D 反驳，
//      只有便宜检查没反驳时才跑完整 D 反驳；
//   3) 若仍无正例，在剩余时间预算内跑 A 的 beam fallback（默认总预算 50ms）。
import type { GameState } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import { w1Check, w1Exact } from '../w1.js';
import type { ACandidate, DRefutation, W2Result, W2Witness } from './types.js';
import { generateACandidates, DEFAULT_A_OPTIONS, type AGenOptions } from './a-gen.js';
import { dRefute, DEFAULT_D_OPTIONS, type DRefuteOptions } from './d-refute.js';
import { runBeam, DEFAULT_BEAM_OPTIONS, type BeamOptions } from './beam.js';
import { finishTurn } from './turn-ops.js';
import { forceOf } from './util.js';

export interface W2Options {
  a?: Partial<AGenOptions>;
  d?: Partial<DRefuteOptions>;
  /** 单次判定总预算（ms），默认 50 */
  maxMs?: number;
  /** beam fallback；false = 关闭 */
  beam?: Partial<BeamOptions> | false;
}

function findDefenderSeat(state: GameState, attackerSeat: number): number | null {
  const a = forceOf(state, attackerSeat);
  if (!a) return null;
  const enemies = state.forces.filter((f) => f.exists && f.alive && f.team !== a.team);
  if (enemies.length !== 1) return null;
  return enemies[0]!.seat;
}

function w1Witness(state: GameState, attackerSeat: number): W2Witness | null {
  const ex = w1Exact(state, attackerSeat, { turnStart: false, maxNodes: 10_000 });
  if (!ex.w1) return null;
  let cur = state;
  for (const it of ex.line) {
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat: attackerSeat }, intent: it });
    if (!r.ok) return null;
    cur = r.state;
  }
  if (!cur.finished) {
    const ended = finishTurn(cur, attackerSeat);
    if (!ended) return null;
    cur = ended;
  }
  return {
    attackerSeat,
    intents: ex.line,
    points: [],
    postA: {
      turn: cur.turn,
      currentSeat: cur.currentSeat,
      phase: cur.phase,
      dStrongholds: [],
    },
  };
}

function witnessFromCandidate(candidate: ACandidate, attackerSeat: number): W2Witness {
  return {
    attackerSeat,
    intents: candidate.intents,
    points: candidate.points,
    postA: {
      turn: candidate.state.turn,
      currentSeat: candidate.state.currentSeat,
      phase: candidate.state.phase,
      dStrongholds: [],
    },
  };
}

type CandidateStatus = 'true' | 'refuted' | 'unknown';

interface CandidateCheck {
  status: CandidateStatus;
  refutation?: DRefutation;
}

/**
 * W2 判定：
 *   - true：找到一个 A 回合，D 的反驳搜索在模型内穷尽且未找到反驳；
 *   - unknown：没有正例 / 预算不足 / 多敌方势力等不支持情形；
 *   - false：当前不会返回（A 候选空间未穷尽）。
 */
export function w2Check(state: GameState, attackerSeat?: number, options: W2Options = {}): W2Result {
  const started = Date.now();
  const maxMs = options.maxMs ?? 50;
  const seat = attackerSeat ?? state.currentSeat;
  const stats = {
    aCandidates: 0,
    dPlans: 0,
    dNodes: 0,
    elapsedMs: 0,
    beamNodes: 0,
    beamCandidates: 0,
    beamMs: 0,
    beamTimedOut: false,
  };
  const base = (verdict: W2Result['verdict'], extra: Partial<W2Result> = {}): W2Result => {
    stats.elapsedMs = Date.now() - started;
    return {
      verdict,
      attackerSeat: seat,
      defenderSeat: extra.defenderSeat ?? null,
      ...extra,
      stats,
    };
  };

  if (state.finished) {
    return base('unknown', { reason: '局面已终局' });
  }

  const defenderSeat = findDefenderSeat(state, seat);
  if (defenderSeat === null) {
    return base('unknown', { reason: '只支持 1v1（恰好一个存活敌方势力）' });
  }

  // W1 子集
  const now = w1Check(state, seat);
  if (now.w1) {
    const w = w1Witness(state, seat);
    return base('true', {
      defenderSeat,
      mode: 'w1',
      witness: w ?? undefined,
      reason: 'W1：当前回合直接杀',
    });
  }

  const aOpts: AGenOptions = { ...DEFAULT_A_OPTIONS, ...(options.a ?? {}) };
  const dOpts: DRefuteOptions = { ...DEFAULT_D_OPTIONS, ...(options.d ?? {}) };
  const cheapOpts: DRefuteOptions = {
    ...dOpts,
    maxPlants: 0,
    maxKillTargets: 0,
    maxPlantAfterKill: 0,
    maxComboDepth: 0,
  };

  const checkCandidate = (candidate: ACandidate): CandidateCheck => {
    if (candidate.state.finished) {
      const f = forceOf(candidate.state, seat);
      if (candidate.state.winningTeam === (f?.team ?? -999)) return { status: 'true' };
      return {
        status: 'refuted',
        refutation: { kind: 'counter-kill', detail: 'A 回合后 A 已被清除' },
      };
    }
    // 便宜检查：点数 / 反杀 / 不可杀空城；通过后再跑完整反驳
    const cheap = dRefute(candidate.state, seat, defenderSeat, cheapOpts);
    stats.dPlans += cheap.plans;
    if (cheap.refutation) return { status: 'refuted', refutation: cheap.refutation };
    if (cheap.budgetExceeded) return { status: 'unknown' };

    const full = dRefute(candidate.state, seat, defenderSeat, dOpts);
    stats.dPlans += full.plans;
    if (full.refutation) return { status: 'refuted', refutation: full.refutation };
    if (full.budgetExceeded) return { status: 'unknown' };
    return { status: 'true' };
  };

  // ---------- 1. 构造式候选 ----------
  const candidates = generateACandidates(state, seat, defenderSeat, aOpts);
  stats.aCandidates = candidates.length;
  const refutations: DRefutation[] = [];
  let anyBudget = false;

  for (const candidate of candidates) {
    if (Date.now() - started >= maxMs) {
      anyBudget = true;
      break;
    }
    const chk = checkCandidate(candidate);
    if (chk.status === 'true') {
      return base('true', {
        defenderSeat,
        mode: 'w2',
        witness: witnessFromCandidate(candidate, seat),
        reason: `D 反驳搜索未找到反驳（${candidate.label}）`,
      });
    }
    if (chk.status === 'unknown') {
      anyBudget = true;
      continue;
    }
    if (chk.refutation) {
      refutations.push({ ...chk.refutation, detail: `[${candidate.label}] ${chk.refutation.detail}` });
    }
  }

  // ---------- 2. beam fallback ----------
  const remaining = maxMs - (Date.now() - started);
  if (options.beam !== false && remaining > 0) {
    const beamOpts: BeamOptions = {
      ...DEFAULT_BEAM_OPTIONS,
      ...(options.beam ?? {}),
      maxMs: remaining,
    };
    const br = runBeam(
      state,
      seat,
      defenderSeat,
      (candidate) => {
        stats.aCandidates++;
        const chk = checkCandidate(candidate);
        if (chk.status === 'true') return 'true';
        if (chk.status === 'unknown') return 'unknown';
        if (chk.refutation) {
          refutations.push({ ...chk.refutation, detail: `[${candidate.label}] ${chk.refutation.detail}` });
        }
        return 'refuted';
      },
      beamOpts,
    );
    stats.beamNodes = br.nodes;
    stats.beamCandidates = br.candidates;
    stats.beamMs = br.elapsedMs;
    stats.beamTimedOut = br.timedOut;
    if (br.winner) {
      return base('true', {
        defenderSeat,
        mode: 'w2',
        witness: witnessFromCandidate(br.winner, seat),
        reason: `D 反驳搜索未找到反驳（${br.winner.label}）`,
      });
    }
    if (br.timedOut) anyBudget = true;
  }

  return base('unknown', {
    defenderSeat,
    refutations,
    reason: anyBudget
      ? '预算内未找到正例（构造候选/beam 被反驳或未跑完）'
      : '全部候选都被 D 反驳（A 候选空间未穷尽，不能标 false）',
  });
}

export { generateACandidates, dRefute, runBeam };
