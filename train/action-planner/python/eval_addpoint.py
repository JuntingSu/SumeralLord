"""离线评估 ADD_POINT checkpoint：阈值扫描、fill 消融、分桶指标、heuristic baseline。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).parent))
from addpoint_data import load  # noqa: E402
from addpoint_eval import (  # noqa: E402
    evaluate_allocations,
    normalize_state,
    normalize_targets,
    project_amounts,
    run_baselines,
    split_by_game,
)
from addpoint_model import AddPointNet  # noqa: E402


def load_model(path: str) -> tuple[AddPointNet, dict]:
    ckpt = torch.load(path, map_location='cpu', weights_only=False)
    cfg = ckpt['config']
    model = AddPointNet(
        state_dim=cfg['state_dim'],
        target_dim=cfg['target_dim'],
        amount_bins=cfg.get('amount_bins', 20),
        hidden=cfg['hidden'],
        layers=cfg['layers'],
        heads=cfg['heads'],
        dropout=cfg['dropout'],
    )
    model.load_state_dict(ckpt['state_dict'])
    model.eval()
    return model, ckpt


@torch.no_grad()
def predict(model: AddPointNet, data: dict, idx: np.ndarray, device: torch.device, batch_size: int = 512):
    prob_parts = []
    raw_parts = []
    for start in range(0, len(idx), batch_size):
        bidx = idx[start:start + batch_size]
        state = normalize_state(data['state'][bidx], data['state_mean'], data['state_std']).to(device)
        targets = normalize_targets(data['targets'][bidx], data['target_mean'], data['target_std']).to(device)
        mask = torch.from_numpy(data['mask'][bidx].astype(bool)).to(device)
        select_logit, amount_logits, value = model(state, targets, mask)
        prob_parts.append(torch.sigmoid(select_logit).cpu().numpy())
        raw_parts.append(amount_logits.argmax(dim=-1).cpu().numpy())
    return np.concatenate(prob_parts), np.concatenate(raw_parts)


def bucket_report(metrics_fn, buckets: dict[str, np.ndarray]) -> dict:
    out = {}
    for name, mask in buckets.items():
        if mask.sum() == 0:
            continue
        out[name] = metrics_fn(mask)
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkpoint', required=True)
    parser.add_argument('--data', default='temp/addpoint/addpoints.npz')
    parser.add_argument('--out', default='')
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--val-ratio', type=float, default=0.1)
    parser.add_argument('--thresholds', default='0.3,0.4,0.5,0.6,0.7')
    parser.add_argument('--batch', type=int, default=512)
    args = parser.parse_args()

    device = torch.device('cpu')
    data = load(args.data)
    _, val_idx = split_by_game(data['game'], args.val_ratio, args.seed)
    model, ckpt = load_model(args.checkpoint)
    bins = np.asarray(ckpt['amount_bins'], dtype=np.int32)
    prob, raw_bin = predict(model, data, val_idx, device, args.batch)
    raw_amount = bins[raw_bin].astype(np.int32)
    mask = data['mask'][val_idx].astype(bool)
    points = data['points'][val_idx].astype(np.int32)
    label = data['amount'][val_idx].astype(np.int32)

    results = {}
    for threshold in [float(x) for x in args.thresholds.split(',') if x.strip()]:
        for fill in (True, False):
            candidate = np.zeros_like(raw_amount)
            for b in range(raw_amount.shape[0]):
                idx = np.where(mask[b])[0]
                if len(idx) == 0:
                    continue
                selected = (prob[b] >= threshold) & mask[b]
                if not selected.any():
                    selected[idx[np.argmax(prob[b, idx])]] = True
                candidate[b] = np.where(selected, raw_amount[b], 0)
            amounts = project_amounts(candidate, prob, mask, points, fill=fill)
            key = f'policy_t{threshold:.1f}_fill{int(fill)}'
            results[key] = evaluate_allocations(amounts, label, mask, points)

    baselines = run_baselines(data, val_idx)
    best_key = max(results, key=lambda key: results[key]['sel_f1'] - results[key]['l1_per_point'])
    best_amounts = None
    # 重新生成 best 的分配矩阵用于分桶
    threshold = float(best_key.split('_t')[1].split('_')[0])
    fill = best_key.endswith('fill1')
    candidate = np.zeros_like(raw_amount)
    for b in range(raw_amount.shape[0]):
        idx = np.where(mask[b])[0]
        if len(idx) == 0:
            continue
        selected = (prob[b] >= threshold) & mask[b]
        if not selected.any():
            selected[idx[np.argmax(prob[b, idx])]] = True
        candidate[b] = np.where(selected, raw_amount[b], 0)
    best_amounts = project_amounts(candidate, prob, mask, points, fill=fill)

    point_buckets = {
        'points_1_8': points <= 8,
        'points_9_16': (points > 8) & (points <= 16),
        'points_17_32': (points > 16) & (points <= 32),
        'points_33_plus': points > 32,
    }
    target_counts = mask.sum(axis=1)
    target_buckets = {
        'targets_1_8': target_counts <= 8,
        'targets_9_16': (target_counts > 8) & (target_counts <= 16),
        'targets_17_32': (target_counts > 16) & (target_counts <= 32),
        'targets_33_plus': target_counts > 32,
    }
    turns = data['turn'][val_idx]
    turn_buckets = {
        'turn_1_5': turns <= 5,
        'turn_6_10': (turns > 5) & (turns <= 10),
        'turn_11_15': (turns > 10) & (turns <= 15),
        'turn_16_plus': turns > 15,
    }

    def metrics_for(sub: np.ndarray) -> dict:
        return evaluate_allocations(best_amounts[sub], label[sub], mask[sub], points[sub])

    feature_names = {
        'strength_x100': 4,
        'is_stronghold': 5,
        'coastal': 6,
        'openness': 8,
        'nearest_hostile_x20': 9,
        'adjacent_hostiles_x6': 12,
        'defense_deficit_x100': 15,
        'attack_threshold_x100': 16,
        'frontline': 20,
        'stronghold_threatened': 21,
    }
    targets_f32 = data['targets'][val_idx].astype(np.float32)

    def means(selector: np.ndarray) -> dict:
        selector = selector & mask
        if selector.sum() == 0:
            return {}
        out = {'count': int(selector.sum())}
        for name, index in feature_names.items():
            out[name] = float(targets_f32[..., index][selector].mean())
        return out

    behavior = {
        'model_selected': means(best_amounts > 0),
        'v1_selected': means(label > 0),
        'model_not_selected': means((best_amounts == 0) & mask),
    }

    report = {
        'checkpoint': args.checkpoint,
        'behavior': behavior,
        'rows': int(len(val_idx)),
        'sweep': results,
        'baselines': baselines,
        'best': {'key': best_key, 'metrics': results[best_key]},
        'buckets': {
            **{f'points/{k}': v for k, v in bucket_report(metrics_for, point_buckets).items()},
            **{f'targets/{k}': v for k, v in bucket_report(metrics_for, target_buckets).items()},
            **{f'turn/{k}': v for k, v in bucket_report(metrics_for, turn_buckets).items()},
        },
        'training_metrics': ckpt.get('metrics', {}),
    }
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text, encoding='utf8')
    print(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
