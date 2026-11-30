"""Export the variable-candidate pointer policy to ONNX."""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from model import ActionPointerPolicy


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    checkpoint = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    model = ActionPointerPolicy(
        int(checkpoint["state_dim"]),
        int(checkpoint["candidate_dim"]),
        int(checkpoint.get("hidden_dim", 128)),
    )
    model.load_state_dict(checkpoint["model"])
    model.eval()
    batch, candidates, state_dim, candidate_dim = 2, 7, int(checkpoint["state_dim"]), int(checkpoint["candidate_dim"])
    states = torch.randn(batch, state_dim)
    candidate_features = torch.randn(batch, candidates, candidate_dim)
    mask = torch.ones(batch, candidates, dtype=torch.bool)
    mask[1, -2:] = False
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (states, candidate_features, mask),
        output,
        input_names=["states", "candidates", "mask"],
        output_names=["logits", "value"],
        dynamic_axes={
            "states": {0: "batch"},
            "candidates": {0: "batch", 1: "candidate_count"},
            "mask": {0: "batch", 1: "candidate_count"},
            "logits": {0: "batch", 1: "candidate_count"},
            "value": {0: "batch"},
        },
        opset_version=17,
    )
    session = ort.InferenceSession(str(output), providers=["CPUExecutionProvider"])
    ort_logits, ort_value = session.run(
        ["logits", "value"],
        {
            "states": states.numpy().astype(np.float32),
            "candidates": candidate_features.numpy().astype(np.float32),
            "mask": mask.numpy(),
        },
    )
    with torch.no_grad():
        torch_logits, torch_value = model(states, candidate_features, mask)
    logit_error = float(np.max(np.abs(torch_logits.numpy() - ort_logits)))
    value_error = float(np.max(np.abs(torch_value.numpy() - ort_value)))
    print(f"logits max err = {logit_error:.3e}, value max err = {value_error:.3e}")
    if logit_error > 1e-4 or value_error > 1e-4:
        raise SystemExit("PyTorch/ONNX output mismatch")
    print(f"exported: {output}")


if __name__ == "__main__":
    main()
