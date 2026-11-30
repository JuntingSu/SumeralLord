#!/usr/bin/env python
# w2_policy_train.py — 候选动作 ranker（W2 witness 行为克隆）
#
# 每个组：global 状态特征 + 候选动作特征；witness 选中候选为 y=1，其余 y=0。
# 模型对组内候选做 softmax，交叉熵训练。
#
# 输出：
#   - checkpoint .pt
#   - weights .json（TS 推理用：keys/mean/std/layers）
#   - metrics .json
import argparse
import glob
import json
import math
import os
import random

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


def load_rows(patterns):
    rows = []
    for pat in patterns:
        for path in glob.glob(pat):
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    r = json.loads(line)
                    r["__file"] = os.path.basename(path)
                    rows.append(r)
    return rows


def group_of(r):
    return f"{r.get('__file','')}:{r.get('line',0)}"


def split_rows(rows, seed=1, train_frac=0.7, val_frac=0.15):
    groups = sorted({group_of(r) for r in rows})
    rng = random.Random(seed)
    rng.shuffle(groups)
    n = len(groups)
    n_tr = max(1, int(n * train_frac))
    n_va = max(1, int(n * val_frac))
    if n_tr + n_va >= n:
        n_tr = max(1, n - 2)
        n_va = 1
    tr = set(groups[:n_tr])
    va = set(groups[n_tr : n_tr + n_va])
    te = set(groups[n_tr + n_va :])
    out = {"train": [], "val": [], "test": []}
    for r in rows:
        g = group_of(r)
        if g in tr:
            out["train"].append(r)
        elif g in va:
            out["val"].append(r)
        elif g in te:
            out["test"].append(r)
    return out


class Ranker(nn.Module):
    def __init__(self, d, hidden=128):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(d, hidden),
            nn.ReLU(),
            nn.Linear(hidden, hidden // 2),
            nn.ReLU(),
            nn.Linear(hidden // 2, 1),
        )

    def forward(self, x):
        return self.net(x).squeeze(-1)


def build_arrays(rows, global_keys, action_keys, mean=None, std=None):
    G = len(global_keys)
    A = len(action_keys)
    max_c = max(len(r["candidates"]) for r in rows)
    n = len(rows)
    X = np.zeros((n, max_c, G + A), dtype=np.float32)
    Y = np.zeros(n, dtype=np.int64)
    M = np.zeros((n, max_c), dtype=bool)
    for i, r in enumerate(rows):
        g = np.array([r["global"][j] for j in range(G)], dtype=np.float32)
        for j, c in enumerate(r["candidates"]):
            X[i, j, :G] = g
            X[i, j, G:] = np.array(c["f"], dtype=np.float32)
            M[i, j] = True
            if c["y"] == 1:
                Y[i] = j
    flat = np.nan_to_num(X[M], nan=0.0, posinf=0.0, neginf=0.0)
    X[M] = flat
    if mean is None:
        mean = flat.mean(axis=0)
        std = flat.std(axis=0)
        std[std == 0] = 1.0
    X[M] = (flat - mean) / std
    return X, Y, M, mean, std


def evaluate(model, X, Y, M):
    model.eval()
    with torch.no_grad():
        xb = torch.from_numpy(X)
        scores = model(xb)
        scores = scores.masked_fill(~torch.from_numpy(M), -1e9)
        rank = (scores > scores.gather(1, torch.from_numpy(Y).unsqueeze(1))).sum(dim=1)
        top1 = (rank == 0).float().mean().item()
        top3 = (rank < 3).float().mean().item()
        mrr = (1.0 / (rank.float() + 1)).mean().item()
    return {"n": int(len(Y)), "top1": top1, "top3": top3, "mrr": mrr}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--files", nargs="+", required=True)
    ap.add_argument("--out-prefix", required=True)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--epochs", type=int, default=120)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--hidden", type=int, default=128)
    args = ap.parse_args()

    rows = load_rows(args.files)
    print(f"loaded {len(rows)} groups")
    if not rows:
        return
    global_keys = rows[0]["globalKeys"]
    action_keys = rows[0]["actionKeys"]
    for r in rows:
        if r["globalKeys"] != global_keys or r["actionKeys"] != action_keys:
            raise SystemExit("global/action keys mismatch")
    spl = split_rows(rows, seed=args.seed)
    print({k: len(v) for k, v in spl.items()})

    Xtr, Ytr, Mtr, mean, std = build_arrays(spl["train"], global_keys, action_keys)
    Xva, Yva, Mva, _, _ = build_arrays(spl["val"], global_keys, action_keys, mean, std)
    Xte, Yte, Mte, _, _ = build_arrays(spl["test"], global_keys, action_keys, mean, std)

    device = torch.device("cpu")
    model = Ranker(len(global_keys) + len(action_keys), args.hidden).to(device)
    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    Xtr_t = torch.from_numpy(Xtr)
    Ytr_t = torch.from_numpy(Ytr)
    Mtr_t = torch.from_numpy(Mtr)
    n = len(Ytr)
    best_val = -1.0
    best_state = None
    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n)
        total_loss = 0.0
        for start in range(0, n, args.batch):
            idx = perm[start : start + args.batch]
            xb = Xtr_t[idx].to(device)
            yb = Ytr_t[idx].to(device)
            mb = Mtr_t[idx].to(device)
            scores = model(xb).masked_fill(~mb, -1e9)
            loss = F.cross_entropy(scores, yb)
            opt.zero_grad()
            loss.backward()
            opt.step()
            total_loss += loss.item() * len(idx)
        if epoch % 10 == 0 or epoch == args.epochs:
            va = evaluate(model, Xva, Yva, Mva)
            print(f"epoch {epoch} loss {total_loss / n:.4f} val {va}")
            if va["top1"] > best_val:
                best_val = va["top1"]
                best_state = {k: v.clone() for k, v in model.state_dict().items()}
    if best_state is not None:
        model.load_state_dict(best_state)

    te = evaluate(model, Xte, Yte, Mte)
    va = evaluate(model, Xva, Yva, Mva)
    print("val", va)
    print("test", te)

    # export
    os.makedirs(os.path.dirname(args.out_prefix) or ".", exist_ok=True)
    torch.save({"state_dict": model.state_dict(), "global_keys": global_keys, "action_keys": action_keys, "mean": mean, "std": std}, args.out_prefix + ".pt")
    layers = []
    for m in model.net:
        if isinstance(m, nn.Linear):
            layers.append({"w": m.weight.detach().cpu().tolist(), "b": m.bias.detach().cpu().tolist()})
    export = {
        "globalKeys": global_keys,
        "actionKeys": action_keys,
        "mean": mean.tolist(),
        "std": std.tolist(),
        "layers": layers,
        "metrics": {"val": va, "test": te},
    }
    with open(args.out_prefix + ".json", "w", encoding="utf-8") as f:
        json.dump(export, f, ensure_ascii=False, indent=2)
    with open(args.out_prefix + ".metrics.json", "w", encoding="utf-8") as f:
        json.dump({"val": va, "test": te, "train_groups": len(spl["train"]), "val_groups": len(spl["val"]), "test_groups": len(spl["test"])}, f, ensure_ascii=False, indent=2)
    print("wrote", args.out_prefix + ".json")


if __name__ == "__main__":
    main()
