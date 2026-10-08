# train_il.py — IL 监督训练（il-ppo 技术文档 §6 IL 管线）
#
# 分层交叉熵：L = CE(gate) + CE(candidate) + CE(amount)（amount 仅加点阶段拍）
# 段批：同长段分桶（LSTM 阶段边界重置 = 段边界）
# 退出判据①：验证集（留 10%）损失收敛（连续 no-improve 早停）
#
# 用法：
#   python train_il.py --cache-dir ../runs/il-cache --out ../runs/weights/il-checkpoint.pt
#     [--epochs 5] [--lr 1e-4] [--batch-segments 64] [--val-ratio 0.1] [--seed 0]
import argparse
import csv
import os
import random
import time

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from model import NumeralLordNetILPPO, CAND_CAP, AMOUNT_BIN_COUNT
from data import (
    cache_files,
    load_segments_file,
    load_segments,
    split_segments,
    bucket_segments,
    iter_buckets,
    is_val_segment,
)


def get_args() -> argparse.Namespace:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache-dir', default=os.path.join(script_dir, '..', 'runs', 'il-cache'))
    ap.add_argument('--out', default=os.path.join(script_dir, '..', 'runs', 'weights', 'il-checkpoint.pt'))
    ap.add_argument('--epochs', type=int, default=5)
    ap.add_argument('--lr', type=float, default=1e-4)
    ap.add_argument('--batch-segments', type=int, default=64)
    ap.add_argument('--val-ratio', type=float, default=0.1)
    ap.add_argument('--max-games', type=int, default=0, help='>0 时部分加载（调试）')
    ap.add_argument('--seed', type=int, default=0)
    return ap.parse_args()


def compute_losses(model: nn.Module, batch: dict[str, torch.Tensor], device: torch.device) -> tuple:
    gate_logits, cand_logits, amount_logits, value = model(
        batch['scalar'].to(device),
        batch['force'].to(device),
        batch['net'].to(device),
        batch['spatial'].to(device),
        batch['events'].to(device),
        batch['prev'].to(device),
        batch['cand'].to(device),
    )
    gate = batch['gate'].to(device).reshape(-1)
    valid = batch['valid'].to(device).reshape(-1)
    phase = batch['phase'].to(device).reshape(-1)

    l_gate = F.cross_entropy(gate_logits.reshape(-1, 2), gate)
    # candidate：标签在候选集且为 ACT 拍（SWITCH 拍无候选选择标签；gate=1 时候选槽可能为空）
    v_flat = valid & (gate == 0)
    if bool(v_flat.any()):
        l_cand = F.cross_entropy(
            cand_logits.reshape(-1, CAND_CAP)[v_flat],
            batch['cand_idx'].to(device).reshape(-1)[v_flat],
        )
    else:
        l_cand = gate.new_zeros(())
    # amount：加点阶段、标签有效、ACT 拍
    ap = (phase == 1) & v_flat
    if bool(ap.any()):
        l_amount = F.cross_entropy(
            amount_logits.reshape(-1, AMOUNT_BIN_COUNT)[ap],
            batch['amount_bin'].to(device).reshape(-1)[ap],
        )
    else:
        l_amount = gate.new_zeros(())
    return l_gate, l_cand, l_amount


@torch.no_grad()
def evaluate(model: nn.Module, buckets: dict[int, list], device: torch.device, batch_segments: int) -> dict:
    model.eval()
    sums = {'gate': 0.0, 'cand': 0.0, 'amount': 0.0}
    counts = {'gate': 0, 'cand': 0, 'amount': 0}
    for batch in iter_buckets(buckets, batch_segments, seed=0, shuffle=False):
        l_gate, l_cand, l_amount = compute_losses(model, batch, device)
        B, T = batch['gate'].shape
        n = B * T
        sums['gate'] += float(l_gate) * n
        counts['gate'] += n
        v = int((batch['valid'] & (batch['gate'] == 0)).sum())
        sums['cand'] += float(l_cand) * v
        counts['cand'] += v
        ap = int(((batch['phase'] == 1) & batch['valid'] & (batch['gate'] == 0)).sum())
        sums['amount'] += float(l_amount) * ap
        counts['amount'] += ap
    out = {k: sums[k] / max(1, counts[k]) for k in sums}
    out['total'] = out['gate'] + out['cand'] + out['amount']
    model.train()
    return out


def label_stats(segments: list) -> dict:
    """训练集标签分布（判据②行为检查的对比基线）"""
    n = sum(s.gate.shape[0] for s in segments)
    act = sum(int((s.gate == 0).sum()) for s in segments)
    sw = sum(int((s.gate == 1).sum()) for s in segments)
    # 动作类型：ACTION 拍按候选性质近似（cand_idx=0 是标签优先置顶 → 用 meta 无直接类型；
    # 分布用 gate + 相位近似：phase=1 的 ACT 拍为加点）
    ap = sum(int(((s.phase == 1) & (s.gate == 0)).sum()) for s in segments)
    mv = act - ap
    # amount bin 分布（加点拍）
    bins = np.zeros(AMOUNT_BIN_COUNT, dtype=np.int64)
    for s in segments:
        m = (s.phase == 1) & (s.valid == 1)
        if m.any():
            bins += np.bincount(s.amount_bin[m].astype(np.int64), minlength=AMOUNT_BIN_COUNT)
    return {'n': n, 'act': act, 'switch': sw, 'action_phase': mv, 'add_point_phase': ap, 'amount_bins': bins.tolist()}


