"""ADD_POINT 解码、离线指标与启发式 baseline。"""
from __future__ import annotations

import numpy as np
import torch

from addpoint_data import AMOUNT_BINS


def split_by_game(game: np.ndarray, val_ratio: float = 0.1, seed: int = 42) -> tuple[np.ndarray, np.ndarray]:
    games = np.unique(game)
    rng = np.random.default_rng(seed)
    rng.shuffle(games)
    n_val = max(1, int(len(games) * val_ratio))
    val_games = set(games[:n_val].tolist())
    val_mask = np.isin(game, list(val_games))
    return np.where(~val_mask)[0], np.where(val_mask)[0]


def normalize_state(state: np.ndarray, mean: np.ndarray, std: np.ndarray) -> torch.Tensor:
    x = torch.from_numpy(state.astype(np.float32))
    x = (x - torch.from_numpy(mean)) / torch.from_numpy(std)
    return torch.clamp(x, -8, 8)


def normalize_targets(targets: np.ndarray, mean: np.ndarray, std: np.ndarray) -> torch.Tensor:
    x = torch.from_numpy(targets.astype(np.float32))
    x = (x - torch.from_numpy(mean)) / torch.from_numpy(std)
    return torch.clamp(x, -8, 8)


def decode_batch(
    select_logit: torch.Tensor,
    amount_logits: torch.Tensor,
    mask: torch.Tensor,
    points: torch.Tensor,
    threshold: float = 0.5,
    fill: bool = True,
) -> tuple[np.ndarray, np.ndarray]:
    """返回 (selection_probability, 投影后的分配矩阵)。"""
    prob = torch.sigmoid(select_logit).detach().cpu().numpy()
    raw_bin = amount_logits.argmax(dim=-1).detach().cpu().numpy()
    mask_np = mask.detach().cpu().numpy().astype(bool)
    points_np = points.detach().cpu().numpy().astype(np.int32)
    raw_amount = AMOUNT_BINS[raw_bin].astype(np.int32)
    selected = (prob >= threshold) & mask_np
    # 每行至少选一个（argmax prob）
    for b in range(prob.shape[0]):
        if not selected[b].any():
            valid = np.where(mask_np[b])[0]
            if len(valid):
                selected[b, valid[np.argmax(prob[b, valid])]] = True
    amounts = np.where(selected, raw_amount, 0).astype(np.int32)
    projected = project_amounts(amounts, prob, mask_np, points_np, fill=fill)
    return prob, projected


def project_amounts(
    amounts: np.ndarray,
    prob: np.ndarray,
    mask: np.ndarray,
    points: np.ndarray,
    fill: bool = True,
) -> np.ndarray:
    """把分配量投影到预算：超支从低优先级削，剩余补到最高优先级。"""
    out = amounts.copy()
    for b in range(out.shape[0]):
        budget = int(points[b])
        valid = mask[b]
        total = int(out[b][valid].sum())
        if total > budget:
            idx = np.where(valid & (out[b] > 0))[0]
            if len(idx):
                order = idx[np.argsort(prob[b, idx])]  # 低概率先削
                excess = total - budget
                for i in order:
                    if excess <= 0:
                        break
                    cut = min(int(out[b, i]), excess)
                    out[b, i] -= cut
                    excess -= cut
        elif total < budget and fill:
            idx = np.where(valid)[0]
            if len(idx):
                picked = idx[out[b, idx] > 0]
                pool = picked if picked.size else idx
                best = pool[np.argmax(prob[b, pool])]
                out[b, best] += budget - total
    return out


def evaluate_allocations(pred: np.ndarray, label: np.ndarray, mask: np.ndarray, points: np.ndarray) -> dict:
    valid = mask.astype(bool)
    l1 = np.abs(pred - label).sum(axis=1) / np.maximum(1, points)
    budget_util = pred.sum(axis=1) / np.maximum(1, points)
    exact = ((pred == label) | ~valid).all(axis=1)
    nz_pred = (pred > 0).sum(axis=1)
    nz_label = (label > 0).sum(axis=1)
    # 只在 label>0 处比较金额
    nz = valid & (label > 0)
    amount_mae = np.abs(pred[nz] - label[nz]).mean() if nz.any() else 0.0
    amount_acc = (pred[nz] == label[nz]).mean() if nz.any() else 0.0
    # 选择指标（pred>0 vs label>0）
    tp = ((pred > 0) & (label > 0) & valid).sum()
    fp = ((pred > 0) & (label == 0) & valid).sum()
    fn = ((pred == 0) & (label > 0) & valid).sum()
    precision = tp / max(1, tp + fp)
    recall = tp / max(1, tp + fn)
    f1 = 2 * precision * recall / max(1e-9, precision + recall)
    top1 = 0
    for b in range(pred.shape[0]):
        idx = np.where(valid[b])[0]
        if len(idx) == 0:
            continue
        p_top = idx[np.argmax(pred[b, idx])]
        l_top = idx[np.argmax(label[b, idx])]
        if p_top == l_top:
            top1 += 1
    return {
        'l1_per_point': float(l1.mean()),
        'budget_util': float(budget_util.mean()),
        'exact': float(exact.mean()),
        'nz_mae': float(np.abs(nz_pred - nz_label).mean()),
        'amount_mae': float(amount_mae),
        'amount_acc': float(amount_acc),
        'sel_precision': float(precision),
        'sel_recall': float(recall),
        'sel_f1': float(f1),
        'top1_target': float(top1 / pred.shape[0]),
    }


