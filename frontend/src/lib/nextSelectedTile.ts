// 对局页共用的本地意图模拟：MOVE/ATTACK 提交后自动续选落点。
// 纯函数，不依赖 React；判定条件必须与 reducer 保持一致，否则会选中不可行动的兵。
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';

/**
 * MOVE/ATTACK 成功后返回落点地块（可继续选中），否则 null。
 * 与 reducer 判定对齐：落点必须是本回合势力的兵、仍有移动力、且不是 1 兵力连兵。
 */
export function nextSelectedTile(board: GameState, intent: PlayerIntent): number | null {
  if (intent.intentType !== 'MOVE' && intent.intentType !== 'ATTACK') return null;
  const r = applyIntent(board, { actor: { kind: 'PLAYER', seat: board.currentSeat }, intent });
  if (!r.ok) return null;
  const s = r.state.tiles[intent.to].soldier;
  if (!s || s.owner !== board.currentSeat) return null;
  if (!s.hasMovement) return null;
  if (s.isLinked && s.strength === 1) return null;
  return intent.to;
}
