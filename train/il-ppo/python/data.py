# data.py — IL cache 加载与段批处理
#
# 二进制格式（env/format.ts）：header(64B) + N×record + 拍数(u32)
# 每拍：uint8 特征（scalar/force/net/spatial/events/prev/cand 按序）+ int16 meta×8
#   meta: gate, candIdx, amountBin, valid, segBoundary, phase, seat, gaeCut
#
# 切段：按 segBoundary（阶段边界）分组；短段保留不丢弃（min{阶段意图数,3}，§2.3/§5.2）。
import os
import random
import struct
from dataclasses import dataclass, field

import numpy as np
import torch

from model import (
    SCALAR_DIM,
    FORCE_CAP,
    FORCE_DIM,
    NET_CAP,
    NET_FEATURES,
    SPATIAL_CHANNELS,
    SPATIAL_ROWS,
    SPATIAL_COLS,
    EVENT_CAP,
    EVENT_DIM,
    PREV_DIM,
    CAND_CAP,
    CAND_DIM,
)

META_DIM = 8
HEADER_BYTES = 64
MAGIC = b'V4ILCACHE'
VERSION = 2  # v2：NET_FEATURES 101→133 + META_DIM 7→8（2026-10-08）

BYTES_PER_RECORD = (
    SCALAR_DIM
    + FORCE_CAP * FORCE_DIM
    + NET_CAP * NET_FEATURES
    + SPATIAL_CHANNELS * SPATIAL_ROWS * SPATIAL_COLS
    + EVENT_CAP * EVENT_DIM
    + PREV_DIM
    + CAND_CAP * CAND_DIM
) * 1 + META_DIM * 2


@dataclass
class Segment:
    """一个 LSTM 段（阶段边界内，短段保留）"""
    scalar: np.ndarray      # (T,32) uint8
    force: np.ndarray       # (T,8,8)
    net: np.ndarray         # (T,4,133)
    spatial: np.ndarray     # (T,18,15,17)
    events: np.ndarray      # (T,16,22)
    prev: np.ndarray        # (T,12)
    cand: np.ndarray        # (T,128,12)
    gate: np.ndarray        # (T,) int16
    cand_idx: np.ndarray    # (T,)
    amount_bin: np.ndarray  # (T,)
    valid: np.ndarray       # (T,) 1=标签在候选集
    phase: np.ndarray       # (T,) 0=ACTION 1=ADD_POINT
    seat: np.ndarray        # (T,)
    gae_cut: np.ndarray     # (T,) 1=事件切口后的新段第一拍（PPO 用，IL 恒 0）


def read_cache_file(path: str) -> tuple[np.ndarray, np.ndarray]:
    """读取一个 cache 文件 → (features uint8 (N, F), meta int16 (N, META_DIM))"""
    with open(path, 'rb') as f:
        head = f.read(HEADER_BYTES)
        if len(head) < HEADER_BYTES:
            return np.zeros((0, 0), np.uint8), np.zeros((0, 0), np.int16)
        if head[: len(MAGIC)] != MAGIC:
            raise ValueError(f'bad magic: {path}')
        version = struct.unpack('<H', head[12:14])[0]
        record_bytes = struct.unpack('<I', head[16:20])[0]
        if version != VERSION or record_bytes != BYTES_PER_RECORD:
            raise ValueError(f'version/record mismatch: {path} (v={version} rb={record_bytes} expect {VERSION}/{BYTES_PER_RECORD})')
        data = f.read()
        if len(data) < 4:
            return np.zeros((0, 0), np.uint8), np.zeros((0, 0), np.int16)
        n = struct.unpack('<I', data[-4:])[0]
        body = data[:-4]
        n2 = len(body) // record_bytes
        n = min(n, n2)
        if n <= 0:
            return np.zeros((0, 0), np.uint8), np.zeros((0, 0), np.int16)
        arr = np.frombuffer(body[: n * record_bytes], dtype=np.uint8).reshape(n, record_bytes)
        feat_bytes = record_bytes - META_DIM * 2
        feats = arr[:, :feat_bytes].copy()
        meta = arr[:, feat_bytes:].view(np.int16).reshape(n, META_DIM).copy()
        return feats, meta


def feats_to_segment(feats: np.ndarray, meta: np.ndarray) -> Segment:
    """一拍特征 → Segment（T=1 形式，供拼接）"""
    p = 0
    scalar = feats[p : p + SCALAR_DIM].reshape(1, SCALAR_DIM)
    p += SCALAR_DIM
    force = feats[p : p + FORCE_CAP * FORCE_DIM].reshape(1, FORCE_CAP, FORCE_DIM)
    p += FORCE_CAP * FORCE_DIM
    net = feats[p : p + NET_CAP * NET_FEATURES].reshape(1, NET_CAP, NET_FEATURES)
    p += NET_CAP * NET_FEATURES
    spatial = feats[p : p + SPATIAL_CHANNELS * SPATIAL_ROWS * SPATIAL_COLS].reshape(1, SPATIAL_CHANNELS, SPATIAL_ROWS, SPATIAL_COLS)
    p += SPATIAL_CHANNELS * SPATIAL_ROWS * SPATIAL_COLS
    events = feats[p : p + EVENT_CAP * EVENT_DIM].reshape(1, EVENT_CAP, EVENT_DIM)
    p += EVENT_CAP * EVENT_DIM
    prev = feats[p : p + PREV_DIM].reshape(1, PREV_DIM)
    p += PREV_DIM
    cand = feats[p : p + CAND_CAP * CAND_DIM].reshape(1, CAND_CAP, CAND_DIM)
    return Segment(
        scalar=scalar, force=force, net=net, spatial=spatial, events=events, prev=prev, cand=cand,
        gate=meta[0:1], cand_idx=meta[1:2], amount_bin=meta[2:3], valid=meta[3:4],
        phase=meta[5:6], seat=meta[6:7], gae_cut=meta[7:8],
    )


