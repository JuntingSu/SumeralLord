# model.py — il-ppo 网络：多编码器 + LSTM 核 + 双候选头（v3，2026-10-09 改进方案）
#
# 观测（段批 B×T）：
#   scalar  (B,T,32)     全局标量
#   force   (B,T,8,8)    势力 token（容量 8）
#   net     (B,T,4,133)  连兵网络 token（容量 4，含割集/据点距离）
#   spatial (B,T,18,15,17) 空间平面（CNN 编码）
#   events  (B,T,16,22)  最近事件（tile 地址）
#   prev    (B,T,12)     前动作
#   cand    (B,T,128,23) 候选动作（双池统一 23 维：A 池行动 20 有效 / P 池加点 18 有效）
#
# 输出（v3：gate/amount 头删除，双候选头按 phase 路由，一拍只用一头）：
#   cand_logits_A (B,T,128)  行动池：MOVE/ATTACK (from,to) + SWITCH 槽
#   cand_logits_P (B,T,128)  加点池：(坐标, 档位) 组合 + SWITCH 槽
#   value         (B,T)      （PPO 用，IL 不监督）
#
# 超参（2026-10-07 共识）：token_dim 128、transformer 3 层 × 4 头、空间 48 通道、
#   LSTM 256、解码器 256。
import math

import torch
from torch import nn
import torch.nn.functional as F

# 与 env/format.ts 一一对应
SCALAR_DIM = 32
FORCE_CAP = 8
FORCE_DIM = 8
NET_CAP = 4
NET_FEATURES = 133
SPATIAL_CHANNELS = 18
SPATIAL_ROWS = 15
SPATIAL_COLS = 17
EVENT_CAP = 16
EVENT_DIM = 22
PREV_DIM = 12
CAND_CAP = 128
CAND_DIM = 23
AMOUNT_BIN_COUNT = 6


class SpatialEncoder(nn.Module):
    """空间平面 CNN：显式平面 → 48 通道 → 全局池化"""

    def __init__(self, in_channels: int, channels: int = 48, d_model: int = 128):
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(in_channels, channels, 3, padding=1),
            nn.GELU(),
            nn.Conv2d(channels, channels, 3, padding=1),
            nn.GELU(),
            nn.Conv2d(channels, channels, 3, padding=1),
            nn.GELU(),
        )
        self.pool = nn.AdaptiveAvgPool2d(1)
        self.proj = nn.Linear(channels, d_model)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B,T,C,H,W)
        B, T, C, H, W = x.shape
        x = x.reshape(B * T, C, H, W)
        x = self.conv(x)
        x = self.pool(x).flatten(1)
        x = self.proj(x)
        return x.reshape(B, T, -1)


class EventsEncoder(nn.Module):
    """事件编码器：逐事件 MLP → 有效事件 masked mean 聚合"""

    def __init__(self, event_dim: int, event_cap: int, d_model: int = 128):
        super().__init__()
        self.mlp = nn.Sequential(
            nn.Linear(event_dim, 64),
            nn.GELU(),
            nn.Linear(64, d_model),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B,T,E,K)；有效掩码在原始输入上判定（全 0 = 无效填充槽）
        B, T, E, K = x.shape
        mask = (x.abs().sum(-1, keepdim=True) > 0).float()  # (B,T,E,1)
        x2 = self.mlp(x.reshape(B * T * E, K)).reshape(B, T, E, -1)
        denom = mask.sum(dim=2).clamp(min=1)
        return (x2 * mask).sum(dim=2) / denom  # (B,T,d)


class TokenEncoder(nn.Module):
    """势力 + 连兵网络 token → 关系 transformer（3 层 × 4 头）"""

    def __init__(self, force_dim: int, net_features: int, d_model: int = 128, layers: int = 3, heads: int = 4, dropout: float = 0.1):
        super().__init__()
        self.force_proj = nn.Linear(force_dim, d_model)
        self.net_proj = nn.Linear(net_features, d_model)
        # token 类型 embedding（force=0, net=1）
        self.type_emb = nn.Embedding(2, d_model)
        enc_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=heads,
            dim_feedforward=d_model * 4,
            dropout=dropout,
            activation='gelu',
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(enc_layer, num_layers=layers)

    def forward(self, force: torch.Tensor, net: torch.Tensor) -> torch.Tensor:
        # force: (B,T,8,8)  net: (B,T,4,101)
        B, T = force.shape[:2]
        f = self.force_proj(force)  # (B,T,8,d)
        n = self.net_proj(net)  # (B,T,4,d)
        ft = self.type_emb(torch.zeros(B, T, FORCE_CAP, dtype=torch.long, device=force.device))
        nt = self.type_emb(torch.ones(B, T, NET_CAP, dtype=torch.long, device=force.device))
        f = f + ft
        n = n + nt
        # 有效掩码：force token 用标记位 [7]；net token 用成员数 [1]（量化后 >0 即有效）
        f_valid = force[..., 7:8] > 0.5
        n_valid = net[..., 1:2] > 0.01
        mask = torch.cat([f_valid, n_valid], dim=2)  # (B,T,12,1)
        mask = mask.squeeze(-1)  # (B,T,12)
        tokens = torch.cat([f, n], dim=2)  # (B,T,12,d)
        x = tokens.reshape(B * T, FORCE_CAP + NET_CAP, -1)
        m = mask.reshape(B * T, FORCE_CAP + NET_CAP)
        x = self.encoder(x, src_key_padding_mask=~m.bool())
        # 聚合：取所有有效 token 的 mean（简单、与候选指针解耦）
        out = (x * m.unsqueeze(-1)).sum(dim=1) / m.sum(dim=1, keepdim=True).clamp(min=1)
        return out.reshape(B, T, -1)


