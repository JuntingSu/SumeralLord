"""合并 generate-addpoint-planner.ts 的 shard 输出。"""
from __future__ import annotations

import argparse
import glob
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--prefix', default='temp/addpoint/planner-all.part-')
    parser.add_argument('--out', default='temp/addpoint/planner-all.jsonl')
    parser.add_argument('--shards', type=int, default=8)
    args = parser.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    macro_out = Path(f'{out}.macro')
    keys = set()
    rows = 0
    with out.open('w', encoding='utf8') as f, macro_out.open('w', encoding='utf8') as mf:
        for i in range(args.shards):
            path = Path(f'{args.prefix}{i}.jsonl')
            if not path.exists():
                continue
            macro_path = Path(f'{path}.macro')
            macro_lines = macro_path.open(encoding='utf8') if macro_path.exists() else None
            for line in path.open(encoding='utf8'):
                row = json.loads(line)
                key = (row['g'], row['t'], row['s'])
                if key in keys:
                    continue
                keys.add(key)
                f.write(line)
                if macro_lines is not None:
                    macro = next(macro_lines, None)
                    if macro is not None:
                        mf.write(macro)
                rows += 1
            if macro_lines is not None:
                macro_lines.close()
    print(json.dumps({
        'rows': rows,
        'unique': len(keys),
        'out': str(out),
        'macro': str(macro_out),
        'parts': sorted(glob.glob(f'{args.prefix}*.jsonl')),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
