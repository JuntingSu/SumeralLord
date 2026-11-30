#!/usr/bin/env python
# w2_probe_cv.py — 按 line 分组的 W2 特征探针（纯 numpy 逻辑回归）
#
# 与 w2_probe.py 的区别：
#   - 默认 5 折 GroupKFold（按 events.jsonl 的 line 事件分组），避免同线泄漏；
#   - 同时报告“材料基线”（只用总兵力/据点/点数）与全特征，验证 W2 专项特征是否有增量；
#   - 评估干净测试集（W2 vs 确认负例）和真实分布（W2 vs unknown）。
import argparse
import glob
import json
import math
import os
import random
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import w2_probe as P  # noqa: E402


CORE_PREFIXES = (
    "dMarginNext",
    "dMarginNow",
    "dStrength",
    "dAdj",
    "dCounterMargin",
    "dKillableNow",
    "aStrength",
    "aHomeVulnerable",
    "emptyCover",
    "emptyPlant",
    "emptyUncovered",
    "emptyDPlanter",
    "dReachEmpty",
)

MATERIAL = [
    "turn",
    "aPoints",
    "dPoints",
    "dIncome",
    "aLinked",
    "dLinked",
    "aSoldiers",
    "dSoldiers",
    "aMovable",
    "dMovable",
    "aTotalStrength",
    "dTotalStrength",
    "strengthRatio",
    "aStrongholds",
    "dStrongholds",
    "strongholdDiff",
    "emptyCities",
]


def group_of(r):
    line = r.get("line", 0)
    key = line if line not in (0, None) else -int(r["node"])
    return f"{r.get('__file', '')}:{key}" 


def fold_assignment(rows, k, seed):
    groups = sorted({group_of(r) for r in rows})
    rng = random.Random(seed)
    rng.shuffle(groups)
    fold_of = {}
    for i, g in enumerate(groups):
        fold_of[g] = i % k
    return fold_of


def subset_matrix(rows, keys, all_keys):
    idx = [all_keys.index(k) for k in keys if k in all_keys]
    X, _ = P.build_matrix(rows)
    return X[:, idx], keys


def binary_xy(rows):
    X, keys = P.build_matrix(rows)
    y = np.array([1 if r["label"] == 1 else 0 for r in rows], dtype=np.float64)
    mask = np.array([r["label"] in (0, 1) for r in rows])
    return X[mask], y[mask], keys, mask


def fit_eval(train_rows, test_rows, feature_keys=None, seed=1, epochs=300, l2=1e-3, pos_weight=0.0):
    # 对齐特征列：用 train+test 的并集
    all_rows = train_rows + test_rows
    X_all, keys = P.build_matrix(all_rows)
    if feature_keys is not None:
        if callable(feature_keys):
            idx = [i for i, k in enumerate(keys) if feature_keys(k)]
        else:
            idx = [i for i, k in enumerate(keys) if k in feature_keys]
        X_all = X_all[:, idx]
        keys = [keys[i] for i in idx]

    n_tr = len(train_rows)
    Xtr_all, ytr_all = X_all[:n_tr], np.array([1 if r["label"] == 1 else 0 for r in train_rows])
    Xte_all, yte_all = X_all[n_tr:], np.array([1 if r["label"] == 1 else 0 for r in test_rows])
    tr_mask = np.array([r["label"] in (0, 1) for r in train_rows])
    te_mask = np.array([r["label"] in (0, 1) for r in test_rows])
    Xtr, ytr = Xtr_all[tr_mask], ytr_all[tr_mask]
    Xte, yte = Xte_all[te_mask], yte_all[te_mask]
    if len(ytr) == 0 or len(yte) == 0 or ytr.sum() == 0 or yte.sum() == 0:
        return None

    mu = Xtr.mean(axis=0)
    sd = Xtr.std(axis=0)
    sd[sd == 0] = 1.0
    Xtr = (Xtr - mu) / sd
    Xte = (Xte - mu) / sd

    pos = max(1, int(ytr.sum()))
    neg = len(ytr) - pos
    pw = pos_weight if pos_weight > 0 else math.sqrt(neg / pos)
    sw = np.where(ytr == 1, pw, 1.0)
    sw = sw / sw.mean()
    w, b = P.train_logreg(Xtr, ytr, sw, l2=l2, epochs=epochs, seed=seed)

    s_te = P.sigmoid(Xte @ w + b)
    clean = {
        "n": int(len(yte)),
        "pos": int(yte.sum()),
        "prevalence": float(yte.mean()),
        "roc_auc": P.roc_auc(yte, s_te),
        "pr_auc": P.average_precision(yte, s_te),
        "recall_at_p90": P.recall_at_precision(yte, s_te, 0.9),
        "best_f1": P.best_f1(yte, s_te),
    }

    unk_idx = [i for i, r in enumerate(test_rows) if r["label"] == -1]
    pos_idx = [i for i, r in enumerate(test_rows) if r["label"] == 1]
    real = None
    if unk_idx and pos_idx:
        yy = np.array([1] * len(pos_idx) + [0] * len(unk_idx))
        Xte_full = (Xte_all - mu) / sd
        ss = np.concatenate([P.sigmoid(Xte_full[pos_idx] @ w + b), P.sigmoid(Xte_full[unk_idx] @ w + b)])
        real = {
            "pos": len(pos_idx),
            "unknown": len(unk_idx),
            "roc_auc": P.roc_auc(yy, ss),
            "pr_auc": P.average_precision(yy, ss),
            "recall_at_p90": P.recall_at_precision(yy, ss, 0.9),
        }

    return {"clean": clean, "real": real, "keys": keys, "w": w, "b": b, "mu": mu, "sd": sd}