class NumeralLordNetILPPO(nn.Module):
    def __init__(
        self,
        d_model: int = 128,
        token_layers: int = 3,
        token_heads: int = 4,
        spatial_channels: int = 48,
        lstm_hidden: int = 256,
        decoder_dim: int = 256,
        dropout: float = 0.1,
    ):
        super().__init__()
        self.d_model = d_model
        # 编码器
        self.scalar_enc = nn.Sequential(nn.Linear(SCALAR_DIM, d_model), nn.LayerNorm(d_model))
        self.token_enc = TokenEncoder(FORCE_DIM, NET_FEATURES, d_model, token_layers, token_heads, dropout)
        self.spatial_enc = SpatialEncoder(SPATIAL_CHANNELS, spatial_channels, d_model)
        self.events_enc = EventsEncoder(EVENT_DIM, EVENT_CAP, d_model)
        self.prev_enc = nn.Sequential(nn.Linear(PREV_DIM, d_model), nn.GELU())
        # 融合 + LSTM 核
        self.fuse = nn.Sequential(nn.Linear(d_model * 5, lstm_hidden), nn.GELU(), nn.Dropout(dropout))
        self.lstm = nn.LSTM(lstm_hidden, lstm_hidden, batch_first=True)
        # 解码器
        self.decoder = nn.Sequential(
            nn.Linear(lstm_hidden, decoder_dim),
            nn.GELU(),
            nn.LayerNorm(decoder_dim),
            nn.Dropout(dropout),
        )
        # 双候选头（v3）：A=行动池 / P=加点池，各自 query/proj（共享 decoder 输出）
        self.cand_query_A = nn.Linear(decoder_dim, d_model)
        self.cand_proj_A = nn.Linear(CAND_DIM, d_model)
        self.cand_query_P = nn.Linear(decoder_dim, d_model)
        self.cand_proj_P = nn.Linear(CAND_DIM, d_model)
        self.value_head = nn.Sequential(nn.Linear(decoder_dim, 32), nn.GELU(), nn.Linear(32, 1))

    def forward(
        self,
        scalar: torch.Tensor,   # (B,T,32)
        force: torch.Tensor,    # (B,T,8,8)
        net: torch.Tensor,      # (B,T,4,133)
        spatial: torch.Tensor,  # (B,T,18,15,17)
        events: torch.Tensor,   # (B,T,16,22)
        prev: torch.Tensor,     # (B,T,12)
        cand: torch.Tensor,     # (B,T,128,23)
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        B, T = scalar.shape[:2]
        s = self.scalar_enc(scalar)
        t = self.token_enc(force, net)
        sp = self.spatial_enc(spatial)
        ev = self.events_enc(events)
        pv = self.prev_enc(prev)
        fused = self.fuse(torch.cat([s, t, sp, ev, pv], dim=-1))  # (B,T,256)
        h, _ = self.lstm(fused)  # (B,T,256)
        d = self.decoder(h)
        value = self.value_head(d).squeeze(-1)  # 原始标量，不钳制
        # 候选指针：query 与候选 token 点乘（无效候选槽 -inf）；A/P 两池各算
        cand_A = self._cand_logits(d, self.cand_query_A, self.cand_proj_A, cand)
        cand_P = self._cand_logits(d, self.cand_query_P, self.cand_proj_P, cand)
        return cand_A, cand_P, value

    def _cand_logits(self, d: torch.Tensor, query: nn.Linear, proj: nn.Linear, cand: torch.Tensor) -> torch.Tensor:
        q = query(d)  # (B,T,128)
        c = proj(cand)  # (B,T,128,128)
        logits = (q.unsqueeze(2) * c).sum(-1)  # (B,T,128)
        # 有效掩码：A 池（含其 SWITCH 槽）有效位 [18]、P 池（含其 SWITCH 槽）有效位 [15]
        valid = (cand[..., 18:19] > 0.5) | (cand[..., 15:16] > 0.5)
        return logits.masked_fill(~valid.squeeze(-1), float('-inf'))
