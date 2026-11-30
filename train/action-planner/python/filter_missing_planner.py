"""从 teacher JSONL 中剔除已由 planner 分片产出的 (g,t,s)，生成剩余教师文件。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--teacher', default='temp/addpoint/teacher-pairs-all.jsonl')
    parser.add_argument('--parts', default='temp/addpoint/planner-all.part-')
    parser.add_argument('--shards', type=int, default=8)
    parser.add_argument('--out', default='temp/addpoint/teacher-pairs-missing.jsonl')
    args = parser.parse_args()

    done = set()
    for i in range(args.shards):
        path = Path(f'{args.parts}{i}.jsonl')
        if not path.exists():
            continue
        for line in path.open(encoding='utf8'):
            row = json.loads(line)
            done.add((row['g'], row['t'], row['s']))

    total = kept = 0
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open('w', encoding='utf8') as f:
        for line in Path(args.teacher).open(encoding='utf8'):
            total += 1
            row = json.loads(line)
            key = (row['g'], row['t'], row['s'])
            if key in done:
                continue
            f.write(line)
            kept += 1
    print(json.dumps({'teacher': total, 'done': len(done), 'remaining': kept, 'out': str(out)}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
