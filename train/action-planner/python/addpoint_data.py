"""ADD_POINT 阶段级数据集：JSONL -> npz，及训练/评估用的 batch 工具。

记录由 train/action-planner/scripts/extract-addpoints.ts 生成：
  {g,p,s,t,P,L,V,S[31],T[],F[M][26],A[M]}
标签 A = 该阶段结束时每个可加点连兵最终拿到的点数（v1 已合并 +1 操作）。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

STATE_DIM = 31
TARGET_DIM = 26
MAX_TARGETS = 96
AMOUNT_BINS = np.array([1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64], dtype=np.int16)
AMOUNT_BIN_COUNT = len(AMOUNT_BINS)


def amount_to_bin(amount: int) -> int:
    """把 1..64 映射到最近档位（0 不进入 amount head）。"""
    idx = int(np.abs(AMOUNT_BINS - amount).argmin())
    return idx


def bin_to_amount(bin_index: int) -> int:
    return int(AMOUNT_BINS[bin_index])


def convert(jsonl: str | Path, out: str | Path, max_targets: int = MAX_TARGETS, turn_max: int = 20) -> dict:
    jsonl = Path(jsonl)
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)

    total_lines = sum(1 for _ in jsonl.open('rb'))
    state = np.zeros((total_lines, STATE_DIM), dtype=np.float16)
    targets = np.zeros((total_lines, max_targets, TARGET_DIM), dtype=np.float16)
    mask = np.zeros((total_lines, max_targets), dtype=bool)
    amount = np.zeros((total_lines, max_targets), dtype=np.int16)
    points = np.zeros(total_lines, dtype=np.int16)
    turn = np.zeros(total_lines, dtype=np.int16)
    seat = np.zeros(total_lines, dtype=np.int8)
    value = np.full(total_lines, np.nan, dtype=np.float16)
    game_ids: list[str] = []
    game_index: dict[str, int] = {}
    game = np.zeros(total_lines, dtype=np.int32)

    kept = 0
    skipped_targets = 0
    skipped_turn = 0
    skipped_empty = 0
    finished = 0
    for line in jsonl.open('r', encoding='utf8'):
        rec = json.loads(line)
        n = len(rec['T'])
        if n == 0 or rec['P'] <= 0 or sum(rec['A']) <= 0:
            skipped_empty += 1
            continue
        if n > max_targets:
            skipped_targets += 1
            continue
        if rec['t'] > turn_max:
            skipped_turn += 1
            continue
        gid = rec['g']
        gi = game_index.get(gid)
        if gi is None:
            gi = len(game_ids)
            game_ids.append(gid)
            game_index[gid] = gi
        state[kept] = np.asarray(rec['S'], dtype=np.float16)
        raw = np.asarray(rec['F'], dtype=np.float16)
        if raw.shape != (n, TARGET_DIM):
            raise ValueError(f'target dim mismatch: {raw.shape} vs {(n, TARGET_DIM)}')
        targets[kept, :n] = raw
        mask[kept, :n] = True
        amount[kept, :n] = np.asarray(rec['A'], dtype=np.int16)
        points[kept] = rec['P']
        turn[kept] = rec['t']
        seat[kept] = rec['s']
        if rec['V'] is not None:
            value[kept] = rec['V']
            finished += 1
        game[kept] = gi
        kept += 1

    state = state[:kept]
    targets = targets[:kept]
    mask = mask[:kept]
    amount = amount[:kept]
    points = points[:kept]
    turn = turn[:kept]
    seat = seat[:kept]
    value = value[:kept]
    game = game[:kept]

    # 特征标准化统计（只用有效行）
    state_mean = state.astype(np.float32).mean(axis=0)
    state_std = state.astype(np.float32).std(axis=0) + 1e-6
    valid_targets = targets[mask].astype(np.float32)
    target_mean = valid_targets.mean(axis=0)
    target_std = valid_targets.std(axis=0) + 1e-6

    # amount 标签 -> 档位；只在 >0 的位置有效
    amount_bin = np.zeros_like(amount, dtype=np.int16)
    nz = amount > 0
    flat = amount[nz]
    # 向量化最近档位
    diff = np.abs(flat[:, None] - AMOUNT_BINS[None, :])
    amount_bin[nz] = diff.argmin(axis=1).astype(np.int16)

    np.savez(
        out,
        state=state,
        targets=targets,
        mask=mask,
        amount=amount,
        amount_bin=amount_bin,
        points=points,
        turn=turn,
        seat=seat,
        value=value,
        game=game,
        game_ids=np.asarray(game_ids),
        state_mean=state_mean,
        state_std=state_std,
        target_mean=target_mean,
        target_std=target_std,
    )
    stats = {
        'total_lines': total_lines,
        'kept': kept,
        'games': len(game_ids),
        'finished': finished,
        'skipped_targets': skipped_targets,
        'skipped_turn': skipped_turn,
        'skipped_empty': skipped_empty,
        'mean_points': float(points.mean()),
        'mean_targets': float(mask.sum(axis=1).mean()),
        'mean_nonzero_targets': float((amount > 0).sum(axis=1).mean()),
        'max_points': int(points.max()),
        'max_amount': int(amount.max()),
        'out': str(out),
    }
    return stats


def load(path: str | Path) -> dict:
    data = np.load(path, allow_pickle=False)
    return {key: data[key] for key in data.files}


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument('--jsonl', default='temp/addpoint/addpoints.jsonl')
    parser.add_argument('--out', default='temp/addpoint/addpoints.npz')
    parser.add_argument('--max-targets', type=int, default=MAX_TARGETS)
    parser.add_argument('--turn-max', type=int, default=20)
    args = parser.parse_args()
    print(json.dumps(convert(args.jsonl, args.out, args.max_targets, args.turn_max), ensure_ascii=False))
