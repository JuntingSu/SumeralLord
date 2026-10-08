# ppo.py — PPO 训练（自对弈 rollout → 段边界 GAE → 段批 PPO 更新）
#
# 用法：
#   python ppo.py --rollout-dir ../runs/ppo/rollout-000001 --out ../runs/ppo/weights/ppo.pt
#     [--epochs 4] [--lr 3e-4] [--gamma 0.9995] [--lam 0.95] [--clip 0.2]
#     [--entropy 0.01] [--vf-coef 0.5] [--minibatch-beats 4096] [--beta 0.9] [--seed 0]
#
# 数据：rollout 目录每局 game-XXXXXX.feat（IL cache 格式 v2，meta = 采样动作 + 段边界 +
#   GAE_CUT 事件切口标记）+ game-XXXXXX.rl（float32 N×6：gate_logp, cand_logp, amount_logp,
#   reward(=β×shaping+终局，已在 rollout 侧施加), value, done）
# 段（§5.2/§2.3）：LSTM 段 = 阶段边界切（min{阶段意图数,3}，短段保留不丢弃）；GAE 在
#   阶段边界 ∪ 事件切口 ∪ 局末处 bootstrap（切口只切 GAE，LSTM 跨切口连续）
# 超参（§5.3 已共识）：γ 0.9995、λ 0.95、epochs 4、lr 3e-4、clip 0.2、value 系数 0.5、
#   entropy 0.01、advantage batch z-score 必做、minibatch 4096 拍（变长段按长度分桶）
import argparse
import os
import random
import struct

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from model import NumeralLordNetILPPO, CAND_CAP, AMOUNT_BIN_COUNT, NET_FEATURES
from data import (
    read_cache_file,
    feats_to_segment,
)


def get_args() -> argparse.Namespace:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument('--rollout-dir', default=os.path.join(script_dir, '..', 'runs', 'ppo', 'rollout-000001'))
    ap.add_argument('--out', default=os.path.join(script_dir, '..', 'runs', 'ppo', 'weights', 'ppo.pt'))
    ap.add_argument('--epochs', type=int, default=4)
    ap.add_argument('--lr', type=float, default=3e-4)
    ap.add_argument('--gamma', type=float, default=0.9995)
    ap.add_argument('--lam', type=float, default=0.95)
    ap.add_argument('--clip', type=float, default=0.2)
    ap.add_argument('--entropy', type=float, default=0.01)
    ap.add_argument('--vf-coef', type=float, default=0.5)
    ap.add_argument('--minibatch-beats', type=int, default=4096, help='每批拍数（按段长分桶，批段数 = 4096//段长）')
    ap.add_argument('--beta', type=float, default=0.9, help='β 训练参数（rollout 侧已施加，此处仅记录到 checkpoint 元数据，§5.5）')
    ap.add_argument('--seed', type=int, default=0)
    return ap.parse_args()


RL_MAGIC = b'V4RLDATA'
RL_K = 6  # gate_logp, cand_logp, amount_logp, reward, value, done


def read_rl_file(path: str) -> np.ndarray:
    """读 .rl 伴生文件 → float32 (N, 6)"""
    with open(path, 'rb') as f:
        head = f.read(16)
        if len(head) < 16 or head[:8] != RL_MAGIC:
            raise ValueError(f'bad rl magic: {path}')
        n = struct.unpack('<I', head[12:16])[0]
        body = f.read(n * RL_K * 4)
        return np.frombuffer(body, dtype=np.float32).reshape(n, RL_K).copy()


class RLRecord:
    """一拍：Segment（T=1）+ rl 字段（logps/reward/value/done/adv/ret）+ 段/切口标记"""
    __slots__ = ('seg', 'logp_g', 'logp_c', 'logp_a', 'reward', 'value', 'done', 'adv', 'ret', 'is_seg_start', 'is_gae_cut')


