"""训练 ADD_POINT 一次性分配模型（BC）。

用法：
  python train/action-planner/python/train_addpoint.py --data temp/addpoint/addpoints.npz \
      --out temp/addpoint/addpoint-bc.pt --epochs 30 --batch 256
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
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).parent))
from addpoint_data import AMOUNT_BINS, AMOUNT_BIN_COUNT, load  # noqa: E402
from addpoint_eval import (  # noqa: E402
    decode_batch,
    evaluate_allocations,
    normalize_state,
    normalize_targets,
    run_baselines,
    split_by_game,
)
from addpoint_model import AddPointNet  # noqa: E402


def make_weights(data: dict, train_idx: np.ndarray) -> tuple[torch.Tensor, torch.Tensor, float]:
    mask = data['mask'][train_idx].astype(bool)
    amount = data['amount'][train_idx]
    nz = mask & (amount > 0)
    pos = int(nz.sum())
    neg = int(mask.sum()) - pos
    pos_weight = neg / max(1, pos)
    counts = np.bincount(data['amount_bin'][train_idx][nz], minlength=AMOUNT_BIN_COUNT).astype(np.float64)
    weights = 1.0 / np.sqrt(np.maximum(counts, 1.0))
    weights = weights / weights.mean()
    weights = np.clip(weights, 0.2, 5.0)
    return torch.tensor(weights, dtype=torch.float32), torch.tensor(pos_weight, dtype=torch.float32), float(pos / max(1, mask.sum()))


def batch_tensors(data: dict, idx: np.ndarray, device: torch.device, max_m: int | None = None):
    mask_np = data['mask'][idx]
    if max_m is None:
        max_m = max(1, int(mask_np.sum(axis=1).max()))
    state = normalize_state(data['state'][idx], data['state_mean'], data['state_std']).to(device)
    targets = normalize_targets(data['targets'][idx, :max_m], data['target_mean'], data['target_std']).to(device)
    mask = torch.from_numpy(mask_np[:, :max_m].astype(bool)).to(device)
    amount = torch.from_numpy(data['amount'][idx, :max_m].astype(np.int64)).to(device)
    amount_bin = torch.from_numpy(data['amount_bin'][idx, :max_m].astype(np.int64)).to(device)
    points = torch.from_numpy(data['points'][idx].astype(np.int64)).to(device)
    value = torch.from_numpy(data['value'][idx].astype(np.float32)).to(device)
    return state, targets, mask, amount, amount_bin, points, value


def make_batches(idx: np.ndarray, mask: np.ndarray, batch_size: int, rng: np.random.Generator, shuffle: bool) -> list[np.ndarray]:
    """按目标数排序后切 batch：短阶段不做 96 token 填充，CPU attention 开销大幅下降。"""
    lengths = mask[idx].sum(axis=1)
    order = np.argsort(lengths, kind='stable')
    sorted_idx = idx[order]
    batches = [sorted_idx[start:start + batch_size] for start in range(0, len(sorted_idx), batch_size)]
    if shuffle:
        order_b = rng.permutation(len(batches))
        batches = [batches[i] for i in order_b]
    return batches


def run_epoch(
    model: AddPointNet,
    data: dict,
    idx: np.ndarray,
    optimizer: torch.optim.Optimizer | None,
    batch_size: int,
    device: torch.device,
    class_weight: torch.Tensor,
    pos_weight: torch.Tensor,
    amount_weight: float,
    value_weight: float,
    shuffle: bool,
    rng: np.random.Generator,
) -> dict:
    model.train(shuffle)
    totals = {'loss': 0.0, 'sel': 0.0, 'amount': 0.0, 'value': 0.0, 'rows': 0}
    count = 0
    for bidx in make_batches(idx, data['mask'], batch_size, rng, shuffle):
        max_m = max(1, int(data['mask'][bidx].sum(axis=1).max()))
        state, targets, mask, amount, amount_bin, points, value = batch_tensors(data, bidx, device, max_m)
        select_logit, amount_logits, value_pred = model(state, targets, mask)
        nz = mask & (amount > 0)
        loss_sel = F.binary_cross_entropy_with_logits(select_logit[mask], (amount[mask] > 0).float(), pos_weight=pos_weight)
        if nz.any():
            loss_amount = F.cross_entropy(amount_logits[nz], amount_bin[nz], weight=class_weight)
        else:
            loss_amount = torch.zeros((), device=device)
        value_mask = ~torch.isnan(value)
        if value_mask.any():
            loss_value = F.mse_loss(value_pred[value_mask], value[value_mask])
        else:
            loss_value = torch.zeros((), device=device)
        loss = loss_sel + amount_weight * loss_amount + value_weight * loss_value
        if optimizer is not None:
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        totals['loss'] += float(loss.detach()) * len(bidx)
        totals['sel'] += float(loss_sel.detach()) * len(bidx)
        totals['amount'] += float(loss_amount.detach()) * len(bidx)
        totals['value'] += float(loss_value.detach()) * len(bidx)
        totals['rows'] += len(bidx)
        count += len(bidx)
    return {key: value / max(1, count) for key, value in totals.items() if key != 'rows'}


@torch.no_grad()
def evaluate(model: AddPointNet, data: dict, idx: np.ndarray, batch_size: int, device: torch.device, threshold: float) -> dict:
    model.eval()
    selects: list[np.ndarray] = []
    amounts: list[np.ndarray] = []
    masks: list[np.ndarray] = []
    points: list[np.ndarray] = []
    for start in range(0, len(idx), batch_size):
        bidx = idx[start:start + batch_size]
        state, targets, mask, amount, amount_bin, pts, value = batch_tensors(data, bidx, device, data['mask'].shape[1])
        select_logit, amount_logits, value_pred = model(state, targets, mask)
        prob, projected = decode_batch(select_logit, amount_logits, mask, pts, threshold=threshold, fill=True)
        selects.append(prob)
        amounts.append(projected)
        masks.append(mask.cpu().numpy())
        points.append(pts.cpu().numpy())
    prob = np.concatenate(selects, axis=0)
    pred = np.concatenate(amounts, axis=0)
    mask_np = np.concatenate(masks, axis=0).astype(bool)
    points_np = np.concatenate(points, axis=0)
    label = data['amount'][idx].astype(np.int32)
    metrics = evaluate_allocations(pred, label, mask_np, points_np)
    # 选择概率本身的 AUC 近似（只报告 mean prob on pos/neg）
    nz = mask_np & (label > 0)
    metrics['prob_pos'] = float(prob[nz].mean()) if nz.any() else 0.0
    metrics['prob_neg'] = float(prob[mask_np & ~nz].mean()) if (mask_np & ~nz).any() else 0.0
    return metrics


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default='temp/addpoint/addpoints.npz')
    parser.add_argument('--out', default='temp/addpoint/addpoint-bc.pt')
    parser.add_argument('--epochs', type=int, default=30)
    parser.add_argument('--batch', type=int, default=256)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--weight-decay', type=float, default=1e-4)
    parser.add_argument('--hidden', type=int, default=128)
    parser.add_argument('--layers', type=int, default=2)
    parser.add_argument('--heads', type=int, default=4)
    parser.add_argument('--dropout', type=float, default=0.1)
    parser.add_argument('--val-ratio', type=float, default=0.1)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--threads', type=int, default=8)
    parser.add_argument('--threshold', type=float, default=0.5)
    parser.add_argument('--amount-weight', type=float, default=1.0)
    parser.add_argument('--value-weight', type=float, default=0.1)
    parser.add_argument('--patience', type=int, default=6)
    args = parser.parse_args()

    torch.set_num_threads(args.threads)
    device = torch.device('cpu')
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)

    data = load(args.data)
    train_idx, val_idx = split_by_game(data['game'], args.val_ratio, args.seed)
    print(json.dumps({
        'rows': int(len(data['game'])),
        'train': int(len(train_idx)),
        'val': int(len(val_idx)),
        'games': int(len(np.unique(data['game']))),
        'max_targets': int(data['mask'].shape[1]),
    }, ensure_ascii=False))

    baselines = run_baselines(data, val_idx)
    print(json.dumps({'baselines': baselines}, ensure_ascii=False))

    class_weight, pos_weight, pos_rate = make_weights(data, train_idx)
    print(json.dumps({'pos_rate': pos_rate, 'pos_weight': float(pos_weight)}))
    class_weight = class_weight.to(device)
    pos_weight = pos_weight.to(device)

    model = AddPointNet(
        state_dim=data['state'].shape[1],
        target_dim=data['targets'].shape[2],
        amount_bins=AMOUNT_BIN_COUNT,
        hidden=args.hidden,
        layers=args.layers,
        heads=args.heads,
        dropout=args.dropout,
    ).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)

    best_score = math.inf
    best_metrics: dict = {}
    best_epoch = -1
    log_path = Path(args.out).with_suffix('.log.jsonl')
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open('w', encoding='utf8') as log:
        for epoch in range(1, args.epochs + 1):
            started = time.time()
            train_loss = run_epoch(
                model, data, train_idx, optimizer, args.batch, device,
                class_weight, pos_weight, args.amount_weight, args.value_weight, True, rng,
            )
            scheduler.step()
            train_eval_idx = train_idx[::max(1, len(train_idx) // 4096)]
            train_metrics = evaluate(model, data, train_eval_idx, 512, device, args.threshold)
            val_loss = run_epoch(
                model, data, val_idx, None, args.batch, device,
                class_weight, pos_weight, args.amount_weight, args.value_weight, False, rng,
            )
            val_metrics = evaluate(model, data, val_idx, 512, device, args.threshold)
            score = val_metrics['l1_per_point'] + (1.0 - val_metrics['sel_f1'])
            row = {
                'epoch': epoch,
                'train_loss': train_loss,
                'train_metrics': train_metrics,
                'val_loss': val_loss,
                'val_metrics': val_metrics,
                'score': score,
                'lr': optimizer.param_groups[0]['lr'],
                'seconds': round(time.time() - started, 2),
            }
            log.write(json.dumps(row, ensure_ascii=False) + '\n')
            log.flush()
            print(json.dumps({
                'epoch': epoch,
                'sec': row['seconds'],
                'train_loss': round(train_loss['loss'], 4),
                'val_loss': round(val_loss['loss'], 4),
                'val_l1': round(val_metrics['l1_per_point'], 4),
                'val_sel_f1': round(val_metrics['sel_f1'], 4),
                'val_amt_acc': round(val_metrics['amount_acc'], 4),
                'val_budget': round(val_metrics['budget_util'], 4),
                'val_top1': round(val_metrics['top1_target'], 4),
                'score': round(score, 4),
            }, ensure_ascii=False))
            if score < best_score:
                best_score = score
                best_metrics = {'epoch': epoch, 'val': val_metrics, 'train': train_metrics, 'baselines': baselines}
                best_epoch = epoch
                ckpt = {
                    'state_dict': model.state_dict(),
                    'config': {
                        'state_dim': data['state'].shape[1],
                        'target_dim': data['targets'].shape[2],
                        'amount_bins': AMOUNT_BIN_COUNT,
                        'hidden': args.hidden,
                        'layers': args.layers,
                        'heads': args.heads,
                        'dropout': args.dropout,
                        'threshold': args.threshold,
                    },
                    'amount_bins': AMOUNT_BINS,
                    'state_mean': data['state_mean'],
                    'state_std': data['state_std'],
                    'target_mean': data['target_mean'],
                    'target_std': data['target_std'],
                    'metrics': best_metrics,
                }
                torch.save(ckpt, args.out)
            if epoch - best_epoch >= args.patience:
                print(json.dumps({'early_stop': True, 'best_epoch': best_epoch}))
                break

    print(json.dumps({'best_epoch': best_epoch, 'best_score': best_score, 'best': best_metrics, 'out': args.out}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
