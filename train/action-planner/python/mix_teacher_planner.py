"""混合教师数据与规划器蒸馏数据。

teacher 重复 2 次，planner 取前/均匀子集；同一 game 字符串共享 game index，
按局切分时不会把同一局拆到 train/val 两边。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def load(path: str | Path) -> dict:
    d = np.load(path, allow_pickle=False)
    return {k: d[k] for k in d.files}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--teacher', default='temp/addpoint/teacher-pairs-big-macro.npz')
    parser.add_argument('--planner', default='temp/addpoint/planner-all-macro.npz')
    parser.add_argument('--out', default='temp/addpoint/teacher-planner-mix.npz')
    parser.add_argument('--teacher-repeat', type=int, default=2)
    parser.add_argument('--planner-max', type=int, default=10000)
    args = parser.parse_args()

    t = load(args.teacher)
    p = load(args.planner)
    n_t = t['state'].shape[0]
    n_p = p['state'].shape[0]
    take_p = min(n_p, args.planner_max)
    # 均匀抽样，覆盖不同游戏/阶段
    p_idx = np.linspace(0, n_p - 1, take_p, dtype=np.int64)
    indices = list(range(n_t)) * args.teacher_repeat + [('p', int(i)) for i in p_idx]
    total = len(indices)

    # game 字符串 -> 统一 index
    game_ids: list[str] = []
    game_index: dict[str, int] = {}
    game = np.zeros(total, dtype=np.int32)
    for out_i, item in enumerate(indices):
        if isinstance(item, tuple):
            gid = str(p['game_ids'][p['game'][item[1]]])
        else:
            gid = str(t['game_ids'][t['game'][item]])
        if gid not in game_index:
            game_index[gid] = len(game_ids)
            game_ids.append(gid)
        game[out_i] = game_index[gid]

    # 分配数组；pairs 是最大内存项，按块复制降低峰值。
    state = np.empty((total, t['state'].shape[1]), dtype=np.float16)
    pairs = np.empty((total, t['pairs'].shape[1], t['pairs'].shape[2]), dtype=np.float16)
    pair_sid = np.empty((total, t['pair_sid'].shape[1]), dtype=np.int16)
    pair_target = np.empty((total, t['pair_target'].shape[1]), dtype=np.int16)
    pair_tile = np.empty((total, t['pair_tile'].shape[1]), dtype=np.int16)
    mask = np.empty((total, t['mask'].shape[1]), dtype=bool)
    y = np.empty((total, t['y'].shape[1]), dtype=np.int8)
    extra = np.empty((total, t['extra'].shape[1]), dtype=np.int8)
    is_skip = np.empty((total, t['is_skip'].shape[1]), dtype=np.int8)
    acceptable = np.empty((total, t['acceptable'].shape[1]), dtype=np.int8)
    remaining = np.empty(total, dtype=np.int16)
    points = np.empty(total, dtype=np.int16)
    turn = np.empty(total, dtype=np.int16)
    seat = np.empty(total, dtype=np.int8)

    for out_i, item in enumerate(indices):
        if isinstance(item, tuple):
            src = p
            i = item[1]
        else:
            src = t
            i = item
        state[out_i] = src['state'][i]
        pairs[out_i] = src['pairs'][i]
        pair_sid[out_i] = src['pair_sid'][i]
        pair_target[out_i] = src['pair_target'][i]
        pair_tile[out_i] = src['pair_tile'][i]
        mask[out_i] = src['mask'][i]
        y[out_i] = src['y'][i]
        extra[out_i] = src['extra'][i]
        is_skip[out_i] = src['is_skip'][i]
        acceptable[out_i] = src['acceptable'][i]
        remaining[out_i] = src['remaining'][i]
        points[out_i] = src['points'][i]
        turn[out_i] = src['turn'][i]
        seat[out_i] = src['seat'][i]

    valid_pairs = pairs[mask].astype(np.float32)
    state_mean = state.astype(np.float32).mean(axis=0)
    state_std = state.astype(np.float32).std(axis=0) + 1e-6
    pair_mean = valid_pairs.mean(axis=0)
    pair_std = valid_pairs.std(axis=0) + 1e-6

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(
        out,
        state=state, pairs=pairs, pair_sid=pair_sid, pair_target=pair_target,
        pair_tile=pair_tile, mask=mask, y=y, extra=extra, is_skip=is_skip,
        acceptable=acceptable, remaining=remaining, points=points, turn=turn,
        seat=seat, game=game, game_ids=np.asarray(game_ids),
        state_mean=state_mean, state_std=state_std,
        pair_mean=pair_mean, pair_std=pair_std,
    )
    print(json.dumps({
        'teacher_phases': n_t,
        'planner_phases': n_p,
        'planner_taken': take_p,
        'total': total,
        'games': len(game_ids),
        'pair_dim': int(pairs.shape[2]),
        'state_dim': int(state.shape[1]),
        'out': str(out),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
