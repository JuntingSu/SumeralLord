#!/usr/bin/env python
# w2_probe.py — W2 特征探针（纯 numpy：逻辑回归 + 可选 MLP）
#
# 数据：w2-sample-dataset.ts 生成的 JSONL
#   label=1  W2 正例
#   label=0  负筛确认负例
#   label=2  W1（训练 W2 时排除）
#   label=-1 unknown（只用于评估排序，不参与训练）
#
# 评估：
#   - 按 line 分组切分，避免同一条枚举线泄漏；
#   - 干净测试集：W2 vs 确认负例（PR-AUC / ROC-AUC / Recall@P90）；
#   - 真实分布测试：W2 vs unknown（unknown 里只有约 0.5% 是 W2，AUC 近似可读）。
import argparse
import glob
import json
import math
import os
import random

import numpy as np


def load_rows(patterns):
    rows = []
    for pat in patterns:
        for path in glob.glob(pat):
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    text = line.strip()
                    if not text:
                        continue
                    r = json.loads(text)
                    r["__file"] = os.path.basename(path)
                    rows.append(r)
    return rows


def build_matrix(rows):
    keys = set()
    for r in rows:
        keys.update(r["features"].keys())
    keys = sorted(keys)
    X = np.zeros((len(rows), len(keys)), dtype=np.float64)
    for i, r in enumerate(rows):
        feats = r["features"]
        for j, k in enumerate(keys):
            v = feats.get(k, 0.0)
            if v is None or (isinstance(v, float) and math.isnan(v)):
                v = 0.0
            X[i, j] = float(v)
    return X, keys


def group_of(r):
    line = r.get("line", 0)
    key = line if line not in (0, None) else -int(r["node"])
    return f"{r.get('__file', '')}:{key}" 


def split_by_group(rows, seed=1, train_frac=0.7, val_frac=0.15):
    groups = sorted({group_of(r) for r in rows})
    rng = random.Random(seed)
    rng.shuffle(groups)
    n = len(groups)
    if n >= 5:
        n_train = max(1, int(n * train_frac))
        n_val = max(1, int(n * val_frac))
        if n_train + n_val >= n:
            n_train = max(1, n - 2)
            n_val = 1
        train_g = set(groups[:n_train])
        val_g = set(groups[n_train : n_train + n_val])
        test_g = set(groups[n_train + n_val :])
    else:
        # 分组太少时退化为按行随机切分（仅用于 smoke；正式数据应保证多线）
        rng2 = random.Random(seed)
        idx = list(range(len(rows)))
        rng2.shuffle(idx)
        n_train = int(len(rows) * train_frac)
        n_val = int(len(rows) * val_frac)
        train_g = set(idx[:n_train])
        val_g = set(idx[n_train : n_train + n_val])
        test_g = set(idx[n_train + n_val :])
        # 用行号作为 group，后续按 group_of 无法区分，这里直接按索引切
        order = {"train": set(idx[:n_train]), "val": set(idx[n_train : n_train + n_val]), "test": set(idx[n_train + n_val :])}
        return (
            [rows[i] for i in order["train"]],
            [rows[i] for i in order["val"]],
            [rows[i] for i in order["test"]],
        )
    train, val, test = [], [], []
    for r in rows:
        g = group_of(r)
        if g in train_g:
            train.append(r)
        elif g in val_g:
            val.append(r)
        elif g in test_g:
            test.append(r)
    return train, val, test


def sigmoid(z):
    z = np.clip(z, -40, 40)
    return 1.0 / (1.0 + np.exp(-z))


def train_logreg(X, y, sample_w, l2=1e-3, epochs=300, lr=0.02, batch=4096, seed=1):
    rng = np.random.default_rng(seed)
    n, d = X.shape
    w = np.zeros(d)
    b = 0.0
    mw = np.zeros(d)
    vw = np.zeros(d)
    mb = 0.0
    vb = 0.0
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step = 0
    idx_all = np.arange(n)
    for epoch in range(epochs):
        rng.shuffle(idx_all)
        for start in range(0, n, batch):
            idx = idx_all[start : start + batch]
            Xb = X[idx]
            yb = y[idx]
            wb = sample_w[idx]
            p = sigmoid(Xb @ w + b)
            err = (p - yb) * wb
            gw = Xb.T @ err / len(idx) + l2 * w
            gb = float(err.mean())
            step += 1
            mw = beta1 * mw + (1 - beta1) * gw
            vw = beta2 * vw + (1 - beta2) * (gw * gw)
            mb = beta1 * mb + (1 - beta1) * gb
            vb = beta2 * vb + (1 - beta2) * (gb * gb)
            mw_hat = mw / (1 - beta1**step)
            vw_hat = vw / (1 - beta2**step)
            mb_hat = mb / (1 - beta1**step)
            vb_hat = vb / (1 - beta2**step)
            w -= lr * mw_hat / (np.sqrt(vw_hat) + eps)
            b -= lr * mb_hat / (math.sqrt(vb_hat) + eps)
    return w, b


