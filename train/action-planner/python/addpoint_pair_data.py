"""搜索教师 pair 数据：JSONL -> npz。

记录：state[31] + 候选对[P][22] + 每对的 soldier id + y(选中) + extra(0..4)。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

STATE_DIM = 31
PAIR_DIM = 27
MAX_PAIRS = 1000
EXTRA_CLASSES = 5


def convert(jsonl: str | Path, out: str | Path) -> dict:
    jsonl = Path(jsonl)
    out = Path(out)
    n = sum(1 for _ in jsonl.open('rb'))
    max_pairs = MAX_PAIRS
    state = np.zeros((n, STATE_DIM), dtype=np.float16)
    pairs = np.zeros((n, max_pairs, PAIR_DIM), dtype=np.float16)
    pair_sid = np.zeros((n, max_pairs), dtype=np.int16)
    pair_target = np.zeros((n, max_pairs), dtype=np.int16)
    pair_tile = np.zeros((n, max_pairs), dtype=np.int16)
    mask = np.zeros((n, max_pairs), dtype=bool)
    y = np.zeros((n, max_pairs), dtype=np.int8)
    extra = np.zeros((n, max_pairs), dtype=np.int8)
    is_skip = np.zeros((n, max_pairs), dtype=np.int8)
    acceptable = np.zeros((n, max_pairs), dtype=np.int8)
    remaining = np.zeros(n, dtype=np.int16)
    points = np.zeros(n, dtype=np.int16)
    turn = np.zeros(n, dtype=np.int16)
    seat = np.zeros(n, dtype=np.int8)
    game_ids: list[str] = []
    game_index: dict[str, int] = {}
    game = np.zeros(n, dtype=np.int32)
    dropped_pairs = 0
    positives = 0
    actual_max = 0
    for i, line in enumerate(jsonl.open(encoding='utf8')):
        row = json.loads(line)
        state[i] = np.asarray(row['S'], dtype=np.float16)
        remaining[i] = row['R']
        points[i] = row['P']
        turn[i] = row['t']
        seat[i] = row['s']
        gid = row['g']
        gi = game_index.get(gid)
        if gi is None:
            gi = len(game_ids)
            game_ids.append(gid)
            game_index[gid] = gi
        game[i] = gi
        records = row['records']
        # 每兵必须有一个 skip 候选；有目标的兵 skip 标 0，无目标的兵 skip 标 1。
        positive_sids = {record['sid'] for record in records if record['y'] == 1}
        all_sids = sorted({record['sid'] for record in records})
        by_sid = {}
        for record in records:
            by_sid.setdefault(record['sid'], record)
        skip_records = []
        for sid in all_sids:
            sid_records = [record for record in records if record['sid'] == sid]
            chosen = next((record for record in sid_records if record['y'] == 1), None)
            if chosen:
                # 最终兵力 = 当前兵力 a + (base + extra)；所有到达兵力在 [final-4, final]
                # 的目标都被视为“同样可接受”，避免惩罚等价目标。
                a = int(round(float(chosen['features'][14]) * 100))
                amount = int(round(float(chosen['features'][1]) * 32)) + int(chosen['extra'])
                final = a + amount
                for record in sid_records:
                    x = int(round(float(record['features'][0]) * 32))
                    record['_acc'] = 1 if final - 4 <= x <= final else 0
                # 保底：特征截断（x/base 上限 32）可能让 acceptable 为空；至少保留教师选择。
                if not any(record['_acc'] for record in sid_records):
                    chosen['_acc'] = 1
                skip_acc = 0
            else:
                for record in sid_records:
                    record['_acc'] = 0
                skip_acc = 1
            # 同兵组内相对特征（最近/平均 x、base），帮助模型比较该兵的不同目标。
            xs = [int(round(float(record['features'][0]) * 32)) for record in sid_records]
            bases = [int(round(float(record['features'][1]) * 32)) for record in sid_records]
            min_x, mean_x = min(xs), sum(xs) / len(xs)
            min_b, mean_b = min(bases), sum(bases) / len(bases)
            for record in sid_records:
                x = int(round(float(record['features'][0]) * 32))
                b = int(round(float(record['features'][1]) * 32))
                record['features'] = list(record['features']) + [
                    (x - min_x) / 32, (x - mean_x) / 32, (b - min_b) / 32, (b - mean_b) / 32,
                ]
            skip_records.append({
                'sid': sid,
                'tile': -1,
                'target': -1,
                # skip 也需要携带该兵的自身特征（pair feature 14..20），否则模型只能全局学 skip。
                'features': [0.0] * 14 + list(by_sid[sid]['features'][14:21]) + [0.0, 1.0, 0.0, 0.0, 0.0, 0.0],
                'y': 0 if sid in positive_sids else 1,
                'extra': 0,
                'is_skip': 1,
                '_acc': skip_acc,
            })
        expanded = list(records) + skip_records
        actual_max = max(actual_max, len(expanded))
        dropped_pairs += max(0, len(expanded) - max_pairs)
        for j, record in enumerate(expanded[:max_pairs]):
            pairs[i, j] = np.asarray(record['features'], dtype=np.float16)
            pair_sid[i, j] = record['sid']
            pair_target[i, j] = record.get('target', -1)
            pair_tile[i, j] = record.get('tile', -1)
            mask[i, j] = True
            y[i, j] = record['y']
            extra[i, j] = record['extra']
            is_skip[i, j] = record.get('is_skip', 0)
            acceptable[i, j] = record.get('_acc', 0)
            positives += record['y']
    state_mean = state.astype(np.float32).mean(axis=0)
    state_std = state.astype(np.float32).std(axis=0) + 1e-6
    valid_pairs = pairs[mask].astype(np.float32)
    pair_mean = valid_pairs.mean(axis=0)
    pair_std = valid_pairs.std(axis=0) + 1e-6
    np.savez(
        out,
        state=state,
        pairs=pairs,
        pair_sid=pair_sid,
        pair_target=pair_target,
        pair_tile=pair_tile,
        mask=mask,
        y=y,
        extra=extra,
        is_skip=is_skip,
        acceptable=acceptable,
        remaining=remaining,
        points=points,
        turn=turn,
        seat=seat,
        game=game,
        game_ids=np.asarray(game_ids),
        state_mean=state_mean,
        state_std=state_std,
        pair_mean=pair_mean,
        pair_std=pair_std,
    )
    return {
        'phases': n,
        'games': len(game_ids),
        'max_pairs': max_pairs,
        'actual_max_pairs': actual_max,
        'dropped_pairs': dropped_pairs,
        'pairs': int(mask.sum()),
        'positives': int(positives),
        'positive_rate': positives / max(1, int(mask.sum())),
        'out': str(out),
    }


def load(path: str | Path) -> dict:
    data = np.load(path, allow_pickle=False)
    return {key: data[key] for key in data.files}


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument('--jsonl', default='temp/addpoint/teacher-pairs.jsonl')
    parser.add_argument('--out', default='temp/addpoint/teacher-pairs.npz')
    args = parser.parse_args()
    print(json.dumps(convert(args.jsonl, args.out), ensure_ascii=False))