# ---------- 启发式 baseline ----------

def baseline_uniform(mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    out = np.zeros(mask.shape, dtype=np.int32)
    for b in range(out.shape[0]):
        idx = np.where(mask[b])[0]
        if len(idx) == 0:
            continue
        p = int(points[b])
        base, rem = divmod(p, len(idx))
        out[b, idx] = base
        out[b, idx[:rem]] += 1
    return out


def largest_remainder(weights: np.ndarray, budget: int) -> np.ndarray:
    total = weights.sum()
    if total <= 0 or budget <= 0:
        return np.zeros_like(weights, dtype=np.int32)
    quotas = weights / total * budget
    base = np.floor(quotas).astype(np.int32)
    rem = budget - int(base.sum())
    if rem > 0:
        order = np.argsort(-(quotas - base))
        base[order[:rem]] += 1
    return base


def baseline_strength(targets: np.ndarray, mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    out = np.zeros(mask.shape, dtype=np.int32)
    for b in range(out.shape[0]):
        idx = np.where(mask[b])[0]
        if len(idx) == 0:
            continue
        weights = targets[b, idx, 4] * 100.0 + 1.0  # strength/100
        out[b, idx] = largest_remainder(weights, int(points[b]))
    return out


def baseline_deficit(targets: np.ndarray, mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    out = np.zeros(mask.shape, dtype=np.int32)
    for b in range(out.shape[0]):
        idx = np.where(mask[b])[0]
        if len(idx) == 0:
            continue
        remaining = int(points[b])
        deficit = targets[b, idx, 15] * 100.0
        threshold = targets[b, idx, 16] * 100.0
        strength = targets[b, idx, 4] * 100.0 + 1.0
        # 先补防守缺口
        for local in np.argsort(-deficit):
            if remaining <= 0:
                break
            give = min(int(round(deficit[local])), remaining)
            if give > 0:
                out[b, idx[local]] += give
                remaining -= give
        # 再补进攻阈值
        for local in np.argsort(-threshold):
            if remaining <= 0:
                break
            give = min(int(round(threshold[local])), remaining)
            if give > 0:
                out[b, idx[local]] += give
                remaining -= give
        # 剩余给前线/最强
        if remaining > 0:
            score = strength + 2.0 * targets[b, idx, 20] + targets[b, idx, 8] * 3.0
            out[b, idx[int(np.argmax(score))]] += remaining
    return out


def baseline_all_one(targets: np.ndarray, mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    out = np.zeros(mask.shape, dtype=np.int32)
    for b in range(out.shape[0]):
        idx = np.where(mask[b])[0]
        if len(idx) == 0:
            continue
        score = targets[b, idx, 15] + targets[b, idx, 16] + 0.01 * targets[b, idx, 4] + 0.1 * targets[b, idx, 8]
        out[b, idx[int(np.argmax(score))]] = int(points[b])
    return out


def run_baselines(data: dict, indices: np.ndarray) -> dict:
    mask = data['mask'][indices].astype(bool)
    points = data['points'][indices].astype(np.int32)
    label = data['amount'][indices].astype(np.int32)
    targets = data['targets'][indices].astype(np.float32)
    return {
        'uniform': evaluate_allocations(baseline_uniform(mask, points), label, mask, points),
        'strength': evaluate_allocations(baseline_strength(targets, mask, points), label, mask, points),
        'deficit': evaluate_allocations(baseline_deficit(targets, mask, points), label, mask, points),
        'all_one': evaluate_allocations(baseline_all_one(targets, mask, points), label, mask, points),
    }
