"""合并 planner-all / planner-resume 的所有分片（按 (g,t,s) 去重）。"""
from __future__ import annotations

import argparse
import glob
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='temp/addpoint/planner-all.jsonl')
    parser.add_argument('--globs', nargs='+', default=[
        'temp/addpoint/planner-all.part-*.jsonl',
        'temp/addpoint/planner-resume.part-*.jsonl',
    ])
    args = parser.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    macro_out = Path(f'{out}.macro')

    files = []
    for pattern in args.globs:
        files.extend(sorted(Path(p) for p in glob.glob(pattern)))
    files = [p for p in files if not p.name.endswith('.macro')]

    macro_by_key: dict[tuple[str, int, int], str] = {}
    for path in files:
        macro_path = Path(f'{path}.macro')
        if not macro_path.exists():
            continue
        for line in macro_path.open(encoding='utf8'):
            row = json.loads(line)
            macro_by_key[(row['g'], row['t'], row['s'])] = line

    keys = set()
    rows = 0
    with out.open('w', encoding='utf8') as f, macro_out.open('w', encoding='utf8') as mf:
        for path in files:
            for line in path.open(encoding='utf8'):
                row = json.loads(line)
                key = (row['g'], row['t'], row['s'])
                if key in keys:
                    continue
                keys.add(key)
                f.write(line)
                macro = macro_by_key.get(key)
                if macro is not None:
                    mf.write(macro)
                rows += 1

    print(json.dumps({
        'rows': rows,
        'unique': len(keys),
        'macro_rows': len(macro_by_key),
        'files': [str(p) for p in files],
        'out': str(out),
        'macro': str(macro_out),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