def agg(metrics, key, sub):
    vals = []
    for m in metrics:
        if m is None:
            continue
        v = m[sub].get(key) if m[sub] else None
        if v is not None and not (isinstance(v, float) and math.isnan(v)):
            vals.append(v)
    if not vals:
        return {"mean": float("nan"), "std": float("nan"), "n": 0}
    return {"mean": float(np.mean(vals)), "std": float(np.std(vals)), "n": len(vals)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--files", nargs="+", required=True)
    ap.add_argument("--out", default="")
    ap.add_argument("--folds", type=int, default=5)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--epochs", type=int, default=300)
    ap.add_argument("--l2", type=float, default=1e-3)
    ap.add_argument("--pos-weight", type=float, default=0.0)
    args = ap.parse_args()

    rows = P.load_rows(args.files)
    labels = {}
    for r in rows:
        labels[r["label"]] = labels.get(r["label"], 0) + 1
    print(f"loaded {len(rows)} rows, labels {labels}")

    fold_of = fold_assignment(rows, args.folds, args.seed)
    folds = [[] for _ in range(args.folds)]
    for r in rows:
        folds[fold_of[group_of(r)]].append(r)

    def core_selector(k):
        if k in MATERIAL:
            return True
        return any(k.startswith(p) for p in CORE_PREFIXES)

    full_metrics = []
    material_metrics = []
    core_metrics = []
    for fi in range(args.folds):
        test = folds[fi]
        train = [r for j, f in enumerate(folds) if j != fi for r in f]
        m = fit_eval(train, test, seed=args.seed + fi, epochs=args.epochs, l2=args.l2, pos_weight=args.pos_weight)
        mm = fit_eval(train, test, feature_keys=MATERIAL, seed=args.seed + fi, epochs=args.epochs, l2=args.l2, pos_weight=args.pos_weight)
        cm = fit_eval(train, test, feature_keys=core_selector, seed=args.seed + fi, epochs=args.epochs, l2=args.l2, pos_weight=args.pos_weight)
        full_metrics.append(m)
        material_metrics.append(mm)
        core_metrics.append(cm)
        if m:
            c = m["clean"]
            r = m["real"]
            print(
                f"fold {fi}: train {len(train)} test {len(test)} | clean pos {c['pos']} AUC {c['roc_auc']:.3f} AP {c['pr_auc']:.3f} R@P90 {c['recall_at_p90']:.3f}"
                + (f" | W2-vs-unknown AUC {r['roc_auc']:.3f} AP {r['pr_auc']:.3f}" if r else "")
            )

    report = {
        "files": args.files,
        "labels": labels,
        "folds": args.folds,
        "full": {
            "clean_roc_auc": agg(full_metrics, "roc_auc", "clean"),
            "clean_pr_auc": agg(full_metrics, "pr_auc", "clean"),
            "clean_recall_at_p90": agg(full_metrics, "recall_at_p90", "clean"),
            "real_roc_auc": agg(full_metrics, "roc_auc", "real"),
            "real_pr_auc": agg(full_metrics, "pr_auc", "real"),
            "real_recall_at_p90": agg(full_metrics, "recall_at_p90", "real"),
        },
        "material": {
            "clean_roc_auc": agg(material_metrics, "roc_auc", "clean"),
            "clean_pr_auc": agg(material_metrics, "pr_auc", "clean"),
            "clean_recall_at_p90": agg(material_metrics, "recall_at_p90", "clean"),
            "real_roc_auc": agg(material_metrics, "roc_auc", "real"),
            "real_pr_auc": agg(material_metrics, "pr_auc", "real"),
        },
        "core": {
            "clean_roc_auc": agg(core_metrics, "roc_auc", "clean"),
            "clean_pr_auc": agg(core_metrics, "pr_auc", "clean"),
            "clean_recall_at_p90": agg(core_metrics, "recall_at_p90", "clean"),
            "real_roc_auc": agg(core_metrics, "roc_auc", "real"),
            "real_pr_auc": agg(core_metrics, "pr_auc", "real"),
        },
    }
    print("\nfull clean PR-AUC", report["full"]["clean_pr_auc"])
    print("material clean PR-AUC", report["material"]["clean_pr_auc"])
    print("core clean PR-AUC", report["core"]["clean_pr_auc"])
    print("full real (W2 vs unknown) AUC", report["full"]["real_roc_auc"])
    print("material real AUC", report["material"]["real_roc_auc"])
    print("core real AUC", report["core"]["real_roc_auc"])

    # 全量模型系数（仅用于解释）
    full_m = fit_eval(rows, rows, seed=args.seed, epochs=args.epochs, l2=args.l2, pos_weight=args.pos_weight)
    if full_m:
        coefs = sorted(zip(full_m["w"], full_m["keys"]), key=lambda x: abs(x[0]), reverse=True)
        report["top_coefs"] = [(k, round(float(v), 4)) for v, k in coefs[:25]]
        report["model"] = {
            "keys": full_m["keys"],
            "w": [float(x) for x in full_m["w"]],
            "b": float(full_m["b"]),
            "mu": [float(x) for x in full_m["mu"]],
            "sd": [float(x) for x in full_m["sd"]],
        }
        print("top coefs", report["top_coefs"])

    if args.out:
        os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        print("wrote", args.out)


if __name__ == "__main__":
    main()
