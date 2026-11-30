"""加点后宏观价值模型：状态 + 目标均值/最大值 -> 胜负概率。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

sys.path.insert(0, str(Path(__file__).parent))


class ValueNet(nn.Module):
    def __init__(self, dim: int, hidden: int = 128, dropout: float = 0.1) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(dim, hidden), nn.LayerNorm(hidden), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden, hidden), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x).squeeze(-1)


def split_by_game(game: np.ndarray, val_ratio: float, seed: int) -> tuple[np.ndarray, np.ndarray]:
    games = np.unique(game)
    rng = np.random.default_rng(seed)
    rng.shuffle(games)
    n_val = max(1, int(len(games) * val_ratio))
    val = set(games[:n_val].tolist())
    mask = np.isin(game, list(val))
    return np.where(~mask)[0], np.where(mask)[0]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', default='temp/addpoint/value-after-big.npz')
    parser.add_argument('--out', default='action-planner/runs/addpoint/value-after.pt')
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--batch', type=int, default=128)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--hidden', type=int, default=128)
    parser.add_argument('--dropout', type=float, default=0.1)
    parser.add_argument('--val-ratio', type=float, default=0.2)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--threads', type=int, default=8)
    args = parser.parse_args()

    torch.set_num_threads(args.threads)
    d = np.load(args.data, allow_pickle=False)
    x = d['x'].astype(np.float32)
    x = np.clip((x - d['mean']) / d['std'], -8, 8)
    y = d['y'].astype(np.float32)
    train_idx, val_idx = split_by_game(d['game'], args.val_ratio, args.seed)
    print(json.dumps({'samples': len(y), 'train': len(train_idx), 'val': len(val_idx), 'dim': x.shape[1]}, ensure_ascii=False))

    model = ValueNet(x.shape[1], args.hidden, args.dropout)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    xt = torch.from_numpy(x)
    yt = torch.from_numpy((y + 1) / 2)
    best_auc = -1.0
    best = {}
    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(len(train_idx))
        total = 0.0
        for start in range(0, len(perm), args.batch):
            idx = train_idx[perm[start:start + args.batch].numpy()]
            logits = model(xt[idx])
            loss = F.binary_cross_entropy_with_logits(logits, yt[idx])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            total += float(loss) * len(idx)
        model.eval()
        with torch.no_grad():
            logits = model(xt[val_idx]).numpy()
        prob = 1 / (1 + np.exp(-logits))
        yv = y[val_idx]
        # AUC
        order = np.argsort(prob)
        ranks = np.empty_like(order)
        ranks[order] = np.arange(len(prob))
        pos = yv > 0
        n_pos = int(pos.sum())
        n_neg = len(yv) - n_pos
        auc = 0.5 if n_pos == 0 or n_neg == 0 else (ranks[pos].sum() - n_pos * (n_pos - 1) / 2) / (n_pos * n_neg)
        acc = float(((prob >= 0.5) == pos).mean())
        if auc > best_auc:
            best_auc = auc
            best = {'epoch': epoch, 'auc': float(auc), 'acc': acc, 'val': len(val_idx)}
            torch.save({
                'state_dict': model.state_dict(),
                'config': {'dim': int(x.shape[1]), 'hidden': args.hidden, 'dropout': args.dropout},
                'mean': d['mean'], 'std': d['std'], 'metrics': best,
            }, args.out)
        print(json.dumps({'epoch': epoch, 'loss': round(total / max(1, len(train_idx)), 4), 'auc': round(float(auc), 4), 'acc': round(acc, 4)}))
    print(json.dumps({'best': best, 'out': args.out}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
