import { api } from './client';
import type { GameStartMsg, GameLogResult, GameResultData } from '@dl/shared';

/** 对局初始数据（刷新重连/中途观战恢复 boardState 用；与 GAME_START 同构） */
export function fetchGameMeta(gameId: string): Promise<Omit<GameStartMsg, 'type'>> {
  return api<Omit<GameStartMsg, 'type'>>(`/api/game/${gameId}/meta`);
}

/** 对局日志（BM7a 回放）：GAME_START 首行 + 对局流分页；start=null 表示旧对局不可回放 */
export function fetchGameLog(gameId: string, after = 0, limit = 500): Promise<GameLogResult> {
  return api<GameLogResult>(`/api/game/${gameId}/log?after=${after}&limit=${limit}`);
}

/** 对局结算结果（结算页：玩家名 + 全员积分变动） */
export function fetchGameResult(gameId: string): Promise<GameResultData> {
  return api<GameResultData>(`/api/game/${gameId}/result`);
}
