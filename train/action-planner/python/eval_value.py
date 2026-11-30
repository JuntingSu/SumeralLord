"""Offline value-head check on held-out games (ONNX, no torch).

Reports sign accuracy vs the seat-perspective game outcome and compares it with a
material baseline computed from the packed state features (own strength - enemy
strength), so a net that only relearns material advantage is visible as such.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import onnxruntime as ort

from data import SPLIT_TEST, SPLIT_VAL, load_teacher

OWN_STRENGTH_INDEX = 6
ENEMY_STRENGTH_INDEX = 12


def run(session: ort.InferenceSession, packed, indices: np.ndarray, batch_size: int = 512) -> np.ndarray:
    predictions = np.zeros((indices.shape[0],), dtype=np.float32)
    for start in range(0, indices.shape[0], batch_size):
        chunk = indices[start:start + batch_size]
        output = session.run(
            ["value"],
            {
                "states": packed.states[chunk],
                "candidates": packed.candidates[chunk].astype(np.float32),
                "mask": packed.mask[chunk],
            },
        )
        predictions[start:start + chunk.shape[0]] = np.asarray(output[0], dtype=np.float32).reshape(-1)
    return predictions


def accuracy(predictions: np.ndarray, targets: np.ndarray) -> tuple[float, int]:
    decisive = np.abs(targets) > 0.5
    if decisive.sum() == 0:
        return float("nan"), 0
    hits = (np.sign(predictions[decisive]) == np.sign(targets[decisive])).mean()
    return float(hits), int(decisive.sum())


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True)
    parser.add_argument("--onnx", required=True)
    parser.add_argument("--split", default="val", choices=["val", "test"])
    parser.add_argument("--rows-per-game", type=int, default=96)
    args = parser.parse_args()

    packed = load_teacher(args.data, rows_per_game=args.rows_per_game)
    indices = packed.indices(SPLIT_VAL if args.split == "val" else SPLIT_TEST)
    if indices.size == 0:
        raise SystemExit(f"no rows in split {args.split}")
    session = ort.InferenceSession(args.onnx, providers=["CPUExecutionProvider"])
    predictions = run(session, packed, indices)
    targets = packed.values[indices]
    mask = packed.value_mask[indices]

    valid = mask > 0
    predictions = predictions[valid]
    targets = targets[valid]
    states = packed.states[indices][valid]

    value_acc, decisive = accuracy(predictions, targets)
    material = states[:, OWN_STRENGTH_INDEX] - states[:, ENEMY_STRENGTH_INDEX]
    material_acc, _ = accuracy(material, targets)
    mse = float(((predictions - targets) ** 2).mean())

    # Accuracy by material advantage bucket (are we better than a material sign rule?).
    buckets = [(0.0, 0.05), (0.05, 0.2), (0.2, 1.0)]
    bucket_rows = []
    for lo, hi in buckets:
        sel = (np.abs(material) >= lo) & (np.abs(material) < hi)
        if sel.sum() == 0:
            continue
        acc_sel, n_sel = accuracy(predictions[sel], targets[sel])
        bucket_rows.append({"absMaterial": [lo, hi], "rows": int(n_sel), "valueAcc": acc_sel})

    # Accuracy by turn bucket (early-game rows are the planner's main use case).
    turn = states[:, 3] * 60.0
    turn_rows = []
    for lo, hi in [(0, 10), (10, 20), (20, 60)]:
        sel = (turn >= lo) & (turn < hi)
        if sel.sum() == 0:
            continue
        acc_sel, n_sel = accuracy(predictions[sel], targets[sel])
        mat_sel, _ = accuracy(material[sel], targets[sel])
        turn_rows.append({"turn": [lo, hi], "rows": int(n_sel), "valueAcc": acc_sel, "materialAcc": mat_sel})

    print(json.dumps({
        "split": args.split,
        "rows": int(targets.shape[0]),
        "decisiveRows": decisive,
        "valueSignAcc": value_acc,
        "materialSignAcc": material_acc,
        "valueMse": mse,
        "meanPrediction": float(predictions.mean()),
        "meanAbsPrediction": float(np.abs(predictions).mean()),
        "byMaterial": bucket_rows,
        "byTurn": turn_rows,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
