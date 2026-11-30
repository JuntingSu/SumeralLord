# train_il.py — IL 监督训练（v3：双候选池，单一 CE 按 phase 路由）
#
# 损失 = 单一 CE：行动拍 → A 池候选头；加点拍 → P 池候选头（v3 双候选池，一拍只用一头）
# 段批：同长段分桶（LSTM 阶段边界重置 = 段边界）
# 退出判据①：验证集（留 10%）损失收敛（连续 no-improve 早停）
#
# 用法：
#   python train_il.py --cache-dir ../runs/il-cache --out ../runs/weights/il-checkpoint.pt
#     [--epochs 30] [--lr 1e-4] [--batch-segments 64] [--val-ratio 0.1] [--resume <ckpt>] [--seed 0]
import argparse
import csv
import os
import random
import time

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from model import NumeralLordNetILPPO, CAND_CAP
from data import (
    cache_files,
    load_segments_file,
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
    ap.add_argument('--epochs', type=int, default=30)
    ap.add_argument('--patience', type=int, default=3, help='验证损失连续 N 个 epoch 无改善即早停')
    ap.add_argument('--lr', type=float, default=1e-4)
    ap.add_argument('--batch-segments', type=int, default=64)
    ap.add_argument('--val-ratio', type=float, default=0.1)
    ap.add_argument('--max-games', type=int, default=0, help='>0 时部分加载（调试）')
    ap.add_argument('--resume', default='', help='从已有 checkpoint 加载权重续训（校验 d_model 与 state_dict 兼容性）')
    ap.add_argument('--seed', type=int, default=0)
    return ap.parse_args()


def suffix_path(p: str, suf: str) -> str:
    """在扩展名前插入后缀：a/b/c.pt + '-act' -> a/b/c-act.pt"""
    base, ext = os.path.splitext(p)
    return f'{base}{suf}{ext}'


def compute_losses(model: nn.Module, batch: dict[str, torch.Tensor], device: torch.device) -> tuple:
    """单一 CE：按 phase 路由到对应候选头（v3 双池，一拍只用一头）。返回 (l_act, l_add)。"""
    cand_A, cand_P, value = model(
        batch['scalar'].to(device),
        batch['force'].to(device),
        batch['net'].to(device),
        batch['spatial'].to(device),
        batch['events'].to(device),
        batch['prev'].to(device),
        batch['cand'].to(device),
    )
    cand_idx = batch['cand_idx'].to(device).reshape(-1)
    valid = batch['valid'].to(device).reshape(-1)
    phase = batch['phase'].to(device).reshape(-1)

    act = valid & (phase == 0)
    add = valid & (phase == 1)
    if bool(act.any()):
        l_act = F.cross_entropy(cand_A.reshape(-1, CAND_CAP)[act], cand_idx[act])
    else:
        l_act = cand_idx.new_zeros(())
    if bool(add.any()):
        l_add = F.cross_entropy(cand_P.reshape(-1, CAND_CAP)[add], cand_idx[add])
    else:
        l_add = cand_idx.new_zeros(())
    return l_act, l_add


@torch.no_grad()
def evaluate(model: nn.Module, buckets: dict[int, list], device: torch.device, batch_segments: int) -> dict:
    model.eval()
    sums = {'act': 0.0, 'add': 0.0}
    counts = {'act': 0, 'add': 0}
    for batch in iter_buckets(buckets, batch_segments, seed=0, shuffle=False):
        l_act, l_add = compute_losses(model, batch, device)
        B, T = batch['cand_idx'].shape
        valid = batch['valid']
        phase = batch['phase']
        na = int((valid & (phase == 0)).sum())
        nd = int((valid & (phase == 1)).sum())
        sums['act'] += float(l_act) * max(1, na)
        counts['act'] += na
        sums['add'] += float(l_add) * max(1, nd)
        counts['add'] += nd
    out = {k: sums[k] / max(1, counts[k]) for k in sums}
    out['total'] = out['act'] + out['add']
    model.train()
    return out


def label_stats(segments: list) -> dict:
    """训练集标签分布（v3：按相位拆分，无 gate/amount）"""
    n = sum(s.cand_idx.shape[0] for s in segments)
    valid = sum(int(s.valid.sum()) for s in segments)
    act = sum(int(((s.phase == 0) & (s.valid == 1)).sum()) for s in segments)
    add = sum(int(((s.phase == 1) & (s.valid == 1)).sum()) for s in segments)
    return {'n': n, 'valid': valid, 'action_phase': act, 'add_point_phase': add}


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
    n_val_records = sum(s.cand_idx.shape[0] for s in val_segs)
    val_buckets = bucket_segments(val_segs)
    print(f'[il] 验证段={len(val_segs)} 拍数={n_val_records} 桶数={len(val_buckets)} 收集耗时={time.time()-t0:.1f}s')

    stats = label_stats(val_segs)
    print(f'[il] 标签分布(val 代表): 有效={stats["valid"]} (行动相位拍={stats["action_phase"]}, 加点相位拍={stats["add_point_phase"]})')

    model = NumeralLordNetILPPO()
    print(f'[il] 模型参数量: {sum(p.numel() for p in model.parameters())/1e6:.2f}M')
    start_epoch = 0
    if args.resume:
        if not os.path.exists(args.resume):
            raise SystemExit(f'--resume checkpoint 不存在: {args.resume}')
        ck = torch.load(args.resume, map_location='cpu', weights_only=False)
        ck_d_model = ck.get('config', {}).get('d_model', model.d_model)
        if ck_d_model != model.d_model:
            raise SystemExit(f'--resume d_model 不匹配: checkpoint={ck_d_model} 模型={model.d_model}')
        missing, unexpected = model.load_state_dict(ck['state_dict'], strict=False)
        if missing or unexpected:
            raise SystemExit(f'--resume state_dict 不匹配: missing={missing} unexpected={unexpected}')
        start_epoch = ck.get('epoch', -1) + 1
        print(f'[il] 已从 {args.resume} 恢复权重（原 epoch={ck.get("epoch")} val_total={ck.get("val_total")}），从 epoch {start_epoch} 续训')
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)

    with open(curve_path, 'w', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['epoch', 'train_act', 'train_add', 'train_total',
                         'val_act', 'val_add', 'val_total'])

    # 两个候选池各自独立跟踪最优/停滞：val_total = val_act + val_add 会让任一池的噪声左右全局停止时机
    # （实测 val_add 抖动 ±0.5 而每 epoch 真实改善仅 0.05~0.1，曾导致 val_act 仍在变好时就被早停）
    best = {'act': float('inf'), 'add': float('inf'), 'total': float('inf')}
    best_epoch = {'act': -1, 'add': -1, 'total': -1}
    no_improve = {'act': 0, 'add': 0}
    patience = args.patience

    def save_ckpt(path: str, epoch: int, metrics: dict) -> None:
        torch.save(
            {
                'config': {'d_model': model.d_model},
                'state_dict': model.state_dict(),
                'epoch': epoch,
                'val_total': metrics['total'],
                'val_act': metrics['act'],
                'val_add': metrics['add'],
            },
            path,
        )

    with open(log_path, 'w') as logf:
        logf.write(f'cache_files={len(files)} val_segments={len(val_segs)} val_records={n_val_records}\n')
        logf.write(f'label_stats={stats}\n')

    for epoch in range(start_epoch, start_epoch + args.epochs):
        t_ep = time.time()
        model.train()
        sums = {'act': 0.0, 'add': 0.0, 'total': 0.0}
        counts = {'act': 0, 'add': 0}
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
                l_act, l_add = compute_losses(model, batch, device)
                total = l_act + l_add
                total.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()
                valid = batch['valid']
                phase = batch['phase']
                na = int((valid & (phase == 0)).sum())
                nd = int((valid & (phase == 1)).sum())
                sums['act'] += float(l_act.detach()) * max(1, na)
                counts['act'] += na
                sums['add'] += float(l_add.detach()) * max(1, nd)
                counts['add'] += nd
            del buckets
        train_avg = {k: sums[k] / max(1, counts[k]) for k in ('act', 'add')}
        train_avg['total'] = train_avg['act'] + train_avg['add']

        val_avg = evaluate(model, val_buckets, device, args.batch_segments)
        el = time.time() - t_ep
        print(
            f'[il] epoch {epoch} 完成 耗时={el:.1f}s '
            f'train: act={train_avg["act"]:.4f} add={train_avg["add"]:.4f} total={train_avg["total"]:.4f} | '
            f'val: act={val_avg["act"]:.4f} add={val_avg["add"]:.4f} total={val_avg["total"]:.4f}'
        )
        with open(curve_path, 'a', newline='') as f:
            csv.writer(f).writerow(
                [epoch, f'{train_avg["act"]:.5f}', f'{train_avg["add"]:.5f}', f'{train_avg["total"]:.5f}',
                 f'{val_avg["act"]:.5f}', f'{val_avg["add"]:.5f}', f'{val_avg["total"]:.5f}']
            )
        with open(log_path, 'a') as logf:
            logf.write(f'epoch={epoch} train={train_avg} val={val_avg}\n')

        improved = {k: val_avg[k] < best[k] - 1e-4 for k in ('act', 'add', 'total')}
        for k in ('act', 'add', 'total'):
            if improved[k]:
                best[k] = val_avg[k]
                best_epoch[k] = epoch
        # 主 checkpoint 仍按 val_total 选（保持既有下游路径不变）
        if improved['total']:
            save_ckpt(args.out, epoch, val_avg)
            print(f'[il] 保存 checkpoint -> {args.out} (val_total={val_avg["total"]:.4f})')
        # 分池最优 checkpoint：行动池 / 加点池各自的最优点可能不在同一 epoch
        for k, suf in (('act', '-act'), ('add', '-add')):
            if improved[k]:
                p_k = suffix_path(args.out, suf)
                save_ckpt(p_k, epoch, val_avg)
                print(f'[il] 保存 val_{k} 最优 -> {p_k} (val_{k}={val_avg[k]:.4f})')
        # 早停：行动池与加点池都停滞才算收敛；只有一边停滞时继续训练（另一边仍在变好）
        for k in ('act', 'add'):
            no_improve[k] = 0 if improved[k] else no_improve[k] + 1
        if no_improve['act'] >= patience and no_improve['add'] >= patience:
            print(
                f'[il] 早停：val_act 与 val_add 均连续 {patience} epoch 未改善'
                f'（act={best["act"]:.4f}@{best_epoch["act"]}  add={best["add"]:.4f}@{best_epoch["add"]}）'
            )
            break

    print('==================== IL 训练完成 ====================')
    print(
        f'best: act={best["act"]:.4f}@{best_epoch["act"]}  add={best["add"]:.4f}@{best_epoch["add"]}  '
        f'total={best["total"]:.4f}@{best_epoch["total"]}'
    )
    print(f'checkpoint: {args.out}（按 val_total）；分池最优: {suffix_path(args.out, "-act")} / {suffix_path(args.out, "-add")}')
    print(f'曲线: {curve_path}')


if __name__ == '__main__':
    main()