def main() -> None:
    args = get_args()
    torch.manual_seed(args.seed)
    random.seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device('cpu')
    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)
    curve_path = os.path.join(out_dir, 'il-curve.csv')
    log_path = os.path.join(out_dir, 'train-il.log')

    t0 = time.time()
    files = cache_files(args.cache_dir)
    if not files:
        raise SystemExit(f'cache 目录为空: {args.cache_dir}')
    print(f'[il] cache 文件数={len(files)}（流式训练：val 集入内存，train 集逐文件即训即释放）')

    # 第一遍：收集 val 段（确定性 hash 10%）+ 标签分布统计
    val_segs: list = []
    for fname in files:
        segs = load_segments_file(args.cache_dir, fname)
        for s in segs:
            if is_val_segment(s, args.val_ratio, args.seed):
                val_segs.append(s)
        del segs
    if not val_segs:
        raise SystemExit('无验证段')
    n_val_records = sum(s.gate.shape[0] for s in val_segs)
    val_buckets = bucket_segments(val_segs)
    print(f'[il] 验证段={len(val_segs)} 拍数={n_val_records} 桶数={len(val_buckets)} 收集耗时={time.time()-t0:.1f}s')

    stats = label_stats(val_segs)
    print(
        f'[il] 标签分布(val 代表): ACT={stats["act"]} SWITCH={stats["switch"]} '
        f'(行动相位拍={stats["action_phase"]}, 加点相位拍={stats["add_point_phase"]})'
    )
    print(f'[il] amount bins 分布: {stats["amount_bins"]}')

    model = NumeralLordNetILPPO()
    print(f'[il] 模型参数量: {sum(p.numel() for p in model.parameters())/1e6:.2f}M')
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)

    with open(curve_path, 'w', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['epoch', 'train_gate', 'train_cand', 'train_amount', 'train_total',
                         'val_gate', 'val_cand', 'val_amount', 'val_total'])

    best_val = float('inf')
    best_epoch = -1
    patience = 3
    no_improve = 0
    global_step = 0

    with open(log_path, 'w') as logf:
        logf.write(f'cache_files={len(files)} val_segments={len(val_segs)} val_records={n_val_records}\n')
        logf.write(f'label_stats={stats}\n')

    for epoch in range(args.epochs):
        t_ep = time.time()
        model.train()
        sums = {'gate': 0.0, 'cand': 0.0, 'amount': 0.0, 'total': 0.0}
        counts = {'gate': 0, 'cand': 0, 'amount': 0}
        order = files[:]
        random.Random(args.seed + epoch + 1).shuffle(order)
        for fi, fname in enumerate(order):
            segs = load_segments_file(args.cache_dir, fname)
            train_segs = [s for s in segs if not is_val_segment(s, args.val_ratio, args.seed)]
            del segs
            if not train_segs:
                continue
            buckets = bucket_segments(train_segs)
            del train_segs
            for batch in iter_buckets(buckets, args.batch_segments, seed=args.seed + epoch * 1000 + fi):
                optimizer.zero_grad(set_to_none=True)
                l_gate, l_cand, l_amount = compute_losses(model, batch, device)
                total = l_gate + l_cand + l_amount
                total.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()
                B, T = batch['gate'].shape
                n = B * T
                sums['gate'] += float(l_gate) * n
                counts['gate'] += n
                v = int((batch['valid'] & (batch['gate'] == 0)).sum())
                sums['cand'] += float(l_cand) * v
                counts['cand'] += v
                ap = int(((batch['phase'] == 1) & batch['valid'] & (batch['gate'] == 0)).sum())
                sums['amount'] += float(l_amount) * ap
                counts['amount'] += ap
                global_step += 1
            del buckets
        train_avg = {k: sums[k] / max(1, counts[k]) for k in ('gate', 'cand', 'amount')}
        train_avg['total'] = train_avg['gate'] + train_avg['cand'] + train_avg['amount']

        val_avg = evaluate(model, val_buckets, device, args.batch_segments)
        el = time.time() - t_ep
        print(
            f'[il] epoch {epoch} 完成 耗时={el:.1f}s '
            f'train: gate={train_avg["gate"]:.4f} cand={train_avg["cand"]:.4f} amount={train_avg["amount"]:.4f} total={train_avg["total"]:.4f} | '
            f'val: gate={val_avg["gate"]:.4f} cand={val_avg["cand"]:.4f} amount={val_avg["amount"]:.4f} total={val_avg["total"]:.4f}'
        )
        with open(curve_path, 'a', newline='') as f:
            csv.writer(f).writerow(
                [epoch, f'{train_avg["gate"]:.5f}', f'{train_avg["cand"]:.5f}', f'{train_avg["amount"]:.5f}', f'{train_avg["total"]:.5f}',
                 f'{val_avg["gate"]:.5f}', f'{val_avg["cand"]:.5f}', f'{val_avg["amount"]:.5f}', f'{val_avg["total"]:.5f}']
            )
        with open(log_path, 'a') as logf:
            logf.write(f'epoch={epoch} train={train_avg} val={val_avg}\n')

        if val_avg['total'] < best_val - 1e-4:
            best_val = val_avg['total']
            best_epoch = epoch
            no_improve = 0
            torch.save(
                {
                    'config': {'d_model': model.d_model},
                    'state_dict': model.state_dict(),
                    'epoch': epoch,
                    'val_total': val_avg['total'],
                },
                args.out,
            )
            print(f'[il] 保存 checkpoint -> {args.out} (val_total={val_avg["total"]:.4f})')
        else:
            no_improve += 1
            if no_improve >= patience:
                print(f'[il] 早停：验证损失连续 {patience} epoch 未改善（best epoch={best_epoch} val={best_val:.4f}）')
                break

    print('==================== IL 训练完成 ====================')
    print(f'best val_total={best_val:.4f} @ epoch {best_epoch}')
    print(f'checkpoint: {args.out}')
    print(f'曲线: {curve_path}')


if __name__ == '__main__':
    main()
