"""导出加点后宏观价值模型 ONNX + 自检。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

sys.path.insert(0, str(Path(__file__).parent))
from train_value_after import ValueNet  # noqa: E402

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkpoint', default='action-planner/runs/addpoint/value-after.pt')
    parser.add_argument('--out', default='action-planner/runs/addpoint/value-after.onnx')
    args = parser.parse_args()
    ckpt = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    cfg = ckpt['config']
    model = ValueNet(cfg['dim'], cfg['hidden'], cfg['dropout'])
    model.load_state_dict(ckpt['state_dict'])
    model.eval()
    dummy = torch.zeros(2, cfg['dim'])
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model, dummy, str(out),
        input_names=['x'], output_names=['logit'],
        dynamic_axes={'x': {0: 'batch'}, 'logit': {0: 'batch'}},
        opset_version=17, do_constant_folding=True,
    )
    session = ort.InferenceSession(str(out), providers=['CPUExecutionProvider'])
    rng = np.random.default_rng(0)
    checks = []
    for batch in [1, 5, 64]:
        x = rng.random((batch, cfg['dim']), dtype=np.float32)
        with torch.no_grad():
            t = model(torch.from_numpy(x)).numpy()
        o = session.run(None, {'x': x})[0].reshape(-1)
        checks.append({'batch': batch, 'max_abs': float(np.max(np.abs(t - o)))})
    meta = {'config': cfg, 'mean': [float(v) for v in ckpt['mean']], 'std': [float(v) for v in ckpt['std']], 'metrics': ckpt['metrics'], 'checks': checks}
    out.with_suffix('.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps({'out': str(out), 'meta': str(out.with_suffix('.json')), 'checks': checks}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
