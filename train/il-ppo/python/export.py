# export.py — 导出 ONNX 并做前向一致性自检（PyTorch vs ONNX Runtime）
#
# 用法：python export.py --checkpoint ../runs/weights/il-checkpoint.pt --out ../runs/weights/il-model.onnx
#   [--check-t 8] 自检段长
# 输出模型供 TS 侧 onnxruntime-node 加载（行为检查/评估共用）。
import argparse
import os

import numpy as np
import onnxruntime as ort
import torch

from model import (
    NumeralLordNetILPPO,
    SCALAR_DIM, FORCE_CAP, FORCE_DIM, NET_CAP, NET_FEATURES,
    SPATIAL_CHANNELS, SPATIAL_ROWS, SPATIAL_COLS,
    EVENT_CAP, EVENT_DIM, PREV_DIM, CAND_CAP, CAND_DIM,
)


def main() -> None:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument('--checkpoint', default=os.path.join(script_dir, '..', 'runs', 'weights', 'il-checkpoint.pt'))
    ap.add_argument('--out', default=os.path.join(script_dir, '..', 'runs', 'weights', 'il-model.onnx'))
    ap.add_argument('--check-t', type=int, default=8, help='自检段长 T')
    args = ap.parse_args()

    ckpt = torch.load(args.checkpoint, map_location='cpu')
    model = NumeralLordNetILPPO(**ckpt.get('config', {}))
    model.load_state_dict(ckpt['state_dict'])
    model.eval()

    B, T = 2, args.check_t
    scalar = torch.randn(B, T, SCALAR_DIM)
    force = torch.rand(B, T, FORCE_CAP, FORCE_DIM)
    net = torch.rand(B, T, NET_CAP, NET_FEATURES)
    spatial = torch.rand(B, T, SPATIAL_CHANNELS, SPATIAL_ROWS, SPATIAL_COLS)
    events = torch.rand(B, T, EVENT_CAP, EVENT_DIM)
    prev = torch.rand(B, T, PREV_DIM)
    cand = torch.rand(B, T, CAND_CAP, CAND_DIM)
    cand[:, :, 1:, :] = 0  # 只留第 0 槽有效，验证候选 mask 生效

    torch.onnx.export(
        model,
        (scalar, force, net, spatial, events, prev, cand),
        args.out,
        input_names=['scalar', 'force', 'net', 'spatial', 'events', 'prev', 'cand'],
        output_names=['gate', 'cand_logits', 'amount', 'value'],
        dynamic_axes={
            'scalar': {0: 'batch', 1: 'seq'},
            'force': {0: 'batch', 1: 'seq'},
            'net': {0: 'batch', 1: 'seq'},
            'spatial': {0: 'batch', 1: 'seq'},
            'events': {0: 'batch', 1: 'seq'},
            'prev': {0: 'batch', 1: 'seq'},
            'cand': {0: 'batch', 1: 'seq'},
            'gate': {0: 'batch', 1: 'seq'},
            'cand_logits': {0: 'batch', 1: 'seq'},
            'amount': {0: 'batch', 1: 'seq'},
            'value': {0: 'batch', 1: 'seq'},
        },
        opset_version=17,
    )

    sess = ort.InferenceSession(args.out, providers=['CPUExecutionProvider'])
    ort_out = sess.run(
        ['gate', 'cand_logits', 'amount', 'value'],
        {
            'scalar': scalar.numpy().astype(np.float32),
            'force': force.numpy().astype(np.float32),
            'net': net.numpy().astype(np.float32),
            'spatial': spatial.numpy().astype(np.float32),
            'events': events.numpy().astype(np.float32),
            'prev': prev.numpy().astype(np.float32),
            'cand': cand.numpy().astype(np.float32),
        },
    )
    with torch.no_grad():
        g, c, a, v = model(scalar, force, net, spatial, events, prev, cand)
    errs = [
        ('gate', g.numpy(), ort_out[0]),
        ('cand', c.numpy(), ort_out[1]),
        ('amount', a.numpy(), ort_out[2]),
        ('value', v.numpy(), ort_out[3]),
    ]
    ok = True
    for name, p, o in errs:
        finite = np.isfinite(p) & np.isfinite(o)
        if not finite.all():
            # -inf（mask 位）两边必须一致；只对有限位比较数值
            if not np.array_equal(p[~finite], o[~finite]):
                ok = False
                print(f'{name}: mask 位不一致')
        e = float(np.abs(p[finite] - o[finite]).max()) if finite.any() else 0.0
        print(f'{name} max err = {e:.2e}')
        if e > 1e-4:
            ok = False
    if not ok:
        raise SystemExit('前向一致性自检失败（PyTorch 与 ONNX 输出不一致）')
    print('导出成功且自检通过:', args.out)


if __name__ == '__main__':
    main()
