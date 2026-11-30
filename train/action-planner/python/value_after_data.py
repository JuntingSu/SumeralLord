"""加点后宏特征 -> 价值模型数据集。

输入 value-after-big.jsonl（extract-addpoint-value.ts）
输出 value-after-big.npz：X = state[13] + target mean[37] + target max[37]，y ±1。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

STATE_DIM = 13
TARGET_DIM = 37
FEATURE_DIM = STATE_DIM + TARGET_DIM * 2


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--jsonl', default='temp/addpoint/value-after-big.jsonl')
    parser.add_argument('--out', default='temp/addpoint/value-after-big.npz')
    args = parser.parse_args()

    xs: list[np.ndarray] = []
    ys: list[float] = []
    games: list[str] = []
    games_index: dict[str, int] = {}
    skipped_null = 0
    for line in Path(args.jsonl).open(encoding='utf8'):
        row = json.loads(line)
        value = row.get('value')
        if value is None:
            skipped_null += 1
            continue
        targets = np.asarray(list(row['targets'].values()), dtype=np.float32)
        if targets.size == 0:
            continue
        state = np.asarray(row['state'], dtype=np.float32)
        mean = targets.mean(axis=0)
        maxv = targets.max(axis=0)
        xs.append(np.concatenate([state, mean, maxv]).astype(np.float16))
        ys.append(float(value))
        gid = row['g']
        if gid not in games_index:
            games_index[gid] = len(games_index)
        games.append(gid)

    x = np.stack(xs).astype(np.float16)
    y = np.asarray(ys, dtype=np.float16)
    game_ids = np.asarray(list(games_index.keys()))
    game = np.asarray([games_index[g] for g in games], dtype=np.int32)
    mean = x.astype(np.float32).mean(axis=0)
    std = x.astype(np.float32).std(axis=0) + 1e-6
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(out, x=x, y=y, game=game, game_ids=game_ids, mean=mean, std=std)
    print(json.dumps({
        'samples': int(x.shape[0]),
        'games': len(game_ids),
        'dim': int(x.shape[1]),
        'pos': int((y > 0).sum()),
        'neg': int((y < 0).sum()),
        'skipped_null': skipped_null,
        'out': str(out),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
