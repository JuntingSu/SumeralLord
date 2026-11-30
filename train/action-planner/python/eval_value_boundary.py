"""Evaluate the value head on ACTION-boundary rows (out-of-distribution check).

Input rows come from temp-diag-boundary-rows.ts: {stateFeatures, value, phase, ...}.
Compares sign accuracy with a material baseline and splits by boundary phase.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import onnxruntime as ort

OWN_STRENGTH_INDEX = 6
ENEMY_STRENGTH_INDEX = 12


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rows", required=True)
    parser.add_argument("--onnx", required=True)
    parser.add_argument("--batch-size", type=int, default=1024)
    args = parser.parse_args()

    items = [json.loads(line) for line in open(args.rows, encoding="utf-8") if line.strip()]
    states = np.asarray([item["stateFeatures"] for item in items], dtype=np.float32)
    targets = np.asarray([item["value"] for item in items], dtype=np.float32)
    phases = np.asarray([item["phase"] for item in items])

    session = ort.InferenceSession(args.onnx, providers=["CPUExecutionProvider"])
    predictions = np.zeros((states.shape[0],), dtype=np.float32)
    for start in range(0, states.shape[0], args.batch_size):
        chunk = states[start:start + args.batch_size]
        output = session.run(
            ["value"],
            {
                "states": chunk,
                "candidates": np.zeros((chunk.shape[0], 1, 17), dtype=np.float32),
                "mask": np.zeros((chunk.shape[0], 1), dtype=bool),
            },
        )
        predictions[start:start + chunk.shape[0]] = np.asarray(output[0], dtype=np.float32).reshape(-1)

    material = states[:, OWN_STRENGTH_INDEX] - states[:, ENEMY_STRENGTH_INDEX]

    def report(label: str, selection: np.ndarray) -> dict:
        if selection.sum() == 0:
            return {"label": label, "rows": 0}
        pred = predictions[selection]
        target = targets[selection]
        return {
            "label": label,
            "rows": int(selection.sum()),
            "valueAcc": float((np.sign(pred) == np.sign(target)).mean()),
            "materialAcc": float((np.sign(material[selection]) == np.sign(target)).mean()),
            "meanPrediction": float(pred.mean()),
            "valueMse": float(((pred - target) ** 2).mean()),
        }

    overall = report("all", np.ones_like(targets, dtype=bool))
    by_phase = [report(f"phase:{phase}", phases == phase) for phase in sorted(set(phases.tolist()))]
    print(json.dumps({"overall": overall, "byPhase": by_phase}, ensure_ascii=False))


if __name__ == "__main__":
    main()
