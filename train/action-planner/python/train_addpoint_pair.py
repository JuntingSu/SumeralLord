"""训练 ADD_POINT 第二轮 pair 模型（搜索教师蒸馏）。

输入：state[31] + 候选对[P][22] + 每对的 soldier id。
输出：每对“是否被教师选中”的 logit + extra 0..4 分类。
解码：每兵取最高分对；阈值过滤；预算投影；剩余点数交给运行时 exposed fill。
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
    sid = data['pair_sid'][idx, :max_pairs]
    remaining = data['remaining'][idx].astype(np.int32)
    return state, pairs, mask, y, extra, sid, remaining, pairs_np


def run_epoch(model, data, idx, optimizer, batch_size, device, pos_weight, extra_weight, rng, shuffle):
    model.train(shuffle)
    total = {'loss': 0.0, 'select': 0.0, 'extra': 0.0}
    count = 0
    for bidx in make_batches(idx, data['mask'], batch_size, rng, shuffle):
        max_pairs = max(1, int(data['mask'][bidx].sum(axis=1).max()))
        state, pairs, mask, y, extra, sid, remaining, _ = batch_tensors(data, bidx, device, max_pairs)
        logits, extra_logits = model(state, pairs, mask)
        loss_sel = F.binary_cross_entropy_with_logits(logits[mask], y[mask], pos_weight=pos_weight)
        pos = mask & (y > 0.5)
        loss_extra = F.cross_entropy(extra_logits[pos], extra[pos]) if pos.any() else torch.zeros((), device=device)
        loss = loss_sel + extra_weight * loss_extra
        if optimizer is not None:
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        total['loss'] += float(loss.detach()) * len(bidx)
        total['select'] += float(loss_sel.detach()) * len(bidx)
        total['extra'] += float(loss_extra.detach()) * len(bidx)
        count += len(bidx)
    return {key: value / max(1, count) for key, value in total.items()}


@torch.no_grad()
def predict(model, data, idx, batch_size, device):
    model.eval()
    out = []
    for bidx in make_batches(idx, data['mask'], batch_size, np.random.default_rng(0), False):
        max_pairs = max(1, int(data['mask'][bidx].sum(axis=1).max()))
        state, pairs, mask, y, extra, sid, remaining, pairs_np = batch_tensors(data, bidx, device, max_pairs)
        logits, extra_logits = model(state, pairs, mask)
        prob = torch.sigmoid(logits).cpu().numpy()
        extra_pred = extra_logits.argmax(dim=-1).cpu().numpy()
        out.append((bidx, prob, extra_pred, sid, pairs_np, data['mask'][bidx, :max_pairs], data['y'][bidx, :max_pairs], data['extra'][bidx, :max_pairs], remaining))
    return out


def decode_and_eval(predictions, threshold: float) -> dict:
    pair_tp = pair_fp = pair_fn = 0
    soldiers_label = soldiers_hit = 0
    extra_hits = extra_total = 0
    l1_sum = l1_den = 0
    phase_hit = phase_total = 0
    amount_errors = []
    selected_total = 0
    for bidx, prob, extra_pred, sid, pairs_np, mask, y, extra, remaining in predictions:
        for b in range(len(bidx)):
            # pair-level
            pair_tp += int(((prob[b] >= threshold) & (y[b] > 0.5)).sum())
            pair_fp += int(((prob[b] >= threshold) & (y[b] <= 0.5) & mask[b]).sum())
            pair_fn += int(((prob[b] < threshold) & (y[b] > 0.5)).sum())
            # per soldier
            base = pairs_np[b][:, 1].astype(np.float32) * 32.0
            max_extra = np.round(pairs_np[b][:, 2].astype(np.float32) * 4.0).astype(np.int32)
            best = {}
            for j in np.where(mask[b])[0]:
                s = int(sid[b, j])
                p = float(prob[b, j])
                if s not in best or p > best[s][0]:
                    best[s] = (p, j)
            pred = {}
            for s, (p, j) in best.items():
                if p < threshold:
                    continue
                amount = int(round(base[j])) + min(int(extra_pred[b, j]), int(max_extra[j]))
                if amount <= 0:
                    continue
                pred[s] = (int(j), amount, p)
            selected_total += len(pred)
            # budget project: drop lowest prob if over
            total = sum(item[1] for item in pred.values())
            if total > remaining[b]:
                for s in sorted(pred, key=lambda key: pred[key][2]):
                    if total <= remaining[b]:
                        break
                    cut = min(pred[s][1], total - remaining[b])
                    _, amount, p = pred[s]
                    pred[s] = (pred[s][0], amount - cut, p)
                    total -= cut
            # label
            label_sids = {}
            for j in np.where(mask[b] & (y[b] > 0.5))[0]:
                s = int(sid[b, j])
                label_sids[s] = (j, int(round(base[j])) + int(extra[b, j]))
            for s, (j, amount) in label_sids.items():
                soldiers_label += 1
                if s in pred and pred[s][0] == j:
                    soldiers_hit += 1
                    extra_total += 1
                    pred_extra = pred[s][1] - int(round(base[j]))
                    if pred_extra == int(extra[b, j]):
                        extra_hits += 1
                    amount_errors.append(abs(pred[s][1] - amount))
            # phase-level: at least one label hit
            if label_sids:
                phase_total += 1
                if any(s in pred and pred[s][0] == j for s, (j, _) in label_sids.items()):
                    phase_hit += 1
            for s, (j, amount) in label_sids.items():
                l1_sum += abs(amount - pred.get(s, (j, 0, 0.0))[1])
                l1_den += max(1, int(remaining[b]))
    precision = pair_tp / max(1, pair_tp + pair_fp)
    recall = pair_tp / max(1, pair_tp + pair_fn)
    return {
        'pair_precision': precision,
        'pair_recall': recall,
        'pair_f1': 2 * precision * recall / max(1e-9, precision + recall),
        'soldier_target_acc': soldiers_hit / max(1, soldiers_label),
        'extra_acc': extra_hits / max(1, extra_total),
        'amount_mae': float(np.mean(amount_errors)) if amount_errors else 0.0,
        'phase_hit': phase_hit / max(1, phase_total),
        'l1_per_point': l1_sum / max(1, l1_den),
        'selected_per_phase': selected_total / max(1, sum(len(item[0]) for item in predictions)),
        'labeled_soldiers': soldiers_label,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default='temp/addpoint/teacher-pairs.npz')
    parser.add_argument('--out', default='temp/addpoint/addpoint-pair.pt')
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--batch', type=int, default=64)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--hidden', type=int, default=128)
    parser.add_argument('--dropout', type=float, default=0.1)
    parser.add_argument('--val-ratio', type=float, default=0.15)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--threads', type=int, default=8)
    parser.add_argument('--extra-weight', type=float, default=0.5)
    parser.add_argument('--pos-cap', type=float, default=25.0)
    parser.add_argument('--patience', type=int, default=10)
    args = parser.parse_args()

    torch.set_num_threads(args.threads)
    device = torch.device('cpu')
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    data = load(args.data)
    train_idx, val_idx = split_by_game(data['game'], args.val_ratio, args.seed)
    mask_train = data['mask'][train_idx]
    y_train = data['y'][train_idx]
    pos = int(((y_train > 0) & mask_train).sum())
    neg = int(mask_train.sum()) - pos
    pos_weight = torch.tensor(min(args.pos_cap, neg / max(1, pos)), dtype=torch.float32, device=device)
    print(json.dumps({
        'phases': int(len(data['game'])),
        'train': int(len(train_idx)),
        'val': int(len(val_idx)),
        'pairs': int(mask_train.sum()),
        'positives': pos,
        'pos_weight': float(pos_weight),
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
            train_loss = run_epoch(model, data, train_idx, optimizer, args.batch, device, pos_weight, args.extra_weight, rng, True)
            scheduler.step()
            val_loss = run_epoch(model, data, val_idx, None, args.batch, device, pos_weight, args.extra_weight, rng, False)
            preds = predict(model, data, val_idx, 128, device)
            metrics = decode_and_eval(preds, 0.5)
            score = metrics['soldier_target_acc'] + metrics['pair_f1'] - 0.1 * metrics['l1_per_point']
            row = {'epoch': epoch, 'train': train_loss, 'val': val_loss, 'metrics': metrics, 'score': score, 'seconds': round(time.time() - started, 2)}
            log.write(json.dumps(row, ensure_ascii=False) + '\n')
            log.flush()
            print(json.dumps({'epoch': epoch, 'sec': row['seconds'], 'val_loss': round(val_loss['loss'], 4), 'target_acc': round(metrics['soldier_target_acc'], 4), 'extra_acc': round(metrics['extra_acc'], 4), 'pair_f1': round(metrics['pair_f1'], 4), 'phase_hit': round(metrics['phase_hit'], 4), 'l1': round(metrics['l1_per_point'], 4)}))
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
