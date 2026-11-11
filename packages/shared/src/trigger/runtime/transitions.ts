// 事件链阶段/回合转换提取（P3 内部模块；P8 前不进入包根导出）。
import type { GameEvent, Phase } from '../../game/types.js';
import type { WorldTransitionV4 } from '../model.js';

export interface TransitionCursor {
  turn: number;
  seat: number;
  phase: Phase;
}

export interface TransitionScan {
  transitions: WorldTransitionV4[];
  nextIndex: number;
  turnSeqDelta: number;
  cursor: TransitionCursor;
}

/**
 * 从 chain[startIndex] 起提取转换。
 * SWITCH_PHASE 产生 PHASE_END + PHASE_START；END_TURN 产生 TURN_CHANGE，
 * 全局 turn 增加时额外产生 TURN_START。
 */
export function collectTransitions(
  chain: GameEvent[],
  startIndex: number,
  initial: TransitionCursor,
): TransitionScan {
  let turn = initial.turn;
  let seat = initial.seat;
  let phase = initial.phase;
  let turnSeqDelta = 0;
  const transitions: WorldTransitionV4[] = [];

  for (let index = startIndex; index < chain.length; index += 1) {
    const event = chain[index];
    if (event.kind === 'SWITCH_PHASE') {
      transitions.push({ kind: 'PHASE_END', seat: event.seat, phase: event.from, turn, eventIndex: index });
      transitions.push({ kind: 'PHASE_START', seat: event.seat, phase: event.to, turn, eventIndex: index });
      seat = event.seat;
      phase = event.to;
    } else if (event.kind === 'END_TURN') {
      const previousTurn = turn;
      turn = event.turn;
      seat = event.toSeat;
      phase = 'PREPARE';
      turnSeqDelta += 1;
      transitions.push({ kind: 'TURN_CHANGE', seat: event.toSeat, phase, turn, eventIndex: index });
      if (turn !== previousTurn) {
        transitions.push({ kind: 'TURN_START', seat: event.toSeat, phase, turn, eventIndex: index });
      }
    }
  }

  return { transitions, nextIndex: chain.length, turnSeqDelta, cursor: { turn, seat, phase } };
}
