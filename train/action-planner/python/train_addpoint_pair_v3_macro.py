"""v3 + 宏观特征：同 v3 的 per-soldier listwise，输入增加 37 维目标宏特征 + 13 维全局防守特征。

- 数据：teacher-pairs-big-macro.npz（pair_dim=64, state_dim=44）
- warm start：旧 v3 的 state_enc/pair_enc 第一层按列复制，新增列零初始化；其余层直接复制。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

sys.path.insert(0, str(Path(__file__).parent))
from addpoint_pair_data import load  # noqa: E402
from train_addpoint_pair_v3 import (  # noqa: E402
    AddPointPairNet,
    decode_and_eval,
    predict,
    run_epoch,
    split_by_game,
)


def warm_start(model: nn.Module, checkpoint: str) -> dict:
    ckpt = torch.load(checkpoint, map_location='cpu', weights_only=False)
    old = ckpt['state_dict']
    new = model.state_dict()
    copied = 0
    partial = 0
    for key, value in old.items():
        if key not in new:
            continue
        target = new[key]
        if target.shape == value.shape:
            target.copy_(value)
            copied += 1
            continue
        if target.dim() == 2 and value.dim() == 2 and target.shape[0] == value.shape[0]:
            target[:, :value.shape[1]].copy_(value)
            partial += 1
    model.load_state_dict(new)
    return {'checkpoint': checkpoint, 'copied': copied, 'partial_first_layer': partial}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default='temp/addpoint/teacher-pairs-big-macro.npz')
    parser.add_argument('--out', default='action-planner/runs/addpoint/addpoint-pair-v3macro.pt')
    parser.add_argument('--init', default='action-planner/runs/addpoint/addpoint-pair-v3rel.pt')
    parser.add_argument('--epochs', type=int, default=35)
    parser.add_argument('--batch', type=int, default=64)
    parser.add_argument('--lr', type=float, default=8e-4)
    parser.add_argument('--hidden', type=int, default=128)
    parser.add_argument('--dropout', type=float, default=0.1)
    parser.add_argument('--val-ratio', type=float, default=0.1)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--threads', type=int, default=12)
    parser.add_argument('--extra-weight', type=float, default=0.5)
    parser.add_argument('--target-repeat', type=int, default=2)
    parser.add_argument('--target-weight', type=float, default=5.0)
    parser.add_argument('--patience', type=int, default=7)
    args = parser.parse_args()

    torch.set_num_threads(args.threads)
    device = torch.device('cpu')
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    data = load(args.data)
    train_idx, val_idx = split_by_game(data['game'], args.val_ratio, args.seed)
    train_y = data['y'][train_idx]
    train_mask = data['mask'][train_idx]
    train_skip = data['is_skip'][train_idx]
    target_phase = ((train_y > 0.5) & train_mask & ~train_skip).any(axis=1)
    target_idx = train_idx[target_phase]
    if args.target_repeat > 1 and len(target_idx) > 0:
        train_idx = np.concatenate([train_idx] + [target_idx] * (args.target_repeat - 1))
    print(json.dumps({
        'phases': int(len(data['game'])),
        'train': int(len(train_idx)),
        'val': int(len(val_idx)),
        'pairs': int(data['mask'][train_idx].sum()),
        'state_dim': int(data['state'].shape[1]),
        'pair_dim': int(data['pairs'].shape[2]),
        'target_phases': int(target_phase.sum()),
        'init': args.init,
    }, ensure_ascii=False))

    model = AddPointPairNet(
        state_dim=data['state'].shape[1],
        pair_dim=data['pairs'].shape[2],
        hidden=args.hidden,
        dropout=args.dropout,
    ).to(device)
    warm = None
    if args.init and Path(args.init).exists():
        warm = warm_start(model, args.init)
        print(json.dumps({'warm_start': warm}, ensure_ascii=False))

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)
    best = -math.inf
    best_metrics = {}
    best_epoch = -1
    log_path = Path(args.out).with_suffix('.log.jsonl')
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open('w', encoding='utf8') as log:
        for epoch in range(1, args.epochs + 1):
            started = time.time()
            train_loss = run_epoch(model, data, train_idx, optimizer, args.batch, device, args.extra_weight, args.target_weight, rng, True)
            scheduler.step()
            val_loss = run_epoch(model, data, val_idx, None, args.batch, device, args.extra_weight, args.target_weight, rng, False)
            preds = predict(model, data, val_idx, 128, device)
            metrics = decode_and_eval(preds)
            score = metrics['acceptable_acc'] + metrics['target_acc'] + metrics['extra_acc'] - 0.1 * metrics['l1_per_point']
            row = {'epoch': epoch, 'train': train_loss, 'val': val_loss, 'metrics': metrics, 'score': score, 'seconds': round(time.time() - started, 2)}
            log.write(json.dumps(row, ensure_ascii=False) + '\n')
            log.flush()
            print(json.dumps({
                'epoch': epoch, 'sec': row['seconds'], 'val_loss': round(val_loss['loss'], 4),
                'soldier_acc': round(metrics['soldier_acc'], 4),
                'acceptable_acc': round(metrics['acceptable_acc'], 4),
                'target_acc': round(metrics['target_acc'], 4),
                'skip_acc': round(metrics['skip_acc'], 4),
                'extra_acc': round(metrics['extra_acc'], 4),
                'phase_hit': round(metrics['phase_hit'], 4),
                'l1': round(metrics['l1_per_point'], 4),
            }))
            if score > best:
                best = score
                best_epoch = epoch
                best_metrics = {'epoch': epoch, 'val': metrics, 'val_loss': val_loss, 'warm_start': warm}
                torch.save({
                    'state_dict': model.state_dict(),
                    'config': {
                        'state_dim': int(data['state'].shape[1]),
                        'pair_dim': int(data['pairs'].shape[2]),
                        'hidden': args.hidden,
                        'dropout': args.dropout,
                    },
                    'state_mean': data['state_mean'],
                    'state_std': data['state_std'],
                    'pair_mean': data['pair_mean'],
                    'pair_std': data['pair_std'],
                    'metrics': best_metrics,
                }, args.out)
            if epoch - best_epoch >= args.patience:
                print(json.dumps({'early_stop': True, 'best_epoch': best_epoch}))
                break
    print(json.dumps({'best_epoch': best_epoch, 'best': best_metrics, 'out': args.out}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
