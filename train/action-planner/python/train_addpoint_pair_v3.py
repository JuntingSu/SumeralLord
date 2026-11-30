"""ADD_POINT pair 模型 v3：每兵一目标 + skip，acceptable-set listwise 蒸馏。

每个兵一组：若干目标对 + 一个 skip。教师给出的最终兵力若为 F，则所有
x ∈ [F-4, F] 的目标都被视为同样可接受（避免惩罚等价目标）。
损失：logsumexp(全部候选) - logsumexp(可接受候选) + 目标额 extra CE。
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
from torch import nn

sys.path.insert(0, str(Path(__file__).parent))
from addpoint_pair_data import EXTRA_CLASSES, PAIR_DIM, STATE_DIM, load  # noqa: E402

GROUP_STRIDE = 128


class AddPointPairNet(nn.Module):
    def __init__(self, state_dim: int = STATE_DIM, pair_dim: int = PAIR_DIM, hidden: int = 128, dropout: float = 0.1) -> None:
        super().__init__()
        self.state_enc = nn.Sequential(
            nn.Linear(state_dim, hidden), nn.LayerNorm(hidden), nn.GELU(), nn.Linear(hidden, hidden), nn.GELU(),
        )
        self.pair_enc = nn.Sequential(
            nn.Linear(pair_dim, hidden), nn.LayerNorm(hidden), nn.GELU(), nn.Linear(hidden, hidden), nn.GELU(),
        )
        self.fusion = nn.Sequential(
            nn.Linear(hidden * 2, hidden), nn.GELU(), nn.Dropout(dropout), nn.Linear(hidden, hidden), nn.GELU(),
        )
        self.select = nn.Linear(hidden, 1)
        self.extra = nn.Linear(hidden, EXTRA_CLASSES)

    def forward(self, state: torch.Tensor, pairs: torch.Tensor, mask: torch.Tensor):
        state_h = self.state_enc(state).unsqueeze(1).expand(-1, pairs.shape[1], -1)
        pair_h = self.pair_enc(pairs)
        fused = self.fusion(torch.cat([state_h, pair_h], dim=-1))
        logits = self.select(fused).squeeze(-1).masked_fill(~mask, -1e9)
        extra_logits = self.extra(fused)
        return logits, extra_logits


def split_by_game(game: np.ndarray, val_ratio: float, seed: int) -> tuple[np.ndarray, np.ndarray]:
    games = np.unique(game)
    rng = np.random.default_rng(seed)
    rng.shuffle(games)
    n_val = max(1, int(len(games) * val_ratio))
    val_games = set(games[:n_val].tolist())
    val_mask = np.isin(game, list(val_games))
    return np.where(~val_mask)[0], np.where(val_mask)[0]


def make_batches(idx: np.ndarray, mask: np.ndarray, batch_size: int, rng: np.random.Generator, shuffle: bool) -> list[np.ndarray]:
    lengths = mask[idx].sum(axis=1)
    order = np.argsort(lengths, kind='stable')
    sorted_idx = idx[order]
    batches = [sorted_idx[i:i + batch_size] for i in range(0, len(sorted_idx), batch_size)]
    if shuffle:
        perm = rng.permutation(len(batches))
        batches = [batches[i] for i in perm]
    return batches


def batch_tensors(data: dict, idx: np.ndarray, device: torch.device, max_pairs: int | None = None):
    mask_np = data['mask'][idx]
    if max_pairs is None:
        max_pairs = max(1, int(mask_np.sum(axis=1).max()))
    state = torch.from_numpy(data['state'][idx].astype(np.float32)).to(device)
    state = torch.clamp((state - torch.from_numpy(data['state_mean'])) / torch.from_numpy(data['state_std']), -8, 8)
    pairs_np = data['pairs'][idx, :max_pairs].astype(np.float32)
    pairs = torch.from_numpy(pairs_np).to(device)
    pairs = torch.clamp((pairs - torch.from_numpy(data['pair_mean'])) / torch.from_numpy(data['pair_std']), -8, 8)
    mask = torch.from_numpy(mask_np[:, :max_pairs].astype(bool)).to(device)
    y = torch.from_numpy(data['y'][idx, :max_pairs].astype(np.float32)).to(device)
    extra = torch.from_numpy(data['extra'][idx, :max_pairs].astype(np.int64)).to(device)
    is_skip = torch.from_numpy(data['is_skip'][idx, :max_pairs].astype(bool)).to(device)
    acceptable = torch.from_numpy(data['acceptable'][idx, :max_pairs].astype(bool)).to(device)
    sid = torch.from_numpy(data['pair_sid'][idx, :max_pairs].astype(np.int64)).to(device)
    remaining = data['remaining'][idx].astype(np.int32)
    return state, pairs, mask, y, extra, is_skip, acceptable, sid, remaining, pairs_np


def group_logsumexp(logits: torch.Tensor, mask: torch.Tensor, sid: torch.Tensor) -> torch.Tensor:
    batch = logits.shape[0]
    group = torch.arange(batch, device=logits.device).unsqueeze(1) * GROUP_STRIDE + sid
    flat_group = group[mask]
    flat_logits = logits[mask]
    max_per = torch.full((batch * GROUP_STRIDE,), -1e9, device=logits.device)
    max_per.scatter_reduce_(0, flat_group, flat_logits, reduce='amax', include_self=True)
    sumexp = torch.zeros(batch * GROUP_STRIDE, device=logits.device)
    sumexp.scatter_add_(0, flat_group, torch.exp(flat_logits - max_per[flat_group]))
    return max_per + torch.log(sumexp + 1e-9)


def run_epoch(model, data, idx, optimizer, batch_size, device, extra_weight, target_weight, rng, shuffle):
    model.train(shuffle)
    total = {'loss': 0.0, 'select': 0.0, 'extra': 0.0}
    count = 0
    for bidx in make_batches(idx, data['mask'], batch_size, rng, shuffle):
        max_pairs = max(1, int(data['mask'][bidx].sum(axis=1).max()))
        state, pairs, mask, y, extra, is_skip, acceptable, sid, remaining, _ = batch_tensors(data, bidx, device, max_pairs)
        logits, extra_logits = model(state, pairs, mask)
        lse_all = group_logsumexp(logits, mask, sid)
        lse_acc = group_logsumexp(logits, mask & acceptable, sid)
        group = torch.arange(len(bidx), device=device).unsqueeze(1) * GROUP_STRIDE + sid
        label = mask & (y > 0.5)
        per_group = lse_all[group[label]] - lse_acc[group[label]]
        label_skip = is_skip[label]
        weights = torch.where(label_skip, torch.ones_like(per_group), torch.full_like(per_group, target_weight))
        loss_select = (per_group * weights).sum() / weights.sum()
        positive = label & ~is_skip
        loss_extra = F.cross_entropy(extra_logits[positive], extra[positive]) if positive.any() else torch.zeros((), device=device)
        loss = loss_select + extra_weight * loss_extra
        if optimizer is not None:
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        total['loss'] += float(loss.detach()) * len(bidx)
        total['select'] += float(loss_select.detach()) * len(bidx)
        total['extra'] += float(loss_extra.detach()) * len(bidx)
        count += len(bidx)
    return {key: value / max(1, count) for key, value in total.items()}


@torch.no_grad()
def predict(model, data, idx, batch_size, device):
    model.eval()
    out = []
    for bidx in make_batches(idx, data['mask'], batch_size, np.random.default_rng(0), False):
        max_pairs = max(1, int(data['mask'][bidx].sum(axis=1).max()))
        state, pairs, mask, y, extra, is_skip, acceptable, sid, remaining, pairs_np = batch_tensors(data, bidx, device, max_pairs)
        logits, extra_logits = model(state, pairs, mask)
        out.append((
            bidx,
            logits.cpu().numpy(),
            extra_logits.argmax(dim=-1).cpu().numpy(),
            sid.cpu().numpy(),
            pairs_np,
            mask.cpu().numpy(),
            y.cpu().numpy(),
            extra.cpu().numpy(),
            is_skip.cpu().numpy(),
            acceptable.cpu().numpy(),
            remaining,
        ))
    return out


def decode_and_eval(predictions) -> dict:
    soldier_total = soldier_hit = target_total = target_hit = skip_total = skip_hit = 0
    acceptable_total = acceptable_hit = 0
    extra_total = extra_hit = 0
    phase_hit = phase_total = 0
    l1_sum = l1_den = 0
    amount_errors = []
    selected_total = 0
    for bidx, logits, extra_pred, sid, pairs_np, mask, y, extra, is_skip, acceptable, remaining in predictions:
        for b in range(len(bidx)):
            base = pairs_np[b][:, 1].astype(np.float32) * 32.0
            max_extra = np.round(pairs_np[b][:, 2].astype(np.float32) * 4.0).astype(np.int32)
            groups: dict[int, list[int]] = {}
            for j in np.where(mask[b])[0]:
                groups.setdefault(int(sid[b, j]), []).append(int(j))
            pred: dict[int, tuple[int, int]] = {}
            label: dict[int, tuple[int, int, int]] = {}
            acceptable_by_sid: dict[int, list[int]] = {}
            for s, rows in groups.items():
                best_row = rows[int(np.argmax([logits[b, j] for j in rows]))]
                if not bool(is_skip[b, best_row]):
                    amount = int(round(base[best_row])) + min(int(extra_pred[b, best_row]), int(max_extra[best_row]))
                    if amount > 0:
                        pred[s] = (best_row, amount)
                acceptable_by_sid[s] = [j for j in rows if acceptable[b, j]]
                label_rows = [j for j in rows if y[b, j] > 0.5]
                if label_rows:
                    lj = label_rows[0]
                    label[s] = (lj, 0 if bool(is_skip[b, lj]) else int(round(base[lj])) + int(extra[b, lj]), int(bool(is_skip[b, lj])))
            total = sum(item[1] for item in pred.values())
            if total > remaining[b]:
                for s in sorted(pred, key=lambda key: logits[b, pred[key][0]]):
                    if total <= remaining[b]:
                        break
                    cut = min(pred[s][1], total - remaining[b])
                    _, amount = pred[s]
                    pred[s] = (pred[s][0], amount - cut)
                    total -= cut
            selected_total += len(pred)
            for s, (lj, amount, is_skip_label) in label.items():
                soldier_total += 1
                acceptable_total += 1
                if is_skip_label:
                    skip_total += 1
                    hit = s not in pred
                    skip_hit += int(hit)
                else:
                    target_total += 1
                    acceptable_hit += int(s in pred and pred[s][0] in acceptable_by_sid.get(s, []))
                    hit = s in pred and pred[s][0] == lj
                    target_hit += int(hit)
                    if hit:
                        extra_total += 1
                        pred_extra = pred[s][1] - int(round(base[lj]))
                        extra_hit += int(pred_extra == int(extra[b, lj]))
                        amount_errors.append(abs(pred[s][1] - amount))
                if hit:
                    soldier_hit += 1
            if any(not is_skip_label for _, _, is_skip_label in label.values()):
                phase_total += 1
                if any((s in pred and pred[s][0] in acceptable_by_sid.get(s, [])) for s, (_, _, is_skip_label) in label.items() if not is_skip_label):
                    phase_hit += 1
            for s, (lj, amount, is_skip_label) in label.items():
                if is_skip_label:
                    continue
                l1_sum += abs(amount - pred.get(s, (lj, 0))[1])
                l1_den += max(1, int(remaining[b]))
    return {
        'soldier_acc': soldier_hit / max(1, soldier_total),
        'acceptable_acc': acceptable_hit / max(1, target_total),
        'target_acc': target_hit / max(1, target_total),
        'skip_acc': skip_hit / max(1, skip_total),
        'extra_acc': extra_hit / max(1, extra_total),
        'amount_mae': float(np.mean(amount_errors)) if amount_errors else 0.0,
        'phase_hit': phase_hit / max(1, phase_total),
        'l1_per_point': l1_sum / max(1, l1_den),
        'selected_per_phase': selected_total / max(1, sum(len(item[0]) for item in predictions)),
        'labeled_soldiers': soldier_total,
        'target_soldiers': target_total,
        'skip_soldiers': skip_total,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default='temp/addpoint/teacher-pairs-big.npz')
    parser.add_argument('--out', default='temp/addpoint/addpoint-pair-v3.pt')
    parser.add_argument('--epochs', type=int, default=40)
    parser.add_argument('--batch', type=int, default=64)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--hidden', type=int, default=128)
    parser.add_argument('--dropout', type=float, default=0.1)
    parser.add_argument('--val-ratio', type=float, default=0.1)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--threads', type=int, default=8)
    parser.add_argument('--extra-weight', type=float, default=0.5)
    parser.add_argument('--target-repeat', type=int, default=2)
    parser.add_argument('--target-weight', type=float, default=5.0)
    parser.add_argument('--patience', type=int, default=8)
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
        'pair_dim': int(data['pairs'].shape[2]),
        'target_phases': int(target_phase.sum()),
        'train_after_repeat': int(len(train_idx)),
    }, ensure_ascii=False))

    model = AddPointPairNet(state_dim=data['state'].shape[1], pair_dim=data['pairs'].shape[2], hidden=args.hidden, dropout=args.dropout).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)
    best = -math.inf
    best_metrics = {}
    best_epoch = -1
    log_path = Path(args.out).with_suffix('.log.jsonl')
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
                best_metrics = {'epoch': epoch, 'val': metrics, 'val_loss': val_loss}
                torch.save({
                    'state_dict': model.state_dict(),
                    'config': {'state_dim': data['state'].shape[1], 'pair_dim': data['pairs'].shape[2], 'hidden': args.hidden, 'dropout': args.dropout},
                    'state_mean': data['state_mean'], 'state_std': data['state_std'],
                    'pair_mean': data['pair_mean'], 'pair_std': data['pair_std'],
                    'metrics': best_metrics,
                }, args.out)
            if epoch - best_epoch >= args.patience:
                print(json.dumps({'early_stop': True, 'best_epoch': best_epoch}))
                break
    print(json.dumps({'best_epoch': best_epoch, 'best': best_metrics, 'out': args.out}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