def cache_files(cache_dir: str) -> list[str]:
    return sorted(f for f in os.listdir(cache_dir) if f.endswith('.bin'))


def load_segments_file(cache_dir: str, fname: str) -> list[Segment]:
    """加载单个 cache 文件并按 segBoundary 切段（短段保留：min{阶段意图数,3}，§2.3）"""
    feats, meta = read_cache_file(os.path.join(cache_dir, fname))
    n = feats.shape[0]
    segments: list[Segment] = []
    if n == 0:
        return segments
    cur: Segment | None = None
    for i in range(n):
        if meta[i, 4] == 1:
            if cur is not None:
                segments.append(cur)
            cur = None
        seg = feats_to_segment(feats[i], meta[i])
        if cur is None:
            cur = seg
        else:
            for k in ('scalar', 'force', 'net', 'spatial', 'events', 'prev', 'cand'):
                cur.__dict__[k] = np.concatenate([cur.__dict__[k], seg.__dict__[k]], axis=0)
            for k in ('gate', 'cand_idx', 'amount_bin', 'valid', 'phase', 'seat', 'gae_cut'):
                cur.__dict__[k] = np.concatenate([cur.__dict__[k], seg.__dict__[k]], axis=0)
    if cur is not None:
        segments.append(cur)
    return segments


def load_segments(cache_dir: str, max_games: int = 0, seed: int = 0) -> list[Segment]:
    """加载全部 cache 文件并按 segBoundary 切段（段长 < 3 丢弃）。
    max_games>0：按固定种子随机打乱文件序，加载到游戏数上限（部分加载调试用）。"""
    files = cache_files(cache_dir)
    if max_games > 0 and len(files) > 1:
        random.Random(seed).shuffle(files)
    segments: list[Segment] = []
    games_loaded = 0
    for fname in files:
        segments.extend(load_segments_file(cache_dir, fname))
        games_loaded += 1
        if max_games > 0 and games_loaded >= max_games:
            break
    return segments


def is_val_segment(seg: Segment, val_ratio: float, seed: int) -> bool:
    """按段内容确定性 hash 划分验证集（跨 epoch 稳定；只用不含标签的字段——座次/相位/段长，
    避免标签信息泄漏进划分；val 集全量入内存，train 集流式）"""
    h = (seed * 1000003 + int(seg.seat[0]) * 101 + int(seg.phase[0]) * 503 + seg.gate.shape[0] * 17) & 0x7FFFFFFF
    return h % 100 < val_ratio * 100


def split_segments(segments: list[Segment], val_ratio: float = 0.1, seed: int = 0) -> tuple[list[Segment], list[Segment]]:
    """按段随机切分训练/验证（固定种子）"""
    rng = random.Random(seed)
    idx = list(range(len(segments)))
    rng.shuffle(idx)
    n_val = max(1, int(len(segments) * val_ratio))
    val_idx = set(idx[:n_val])
    train = [s for i, s in enumerate(segments) if i not in val_idx]
    val = [s for i, s in enumerate(segments) if i in val_idx]
    return train, val


# ---------- 段批（同长度分桶） ----------

def bucket_segments(segments: list[Segment]) -> dict[int, list[Segment]]:
    """按段长分桶（变长段按长度分桶 padding，文档 §6 PPO 同款策略）"""
    buckets: dict[int, list[Segment]] = {}
    for s in segments:
        T = s.gate.shape[0]
        buckets.setdefault(T, []).append(s)
    return buckets


def collate_bucket(bucket: list[Segment]) -> dict[str, torch.Tensor]:
    """同长段 → 张量批（B=段数, T=段长）"""
    B = len(bucket)
    T = bucket[0].gate.shape[0]
    out: dict[str, torch.Tensor] = {}
    for k, shape in (
        ('scalar', (B, T, SCALAR_DIM)),
        ('force', (B, T, FORCE_CAP, FORCE_DIM)),
        ('net', (B, T, NET_CAP, NET_FEATURES)),
        ('spatial', (B, T, SPATIAL_CHANNELS, SPATIAL_ROWS, SPATIAL_COLS)),
        ('events', (B, T, EVENT_CAP, EVENT_DIM)),
        ('prev', (B, T, PREV_DIM)),
        ('cand', (B, T, CAND_CAP, CAND_DIM)),
    ):
        arr = np.stack([s.__dict__[k] for s in bucket]).astype(np.float32) / 255.0
        out[k] = torch.from_numpy(arr)
    out['gate'] = torch.from_numpy(np.stack([s.gate for s in bucket]).astype(np.int64))
    out['cand_idx'] = torch.from_numpy(np.stack([s.cand_idx for s in bucket]).astype(np.int64))
    out['amount_bin'] = torch.from_numpy(np.stack([s.amount_bin for s in bucket]).astype(np.int64))
    out['valid'] = torch.from_numpy(np.stack([s.valid for s in bucket]).astype(np.bool_))
    out['phase'] = torch.from_numpy(np.stack([s.phase for s in bucket]).astype(np.int64))
    return out


def iter_buckets(buckets: dict[int, list[Segment]], batch_segments: int = 32, seed: int = 0, shuffle: bool = True):
    """遍历桶批：每桶内打乱、按 batch_segments 个段成批（同长）"""
    rng = random.Random(seed)
    lens = sorted(buckets.keys())
    for L in lens:
        items = buckets[L]
        if shuffle:
            rng.shuffle(items)
        for i in range(0, len(items), batch_segments):
            yield collate_bucket(items[i : i + batch_segments])
