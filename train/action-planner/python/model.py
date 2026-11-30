"""Pointer policy for variable-sized ACTION candidate sets."""
from __future__ import annotations

import torch
from torch import nn


class ActionPointerPolicy(nn.Module):
    def __init__(self, state_dim: int = 21, candidate_dim: int = 17, hidden_dim: int = 128) -> None:
        super().__init__()
        self.state_encoder = nn.Sequential(
            nn.Linear(state_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.GELU(),
        )
        self.candidate_encoder = nn.Sequential(
            nn.Linear(candidate_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.GELU(),
        )
        self.logit = nn.Sequential(
            nn.Linear(hidden_dim * 2, hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, 1),
        )
        self.value = nn.Sequential(
            nn.Linear(hidden_dim, hidden_dim // 2),
            nn.GELU(),
            nn.Linear(hidden_dim // 2, 1),
        )

    def forward(
        self,
        states: torch.Tensor,
        candidates: torch.Tensor,
        mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        state_embedding = self.state_encoder(states)
        candidate_embedding = self.candidate_encoder(candidates)
        state_expanded = state_embedding.unsqueeze(1).expand_as(candidate_embedding)
        logits = self.logit(torch.cat([state_expanded, candidate_embedding], dim=-1)).squeeze(-1)
        logits = logits.masked_fill(~mask, -1e9)
        value = self.value(state_embedding).squeeze(-1)
        return logits, value
