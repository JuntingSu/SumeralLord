// jsonlog.ts — v1 兼容 JSONL 对局日志写入（与 train/v1/lib/driver.ts 落盘格式逐字段一致）
//
// 用途：PPO 自对弈 / 评估对局 → 可回放 JSONL（读取端 = env/env.ts parseLogText，
// 可直接用于回放审查、il-extract 重新提取 IL 数据（数据自举）、v3 人工标注等）。
// 布局：首行 GAME_START + 每拍（仅被接受意图）INTENT_BROADCAST + 末行 GAME_OVER。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GameState, MapFullData, PlayerIntent, RoomTimeSettings, SeatAssignment } from '@dl/shared';

export interface AppliedIntent {
  intent: PlayerIntent;
  fromSeat: number;
}

/** 生成一局的完整日志行（不含收尾换行） */
export function buildGameLog(
  map: MapFullData,
  gameId: string,
  seed: string,
  timeSettings: RoomTimeSettings,
  seatAssignments: SeatAssignment[],
  intents: AppliedIntent[],
  finalState: GameState,
): string[] {
  const lines: string[] = [];
  lines.push(
    JSON.stringify({
      type: 'GAME_START',
      roomId: 'train',
      gameId,
      map,
      seatAssignments,
      spawnAssignments: map.player_list.map((p) => ({
        seat: p.seat,
        spawnIndex: map.battlefield.findIndex((bf) => bf[0] === 1 && bf[1] === p.seat),
      })),
      seed,
      timeSettings,
      reducerVersion: 'train-1',
    }),
  );
  let eventId = 0;
  for (const { intent, fromSeat } of intents) {
    eventId += 1;
    lines.push(
      JSON.stringify({
        type: 'INTENT_BROADCAST',
        from: String(seatAssignments.find((s) => s.seat === fromSeat)?.playerId ?? ''),
        fromSeat,
        intent,
        eventId,
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: 'GAME_OVER',
      gameId,
      winners: finalState.finished ? (finalState.winners ?? []) : [],
      winningTeam: finalState.winningTeam ?? -1,
      forces: seatAssignments.map((sa) => {
        const f = finalState.forces.find((x) => x.seat === sa.seat);
        return { seat: sa.seat, playerId: String(f?.playerId ?? ''), isAI: f?.isAI ?? false, cleared: !f?.alive };
      }),
      refId: 'end',
    }),
  );
  return lines;
}

/** 写一局日志到 <outDir>/logs/game-000000.jsonl */
export function writeGameJsonLog(
  outDir: string,
  gameNo: number,
  map: MapFullData,
  gameId: string,
  seed: string,
  timeSettings: RoomTimeSettings,
  seatAssignments: SeatAssignment[],
  intents: AppliedIntent[],
  finalState: GameState,
): string {
  const logsDir = path.join(outDir, 'logs');
  mkdirSync(logsDir, { recursive: true });
  const file = path.join(logsDir, `game-${String(gameNo).padStart(6, '0')}.jsonl`);
  const lines = buildGameLog(map, gameId, seed, timeSettings, seatAssignments, intents, finalState);
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}
