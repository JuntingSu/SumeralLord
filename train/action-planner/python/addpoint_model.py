"""ADD_POINT 一次性分配模型：目标级选择 + 金额档位 + 价值头。

输入：
  state   (B, 31)
  targets (B, M, 26)
  mask    (B, M)
输出：
  select_logit (B, M)        该目标是否分到点数
  amount_logits(B, M, BINS)  分到多少（档位）
  value        (B,)          当前行动方视角胜率 tanh

实现说明：CPU 训练用轻量 pre-LN attention block，避免 nn.TransformerEncoder 的
padding/nested-tensor 开销；batch 内按目标数动态裁剪，短阶段不做 96 token 填充。
"""
from __future__ import annotations

import math

import torch
from torch import nn
import torch.nn.functional as F


class LightBlock(nn.Module):
    def __init__(self, hidden: int, heads: int, dropout: float) -> None:
        super().__init__()
        self.heads = heads
        self.d_head = hidden // heads
        self.ln1 = nn.LayerNorm(hidden)
        self.qkv = nn.Linear(hidden, 3 * hidden)
        self.out = nn.Linear(hidden, hidden)
        self.ln2 = nn.LayerNorm(hidden)
        self.ff = nn.Sequential(
            nn.Linear(hidden, hidden * 2),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(hidden * 2, hidden),
        )
        self.dropout = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        batch, length, hidden = x.shape
        h = self.ln1(x)
        qkv = self.qkv(h).view(batch, length, 3, self.heads, self.d_head).permute(2, 0, 3, 1, 4)
        q, k, v = qkv[0], qkv[1], qkv[2]
        att = (q @ k.transpose(-1, -2)) / math.sqrt(self.d_head)
        att = att.masked_fill(~mask[:, None, None, :], float('-inf'))
        att = F.softmax(att, dim=-1)
        out = (att @ v).transpose(1, 2).reshape(batch, length, hidden)
        x = x + self.dropout(self.out(out))
        x = x + self.dropout(self.ff(self.ln2(x)))
        return x * mask[:, :, None].float()


class AddPointNet(nn.Module):
    def __init__(
        self,
        state_dim: int = 31,
        target_dim: int = 26,
        amount_bins: int = 20,
        hidden: int = 128,
        layers: int = 2,
        heads: int = 4,
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        self.state_proj = nn.Sequential(
            nn.Linear(state_dim, hidden),
            nn.LayerNorm(hidden),
            nn.GELU(),
        )
        self.target_proj = nn.Sequential(
            nn.Linear(target_dim, hidden),
            nn.LayerNorm(hidden),
            nn.GELU(),
        )
        self.cls = nn.Parameter(torch.zeros(1, 1, hidden))
        self.blocks = nn.ModuleList([LightBlock(hidden, heads, dropout) for _ in range(layers)])
        self.select_head = nn.Sequential(nn.Linear(hidden, hidden), nn.GELU(), nn.Linear(hidden, 1))
        self.amount_head = nn.Sequential(nn.Linear(hidden, hidden), nn.GELU(), nn.Linear(hidden, amount_bins))
        self.value_head = nn.Sequential(nn.Linear(hidden, hidden // 2), nn.GELU(), nn.Linear(hidden // 2, 1))

    def forward(self, state: torch.Tensor, targets: torch.Tensor, mask: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        batch, length, _ = targets.shape
        state_token = self.state_proj(state).unsqueeze(1)  # B,1,H
        target_tokens = self.target_proj(targets)  # B,M,H
        tokens = torch.cat([self.cls.expand(batch, -1, -1), state_token, target_tokens], dim=1)  # B,2+M,H
        full_mask = torch.cat([torch.ones(batch, 2, dtype=torch.bool, device=targets.device), mask], dim=1)
        hidden = tokens
        for block in self.blocks:
            hidden = block(hidden, full_mask)
        state_hidden = hidden[:, 1]
        target_hidden = hidden[:, 2:]
        select_logit = self.select_head(target_hidden).squeeze(-1)
        amount_logits = self.amount_head(target_hidden)
        value = torch.tanh(self.value_head(state_hidden).squeeze(-1))
        return select_logit, amount_logits, value