def load_game(feat_path: str, rl_path: str) -> list[list[RLRecord]]:
    """读取一局 → 按段边界切段（阶段边界，短段保留不丢弃——min{阶段意图数,3}，§2.3/§5.2），
    段内保持原顺序（整局轨迹由段序拼接）。"""
    feats, meta = read_cache_file(feat_path)
    rl = read_rl_file(rl_path)
    n = feats.shape[0]
    assert n == rl.shape[0], f'{feat_path} 拍数不一致: feat={n} rl={rl.shape[0]}'
    segments: list[list[RLRecord]] = []
    cur: list[RLRecord] = []
    for i in range(n):
        seg = feats_to_segment(feats[i], meta[i])
        rec = RLRecord()
        rec.seg = seg
        rec.logp_g, rec.logp_c, rec.logp_a, rec.reward, rec.value, rec.done = (float(v) for v in rl[i])
        rec.adv = 0.0
        rec.ret = 0.0
        rec.is_seg_start = bool(meta[i, 4] == 1)
        rec.is_gae_cut = bool(meta[i, 7] == 1)
        if meta[i, 4] == 1 and cur:
            segments.append(cur)
            cur = []
        cur.append(rec)
    if cur:
        segments.append(cur)
    return segments


def compute_gae(game_segments: list[list[RLRecord]], gamma: float, lam: float) -> None:
    """整局 GAE：把段按序拼接为轨迹；在 阶段边界 ∪ 事件切口 ∪ 局末 处 bootstrap（§5.2：
    切口只切 GAE——切口的下一拍起新 GAE 链，事件奖励经 γλ 只向上游传播到切口前的段尾）。"""
    flat: list[RLRecord] = []
    for seg in game_segments:
        flat.extend(seg)
    T = len(flat)
    if T == 0:
        return
    advs = np.zeros(T, dtype=np.float64)
    last_adv = 0.0
    next_value = 0.0  # 局末 bootstrap（done 拍之后价值为 0）
    for t in reversed(range(T)):
        rec = flat[t]
        done = rec.done > 0.5
        # 链是否在此拍后终止：本拍是段尾（下一拍是段起点/事件切口）或本拍为局末
        if t + 1 < T:
            stop = done or flat[t + 1].is_seg_start or flat[t + 1].is_gae_cut
        else:
            stop = True  # 局末
        delta = rec.reward + gamma * next_value * (0.0 if done else 1.0) - rec.value
        last_adv = delta + gamma * lam * last_adv * (0.0 if stop else 1.0)
        advs[t] = last_adv
        next_value = rec.value
    for t, rec in enumerate(flat):
        rec.adv = float(advs[t])
        rec.ret = float(rec.value + advs[t])


def collate_segments(bucket: list[list[RLRecord]]) -> dict[str, torch.Tensor]:
    """同长段 → 批张量（含动作/logp/adv/ret）"""
    B = len(bucket)
    T = bucket[0][0].seg.gate.shape[0]
    out: dict[str, torch.Tensor] = {}
    for k, shape in (
        ('scalar', (B, T, 32)),
        ('force', (B, T, 8, 8)),
        ('net', (B, T, 4, NET_FEATURES)),
        ('spatial', (B, T, 18, 15, 17)),
        ('events', (B, T, 16, 22)),
        ('prev', (B, T, 12)),
        ('cand', (B, T, CAND_CAP, 12)),
    ):
        arr = np.stack([[rec.seg.__dict__[k][0] for rec in seg] for seg in bucket]).astype(np.float32) / 255.0
        out[k] = torch.from_numpy(arr)
    def col(name, dtype):
        return torch.from_numpy(
            np.stack([[getattr(rec.seg, name)[0] for rec in seg] for seg in bucket]).astype(dtype)
        )
    out['gate'] = col('gate', np.int64)
    out['cand_idx'] = col('cand_idx', np.int64)
    out['amount_bin'] = col('amount_bin', np.int64)
    out['valid'] = col('valid', np.bool_)
    out['phase'] = col('phase', np.int64)
    def rcol(name):
        return torch.from_numpy(
            np.stack([[getattr(rec, name) for rec in seg] for seg in bucket]).astype(np.float32)
        )
    out['logp_g'] = rcol('logp_g')
    out['logp_c'] = rcol('logp_c')
    out['logp_a'] = rcol('logp_a')
    out['adv'] = rcol('adv')
    out['ret'] = rcol('ret')
    return out


