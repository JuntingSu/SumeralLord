"""导出 ADD_POINT 模型为 ONNX，并做 PyTorch / onnxruntime 一致性自检。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

sys.path.insert(0, str(Path(__file__).parent))
from addpoint_data import AMOUNT_BIN_COUNT  # noqa: E402
from addpoint_model import AddPointNet  # noqa: E402


def build_from_checkpoint(path: str | Path) -> tuple[AddPointNet, dict]:
    ckpt = torch.load(path, map_location='cpu', weights_only=False)
    cfg = ckpt['config']
    model = AddPointNet(
        state_dim=cfg['state_dim'],
        target_dim=cfg['target_dim'],
        amount_bins=cfg.get('amount_bins', AMOUNT_BIN_COUNT),
        hidden=cfg['hidden'],
        layers=cfg['layers'],
        heads=cfg['heads'],
        dropout=cfg['dropout'],
    )
    model.load_state_dict(ckpt['state_dict'])
    model.eval()
    return model, ckpt


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkpoint', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--opset', type=int, default=17)
    args = parser.parse_args()

    model, ckpt = build_from_checkpoint(args.checkpoint)
    cfg = ckpt['config']
    state_dim = cfg['state_dim']
    target_dim = cfg['target_dim']
    bins = cfg.get('amount_bins', AMOUNT_BIN_COUNT)

    dummy_state = torch.zeros(2, state_dim, dtype=torch.float32)
    dummy_targets = torch.zeros(2, 16, target_dim, dtype=torch.float32)
    dummy_mask = torch.ones(2, 16, dtype=torch.bool)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (dummy_state, dummy_targets, dummy_mask),
        str(out_path),
        input_names=['state', 'targets', 'mask'],
        output_names=['select_logit', 'amount_logits', 'value'],
        dynamic_axes={
            'state': {0: 'batch'},
            'targets': {0: 'batch', 1: 'targets'},
            'mask': {0: 'batch', 1: 'targets'},
            'select_logit': {0: 'batch', 1: 'targets'},
            'amount_logits': {0: 'batch', 1: 'targets'},
            'value': {0: 'batch'},
        },
        opset_version=args.opset,
        do_constant_folding=True,
    )

    session = ort.InferenceSession(str(out_path), providers=['CPUExecutionProvider'])
    rng = np.random.default_rng(0)
    checks = []
    for batch, length in [(1, 1), (3, 17), (2, 61)]:
        state = rng.random((batch, state_dim), dtype=np.float32)
        targets = rng.random((batch, length, target_dim), dtype=np.float32)
        mask = rng.random((batch, length)) > 0.2
        mask[:, 0] = True
        with torch.no_grad():
            torch_state = torch.from_numpy(state)
            torch_targets = torch.from_numpy(targets)
            torch_mask = torch.from_numpy(mask)
            t_sel, t_amt, t_val = model(torch_state, torch_targets, torch_mask)
        o_sel, o_amt, o_val = session.run(
            None,
            {
                'state': state,
                'targets': targets,
                'mask': mask,
            },
        )
        checks.append({
            'batch': batch,
            'length': length,
            'select_max_abs': float(np.max(np.abs(t_sel.numpy() - o_sel))),
            'amount_max_abs': float(np.max(np.abs(t_amt.numpy() - o_amt))),
            'value_max_abs': float(np.max(np.abs(t_val.numpy() - o_val))),
        })

    meta = {
        'checkpoint': str(args.checkpoint),
        'onnx': str(out_path),
        'config': cfg,
        'amount_bins': [int(x) for x in ckpt['amount_bins']],
        'state_mean': [float(x) for x in ckpt['state_mean']],
        'state_std': [float(x) for x in ckpt['state_std']],
        'target_mean': [float(x) for x in ckpt['target_mean']],
        'target_std': [float(x) for x in ckpt['target_std']],
        'metrics': ckpt['metrics'],
        'checks': checks,
    }
    meta_path = out_path.with_suffix('.json')
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps({'out': str(out_path), 'meta': str(meta_path), 'checks': checks, 'size': out_path.stat().st_size}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
