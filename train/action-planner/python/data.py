"""Packed teacher loader for the ACTION planner (pointer policy + value head).

Memory design (budget 2 GB): rows are systematically subsampled per game
(default 96 rows/game) so the ~800k raw rows become ~380k packed rows, candidate
features are stored as float16 with a 32-candidate cap, and labels are swapped
into the cap when needed so no row loses its target. Peak RSS stays around 1 GB.
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import Dataset

CAND_CAP = 32
ROWS_PER_GAME = 96

SPLIT_TRAIN, SPLIT_VAL, SPLIT_TEST = 0, 1, 2


def split_for_game(game_id: str, val_fraction: float = 0.1, test_fraction: float = 0.1) -> int:
    digest = hashlib.sha256(game_id.encode("utf-8")).digest()
    value = int.from_bytes(digest[:8], "big") / float(1 << 64)
    if value < test_fraction:
        return SPLIT_TEST
    if value < test_fraction + val_fraction:
        return SPLIT_VAL
    return SPLIT_TRAIN


@dataclass
class PackedTeacher:
    states: np.ndarray       # (N, state_dim) float32
    candidates: np.ndarray   # (N, cand_cap, candidate_dim) float16
    mask: np.ndarray         # (N, cand_cap) bool
    labels: np.ndarray       # (N,) int64
    weights: np.ndarray      # (N,) float32
    values: np.ndarray       # (N,) float32
    value_mask: np.ndarray   # (N,) float32
    splits: np.ndarray       # (N,) int8
    over_cap_rows: int
    raw_rows: int

    @property
    def size(self) -> int:
        return int(self.states.shape[0])

    def indices(self, split: int) -> np.ndarray:
        return np.nonzero(self.splits == split)[0]


class IndexDataset(Dataset[int]):
    def __init__(self, indices: np.ndarray) -> None:
        self.indices = np.ascontiguousarray(indices)

    def __len__(self) -> int:
        return int(self.indices.shape[0])

    def __getitem__(self, index: int) -> int:
        return int(self.indices[index])


def _iter_json(path: Path):
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


def load_teacher(
    path: str | Path,
    cand_cap: int = CAND_CAP,
    rows_per_game: int = ROWS_PER_GAME,
) -> PackedTeacher:
    path = Path(path)
    # Pass 1: dimensions, per-game row counts, split/stride plan.
    state_dim = -1
    candidate_dim = -1
    game_order: list[str] = []
    counts: dict[str, int] = {}
    raw_rows = 0
    for item in _iter_json(path):
        if state_dim < 0:
            state_dim = len(item["stateFeatures"])
            candidate_dim = len(item["candidates"][0])
        game_id = str(item.get("gameId", ""))
        if game_id not in counts:
            counts[game_id] = 0
            game_order.append(game_id)
        counts[game_id] += 1
        raw_rows += 1

    strides = {g: (1 if rows_per_game <= 0 else max(1, math.ceil(counts[g] / rows_per_game))) for g in game_order}
    kept_total = sum(math.ceil(counts[g] / strides[g]) for g in game_order)

    states = np.zeros((kept_total, state_dim), dtype=np.float32)
    candidates = np.zeros((kept_total, cand_cap, candidate_dim), dtype=np.float16)
    mask = np.zeros((kept_total, cand_cap), dtype=bool)
    labels = np.zeros((kept_total,), dtype=np.int64)
    weights = np.ones((kept_total,), dtype=np.float32)
    values = np.zeros((kept_total,), dtype=np.float32)
    value_mask = np.zeros((kept_total,), dtype=np.float32)
    splits = np.zeros((kept_total,), dtype=np.int8)
    split_cache: dict[str, int] = {}

    # Pass 2: systematic per-game subsample (every stride-th row).
    over_cap = 0
    seen: dict[str, int] = {}
    write = 0
    for item in _iter_json(path):
        game_id = str(item.get("gameId", ""))
        index_in_game = seen.get(game_id, 0)
        seen[game_id] = index_in_game + 1
        if index_in_game % strides[game_id] != 0:
            continue
        states[write] = np.asarray(item["stateFeatures"], dtype=np.float32)
        cand = np.asarray(item["candidates"], dtype=np.float32)
        label = int(item["labelIndex"])
        if cand.shape[0] > cand_cap:
            over_cap += 1
            if label >= cand_cap:
                cand[cand_cap - 1] = cand[label]
                label = cand_cap - 1
            cand = cand[:cand_cap]
        candidates[write, : cand.shape[0]] = cand.astype(np.float16)
        mask[write, : cand.shape[0]] = True
        labels[write] = label
        source = item.get("source") or {}
        weights[write] = 0.35 if bool(source.get("censored")) else 1.0
        outcome = item.get("value")
        if outcome is not None:
            values[write] = float(outcome)
            value_mask[write] = 1.0
        split = split_cache.get(game_id)
        if split is None:
            split = split_for_game(game_id)
            split_cache[game_id] = split
        splits[write] = split
        write += 1

    return PackedTeacher(
        states=states[:write],
        candidates=candidates[:write],
        mask=mask[:write],
        labels=labels[:write],
        weights=weights[:write],
        values=values[:write],
        value_mask=value_mask[:write],
        splits=splits[:write],
        over_cap_rows=over_cap,
        raw_rows=raw_rows,
    )


def collate_indices(packed: PackedTeacher, indices) -> dict[str, torch.Tensor]:
    idx = np.asarray(indices, dtype=np.int64)
    return {
        "states": torch.from_numpy(packed.states[idx]),
        "candidates": torch.from_numpy(packed.candidates[idx]).float(),
        "mask": torch.from_numpy(packed.mask[idx]),
        "labels": torch.from_numpy(packed.labels[idx]),
        "weights": torch.from_numpy(packed.weights[idx]),
        "values": torch.from_numpy(packed.values[idx]),
        "valueMask": torch.from_numpy(packed.value_mask[idx]),
    }