def ppo_losses(model: nn.Module, batch: dict[str, torch.Tensor], clip: float, entropy_coef: float, vf_coef: float, device: torch.device) -> dict:
    gate_logits, cand_logits, amount_logits, value = model(
        batch['scalar'].to(device), batch['force'].to(device), batch['net'].to(device),
        batch['spatial'].to(device), batch['events'].to(device), batch['prev'].to(device),
        batch['cand'].to(device),
    )
    B, T = batch['gate'].shape
    valid = batch['valid'].reshape(-1).bool()
    gate = batch['gate'].reshape(-1)
    phase = batch['phase'].reshape(-1)

    # 候选 logits 含 ±Inf 掩码槽，CE/熵前替换为有限大负值（避免 NaN）
    cand_all = torch.where(
        torch.isfinite(cand_logits.reshape(-1, CAND_CAP)),
        cand_logits.reshape(-1, CAND_CAP),
        torch.full_like(cand_logits.reshape(-1, CAND_CAP), -1e9),
    )

    # 策略头 logp（记录动作；子集头只对有效拍计算，散射回全长）
    new_lg = -F.cross_entropy(gate_logits.reshape(-1, 2), gate, reduction='none')
    new_lc = torch.zeros_like(new_lg)
    v_act = valid & (gate == 0)
    if bool(v_act.any()):
        new_lc[v_act] = -F.cross_entropy(
            cand_all[v_act],
            batch['cand_idx'].reshape(-1)[v_act],
            reduction='none',
        )
    new_la = torch.zeros_like(new_lg)
    ap = (phase == 1) & v_act
    if bool(ap.any()):
        new_la[ap] = -F.cross_entropy(
            amount_logits.reshape(-1, AMOUNT_BIN_COUNT)[ap],
            batch['amount_bin'].reshape(-1)[ap],
            reduction='none',
        )
    old_lg = batch['logp_g'].reshape(-1).to(device)
    old_lc = batch['logp_c'].reshape(-1).to(device)
    old_la = batch['logp_a'].reshape(-1).to(device)
    logp_new = new_lg + new_lc + new_la
    logp_old = old_lg + old_lc + old_la
    ratio = torch.exp(logp_new - logp_old)
    adv = batch['adv'].reshape(-1).to(device)
    adv = (adv - adv[valid].mean()) / (adv[valid].std() + 1e-8)
    adv_masked = torch.where(valid, adv, torch.zeros_like(adv))
    clipped = torch.clamp(ratio, 1 - clip, 1 + clip)
    policy_loss = -(torch.min(ratio, clipped) * adv_masked).mean()

    # 价值损失（valid 拍）
    ret = batch['ret'].reshape(-1).to(device)
    value_flat = value.reshape(-1)
    vf_loss = F.mse_loss(value_flat[valid], ret[valid])

    # 熵正则：gate + cand + amount 分布熵均值（cand 用已掩码的 cand_all）
    ent_g = F.softmax(gate_logits.reshape(-1, 2), dim=-1).mul(
        F.log_softmax(gate_logits.reshape(-1, 2), dim=-1)).sum(dim=-1)
    ent = -ent_g.mean()
    if bool(v_act.any()):
        log_p = F.log_softmax(cand_all[v_act], dim=-1)
        ent = ent - (torch.exp(log_p) * log_p).sum(dim=-1).mean()
    if bool(ap.any()):
        amt_v = amount_logits.reshape(-1, AMOUNT_BIN_COUNT)[ap]
        log_p = F.log_softmax(amt_v, dim=-1)
        ent = ent - (torch.exp(log_p) * log_p).sum(dim=-1).mean()

    total = policy_loss + vf_coef * vf_loss - entropy_coef * ent
    return {
        'total': total, 'policy': policy_loss, 'vf': vf_loss, 'entropy': ent,
        'mean_adv': float(adv[valid].mean()), 'mean_ret': float(ret[valid].mean()),
    }