def roc_auc(y, s):
    y = np.asarray(y)
    s = np.asarray(s, dtype=np.float64)
    pos = y == 1
    neg = ~pos
    n_pos = int(pos.sum())
    n_neg = int(neg.sum())
    if n_pos == 0 or n_neg == 0:
        return float("nan")
    order = np.argsort(s, kind="mergesort")
    ranks = np.empty(len(s), dtype=np.float64)
    ranks[order] = np.arange(1, len(s) + 1)
    # average ranks for ties
    sorted_s = s[order]
    i = 0
    while i < len(sorted_s):
        j = i
        while j + 1 < len(sorted_s) and sorted_s[j + 1] == sorted_s[i]:
            j += 1
        if j > i:
            avg = (i + 1 + j + 1) / 2.0
            ranks[order[i : j + 1]] = avg
        i = j + 1
    sum_pos = ranks[pos].sum()
    return float((sum_pos - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg))


def average_precision(y, s):
    y = np.asarray(y)
    s = np.asarray(s, dtype=np.float64)
    order = np.argsort(-s, kind="mergesort")
    y = y[order]
    tp = 0
    fp = 0
    prev_recall = 0.0
    ap = 0.0
    total_pos = int(y.sum())
    if total_pos == 0:
        return float("nan")
    for i in range(len(y)):
        if y[i] == 1:
            tp += 1
        else:
            fp += 1
        recall = tp / total_pos
        precision = tp / (tp + fp)
        ap += (recall - prev_recall) * precision
        prev_recall = recall
    return float(ap)


def recall_at_precision(y, s, target=0.9):
    y = np.asarray(y)
    s = np.asarray(s, dtype=np.float64)
    order = np.argsort(-s, kind="mergesort")
    y = y[order]
    tp = 0
    fp = 0
    best = 0.0
    for i in range(len(y)):
        if y[i] == 1:
            tp += 1
        else:
            fp += 1
        if tp + fp == 0:
            continue
        prec = tp / (tp + fp)
        if prec >= target:
            best = max(best, tp / max(1, int(y.sum())))
    return float(best)


def best_f1(y, s):
    y = np.asarray(y)
    s = np.asarray(s, dtype=np.float64)
    order = np.argsort(-s, kind="mergesort")
    y = y[order]
    tp = 0
    fp = 0
    total_pos = int(y.sum())
    best = 0.0
    for i in range(len(y)):
        if y[i] == 1:
            tp += 1
        else:
            fp += 1
        if tp == 0:
            continue
        prec = tp / (tp + fp)
        rec = tp / max(1, total_pos)
        f1 = 2 * prec * rec / max(1e-9, prec + rec)
        if f1 > best:
            best = f1
    return float(best)


