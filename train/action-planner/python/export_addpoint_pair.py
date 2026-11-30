"""导出 ADD_POINT pair 模型 ONNX + 一致性自检。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

sys.path.insert(0, str(Path(__file__).parent))
from train_addpoint_pair_v3 import AddPointPairNet  # noqa: E402

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkpoint', default='temp/addpoint/addpoint-pair-v3.pt')
    parser.add_argument('--out', default='temp/addpoint/addpoint-pair-v3.onnx')
    parser.add_argument('--opset', type=int, default=17)
    args = parser.parse_args()
    ckpt = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    cfg = ckpt['config']
    model = AddPointPairNet(state_dim=cfg['state_dim'], pair_dim=cfg['pair_dim'], hidden=cfg['hidden'], dropout=cfg['dropout'])
    model.load_state_dict(ckpt['state_dict'])
    model.eval()
    dummy_state = torch.zeros(2, cfg['state_dim'])
    dummy_pairs = torch.zeros(2, 16, cfg['pair_dim'])
    dummy_mask = torch.ones(2, 16, dtype=torch.bool)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (dummy_state, dummy_pairs, dummy_mask),
        str(out),
        input_names=['state', 'pairs', 'mask'],
        output_names=['select_logit', 'extra_logits'],
        dynamic_axes={
            'state': {0: 'batch'},
            'pairs': {0: 'batch', 1: 'pairs'},
            'mask': {0: 'batch', 1: 'pairs'},
            'select_logit': {0: 'batch', 1: 'pairs'},
            'extra_logits': {0: 'batch', 1: 'pairs'},
        },
        opset_version=args.opset,
        do_constant_folding=True,
    )
    session = ort.InferenceSession(str(out), providers=['CPUExecutionProvider'])
    rng = np.random.default_rng(0)
    checks = []
    for batch, pairs in [(1, 1), (3, 37), (2, 200)]:
        state = rng.random((batch, cfg['state_dim']), dtype=np.float32)
        pair_features = rng.random((batch, pairs, cfg['pair_dim']), dtype=np.float32)
        mask = rng.random((batch, pairs)) > 0.2
        mask[:, 0] = True
        with torch.no_grad():
            t_logits, t_extra = model(torch.from_numpy(state), torch.from_numpy(pair_features), torch.from_numpy(mask))
        o_logits, o_extra = session.run(None, {'state': state, 'pairs': pair_features, 'mask': mask})
        checks.append({
            'batch': batch,
            'pairs': pairs,
            'logit_max_abs': float(np.max(np.abs(t_logits.numpy() - o_logits))),
            'extra_max_abs': float(np.max(np.abs(t_extra.numpy() - o_extra))),
        })
    meta = {
        'config': cfg,
        'state_mean': [float(x) for x in ckpt['state_mean']],
        'state_std': [float(x) for x in ckpt['state_std']],
        'pair_mean': [float(x) for x in ckpt['pair_mean']],
        'pair_std': [float(x) for x in ckpt['pair_std']],
        'metrics': ckpt['metrics'],
        'checks': checks,
    }
    meta_path = out.with_suffix('.json')
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps({'out': str(out), 'meta': str(meta_path), 'checks': checks, 'size': out.stat().st_size}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