def main() -> None:
    args = get_args()
    torch.manual_seed(args.seed)
    random.seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device('cpu')
    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)

    files = sorted(f for f in os.listdir(args.rollout_dir) if f.endswith('.feat'))
    if not files:
        raise SystemExit(f'rollout 目录为空: {args.rollout_dir}')
    print(f'[ppo] rollout 文件={len(files)} 局，加载并计算局级 GAE…')

    all_segments: list[list[RLRecord]] = []
    n_records = 0
    for fname in files:
        base = fname[:-5]
        game_segs = load_game(
            os.path.join(args.rollout_dir, fname),
            os.path.join(args.rollout_dir, base + '.rl'),
        )
        compute_gae(game_segs, args.gamma, args.lam)
        all_segments.extend(game_segs)
        n_records += sum(len(s) for s in game_segs)
    print(f'[ppo] 段={len(all_segments)} 拍={n_records}（段长<3 已丢弃）')

    # 按段长分桶（段 = list[RLRecord]，桶键 = 段内拍数）
    buckets = {}
    for seg in all_segments:
        L = len(seg)
        buckets.setdefault(L, []).append(seg)
    print(f'[ppo] 桶长分布: {sorted((k, len(v)) for k, v in buckets.items())[:12]} …')

    model = NumeralLordNetILPPO()
    print(f'[ppo] 模型参数量: {sum(p.numel() for p in model.parameters())/1e6:.2f}M')
    print(f'[ppo] 超参: gamma={args.gamma} lam={args.lam} lr={args.lr} epochs={args.epochs} vf-coef={args.vf_coef} entropy={args.entropy} minibatch-beats={args.minibatch_beats} beta={args.beta}')
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)

    for epoch in range(args.epochs):
        model.train()
        sums = {'policy': 0.0, 'vf': 0.0, 'entropy': 0.0, 'total': 0.0}
        n_batch = 0
        lens = sorted(buckets.keys())
        for L in lens:
            items = buckets[L]
            random.Random(args.seed + epoch * 1000 + L).shuffle(items)
            # minibatch 4096 拍（§5.3）：同长桶内每批段数 = 4096//段长（至少 1）
            bs = max(1, args.minibatch_beats // L)
            for i in range(0, len(items), bs):
                batch = collate_segments(items[i : i + bs])
                optimizer.zero_grad(set_to_none=True)
                losses = ppo_losses(model, batch, args.clip, args.entropy, args.vf_coef, device)
                losses['total'].backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()
                for k in sums:
                    sums[k] += float(losses[k])
                n_batch += 1
        print(
            f'[ppo] epoch {epoch} 批数={n_batch} '
            f'total={sums["total"]/max(1,n_batch):.4f} policy={sums["policy"]/max(1,n_batch):.4f} '
            f'vf={sums["vf"]/max(1,n_batch):.4f} entropy={sums["entropy"]/max(1,n_batch):.4f}'
        )

    torch.save(
        {
            'config': {'d_model': model.d_model},
            'state_dict': model.state_dict(),
            'epoch': args.epochs - 1,
            'hyper': {
                'gamma': args.gamma,
                'lam': args.lam,
                'lr': args.lr,
                'clip': args.clip,
                'entropy': args.entropy,
                'vf_coef': args.vf_coef,
                'beta': args.beta,  # β 档位显式状态（§5.5）
            },
            'rollout_dir': args.rollout_dir,
        },
        args.out,
    )
    print(f'[ppo] 保存 -> {args.out}')


if __name__ == '__main__':
    main()
