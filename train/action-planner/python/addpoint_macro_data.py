"""把 addpoint-macro.ts 产出的宏特征合并进教师 pair npz。

输入：
  base npz: teacher-pairs-big-targets.npz（已含 pair_target / pair_tile）
  macro jsonl: {g,t,s,state[13],targets:{tile:[37]}}
输出：
  teacher-pairs-big-macro.npz，pair_dim = 27 + 37，state_dim = 31 + 13。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

MACRO_STATE_DIM = 13
MACRO_TARGET_DIM = 37
BASE_PAIR_DIM = 27
BASE_STATE_DIM = 31
MAX_TILE = 256


def load_macro(path: str | Path) -> dict[tuple[str, int, int], dict]:
    out: dict[tuple[str, int, int], dict] = {}
    with Path(path).open(encoding='utf8') as f:
        for line in f:
            row = json.loads(line)
            out[(row['g'], int(row['t']), int(row['s']))] = row
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='temp/addpoint/teacher-pairs-big-targets.npz')
    parser.add_argument('--macro', default='temp/addpoint/macro-big.jsonl')
    parser.add_argument('--out', default='temp/addpoint/teacher-pairs-big-macro.npz')
    args = parser.parse_args()

    base = np.load(args.base, allow_pickle=False)
    macro = load_macro(args.macro)
    n = base['state'].shape[0]
    max_pairs = base['pairs'].shape[1]
    print(json.dumps({'phases': n, 'max_pairs': max_pairs, 'macro_rows': len(macro)}, ensure_ascii=False))

    state_macro = np.zeros((n, MACRO_STATE_DIM), dtype=np.float16)
    target_matrix = np.zeros((n, MAX_TILE, MACRO_TARGET_DIM), dtype=np.float16)
    missing_phases = 0
    missing_targets = 0
    games = base['game_ids']
    for i in range(n):
        gid = str(games[base['game'][i]])
        key = (gid, int(base['turn'][i]), int(base['seat'][i]))
        row = macro.get(key)
        if row is None:
            missing_phases += 1
            continue
        state_macro[i] = np.asarray(row['state'], dtype=np.float16)
        for tile_s, features in row['targets'].items():
            tile = int(tile_s)
            if 0 <= tile < MAX_TILE:
                target_matrix[i, tile] = np.asarray(features, dtype=np.float16)

    pair_target = base['pair_target'].astype(np.int32)
    valid = base['mask']
    safe_target = np.clip(pair_target, 0, MAX_TILE - 1)
    pair_macro = target_matrix[np.arange(n)[:, None], safe_target]
    pair_macro[~valid] = 0
    missing_targets = int((valid & (pair_target < 0)).sum())

    pairs = np.concatenate([base['pairs'], pair_macro], axis=2).astype(np.float16)
    state = np.concatenate([base['state'], state_macro], axis=1).astype(np.float16)

    state_mean = np.concatenate([
        base['state_mean'].astype(np.float32),
        state_macro.astype(np.float32).mean(axis=0),
    ])
    state_std = np.concatenate([
        base['state_std'].astype(np.float32),
        state_macro.astype(np.float32).std(axis=0) + 1e-6,
    ])
    pair_mean = np.concatenate([
        base['pair_mean'].astype(np.float32),
        pair_macro[valid].astype(np.float32).mean(axis=0),
    ])
    pair_std = np.concatenate([
        base['pair_std'].astype(np.float32),
        pair_macro[valid].astype(np.float32).std(axis=0) + 1e-6,
    ])

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(
        out,
        state=state,
        pairs=pairs,
        pair_sid=base['pair_sid'],
        pair_target=base['pair_target'],
        pair_tile=base['pair_tile'],
        mask=base['mask'],
        y=base['y'],
        extra=base['extra'],
        is_skip=base['is_skip'],
        acceptable=base['acceptable'],
        remaining=base['remaining'],
        points=base['points'],
        turn=base['turn'],
        seat=base['seat'],
        game=base['game'],
        game_ids=base['game_ids'],
        state_mean=state_mean,
        state_std=state_std,
        pair_mean=pair_mean,
        pair_std=pair_std,
    )
    print(json.dumps({
        'out': str(out),
        'state_dim': int(state.shape[1]),
        'pair_dim': int(pairs.shape[2]),
        'missing_phases': missing_phases,
        'missing_targets': missing_targets,
        'pairs': int(valid.sum()),
        'state_macro_nonzero': int((state_macro != 0).sum()),
        'target_macro_nonzero': int((pair_macro[valid] != 0).sum()),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
