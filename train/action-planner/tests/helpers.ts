import type { MapFullData } from '@dl/shared';

export function makeTestMap(rows = 5, cols = 5): MapFullData {
  const battlefield: [number, number, number][] = [];
  for (let i = 0; i < rows * cols; i++) battlefield.push([0, 128, 0]);
  const idx = (row: number, column: number) => row * cols + column;
  battlefield[idx(0, 0)] = [1, 1, 3];
  battlefield[idx(rows - 1, cols - 1)] = [1, 2, 4];
  return {
    id: 'action-planner-test',
    version: 1,
    title: 'action planner test',
    description: 'action planner test',
    author: 'test',
    timestamp: '2026-11-27 00:00:00.0000000',
    row: rows,
    column: cols,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 600, round_time: 60, time_bonus: 0 },
    tags: ['test'],
    player_num: 2,
    player_list: [
      { name: 'P1', team: 1, computer: 255, seat: 1, flag: 1 },
      { name: 'P2', team: 2, computer: 255, seat: 2, flag: 2 },
    ],
    battlefield,
  };
}