def subset(rows, label):
    return [i for i, r in enumerate(rows) if r["label"] == label]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--files", nargs="+", required=True)
    ap.add_argument("--out", default="")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--epochs", type=int, default=300)
    ap.add_argument("--l2", type=float, default=1e-3)
    ap.add_argument("--pos-weight", type=float, default=0.0, help="0=sqrt(neg/pos)")
    ap.add_argument("--mlp", action="store_true")
    args = ap.parse_args()

    rows = load_rows(args.files)
    print(f"loaded {len(rows)} rows")
    labels = {}
    for r in rows:
        labels[r["label"]] = labels.get(r["label"], 0) + 1
    print("labels", labels)

    train, val, test = split_by_group(rows, seed=args.seed)
    print(f"split: train {len(train)}, val {len(val)}, test {len(test)}")

    # 训练：只用 1 vs 0
    def xy(rs):
        X, _ = build_matrix(rs)
        y = np.array([1 if r["label"] == 1 else 0 for r in rs], dtype=np.float64)
        return X, y

    Xtr, ytr = xy(train)
    Xva, yva = xy(val)
    Xte, yte = xy(test)

    # 只用有定义的标签
    tr_mask = np.array([r["label"] in (0, 1) for r in train])
    va_mask = np.array([r["label"] in (0, 1) for r in val])
    te_mask = np.array([r["label"] in (0, 1) for r in test])
    Xtr, ytr = Xtr[tr_mask], ytr[tr_mask]
    Xva, yva = Xva[va_mask], yva[va_mask]
    Xte, yte = Xte[te_mask], yte[te_mask]
    print(f"train binary {len(ytr)} (pos {int(ytr.sum())}), val {len(yva)} (pos {int(yva.sum())}), test {len(yte)} (pos {int(yte.sum())})")

    # 标准化
    mu = Xtr.mean(axis=0)
    sd = Xtr.std(axis=0)
    sd[sd == 0] = 1.0
    Xtr = (Xtr - mu) / sd
    Xva = (Xva - mu) / sd
    Xte = (Xte - mu) / sd

    pos = max(1, int(ytr.sum()))
    neg = len(ytr) - pos
    pw = args.pos_weight if args.pos_weight > 0 else math.sqrt(neg / pos)
    print(f"pos_weight={pw:.2f} (pos={pos}, neg={neg})")
    sample_w = np.where(ytr == 1, pw, 1.0)
    sample_w = sample_w / sample_w.mean()

    w, b = train_logreg(Xtr, ytr, sample_w, l2=args.l2, epochs=args.epochs, seed=args.seed)

    def report(name, X, y):
        s = sigmoid(X @ w + b)
        out = {
            "n": int(len(y)),
            "pos": int(y.sum()),
            "prevalence": float(y.mean()) if len(y) else float("nan"),
            "roc_auc": roc_auc(y, s),
            "pr_auc": average_precision(y, s),
            "recall_at_p90": recall_at_precision(y, s, 0.9),
            "best_f1": best_f1(y, s),
        }
        print(name, {k: (round(v, 4) if isinstance(v, float) else v) for k, v in out.items()})
        return out

    metrics = {}
    metrics["val_clean"] = report("val clean", Xva, yva)
    metrics["test_clean"] = report("test clean", Xte, yte)

    # 真实分布：test W2 vs test unknown
    unk_idx = [i for i, r in enumerate(test) if r["label"] == -1]
    pos_idx = [i for i, r in enumerate(test) if r["label"] == 1]
    if unk_idx and pos_idx:
        Xall_test, _ = build_matrix(test)
        Xall_test = (Xall_test - mu) / sd
        yy = np.array([1] * len(pos_idx) + [0] * len(unk_idx))
        ss = np.concatenate([sigmoid(Xall_test[pos_idx] @ w + b), sigmoid(Xall_test[unk_idx] @ w + b)])
        metrics["test_w2_vs_unknown"] = {
            "pos": len(pos_idx),
            "unknown": len(unk_idx),
            "roc_auc": roc_auc(yy, ss),
            "pr_auc": average_precision(yy, ss),
            "recall_at_p90": recall_at_precision(yy, ss, 0.9),
        }
        print("test W2 vs unknown", {k: (round(v, 4) if isinstance(v, float) else v) for k, v in metrics["test_w2_vs_unknown"].items()})

    # 单特征 baseline（在 test clean 上）
    keys_all = sorted({k for r in rows for k in r["features"].keys()})
    best_single = []
    for j, k in enumerate(keys_all):
        s = Xte[:, j] if j < Xte.shape[1] else None
        if s is None:
            continue
        auc = roc_auc(yte, s)
        if not math.isnan(auc):
            best_single.append((abs(auc - 0.5), auc, k))
    best_single.sort(reverse=True)
    print("top single features", [(k, round(a, 3)) for _, a, k in best_single[:10]])

    # 系数 top
    coefs = sorted(zip(w, keys_all), key=lambda x: abs(x[0]), reverse=True)
    top_coef = [(k, round(float(v), 4)) for v, k in coefs[:20]]
    print("top coefs", top_coef)

    result = {
        "files": args.files,
        "seed": args.seed,
        "labels": labels,
        "split": {"train": len(train), "val": len(val), "test": len(test)},
        "metrics": metrics,
        "top_single_features": [(k, float(a)) for _, a, k in best_single[:20]],
        "top_coefs": top_coef,
        "pos_weight": pw,
    }
    if args.out:
        os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
        print("wrote", args.out)


if __name__ == "__main__":
    main()
