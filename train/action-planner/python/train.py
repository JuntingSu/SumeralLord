"""Train the ACTION pointer policy and outcome value head on packed teacher rows.

Loss = weighted cross-entropy over dynamic candidates + lambda * masked MSE on the
seat-perspective game outcome (+1 win / -1 loss / 0 draw; unfinished rows are masked).
"""
from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader

from data import (
    CAND_CAP,
    SPLIT_TEST,
    SPLIT_TRAIN,
    SPLIT_VAL,
    IndexDataset,
    collate_indices,
    load_teacher,
)
from model import ActionPointerPolicy


def evaluate(
    model: ActionPointerPolicy,
    loader: DataLoader,
    device: torch.device,
    value_lambda: float,
) -> dict[str, float]:
    model.eval()
    criterion = nn.CrossEntropyLoss(reduction="none")
    total = 0
    correct = 0
    top5 = 0
    ce_sum = 0.0
    weight_sum = 0.0
    mse_sum = 0.0
    value_rows = 0.0
    sign_hits = 0.0
    sign_rows = 0.0
    with torch.no_grad():
        for batch in loader:
            states = batch["states"].to(device)
            candidates = batch["candidates"].to(device)
            mask = batch["mask"].to(device)
            labels = batch["labels"].to(device)
            weights = batch["weights"].to(device)
            values = batch["values"].to(device)
            value_mask = batch["valueMask"].to(device)
            logits, value = model(states, candidates, mask)
            losses = criterion(logits, labels)
            ce_sum += float((losses * weights).sum().item())
            weight_sum += float(weights.sum().item())
            prediction = logits.argmax(dim=-1)
            correct += int((prediction == labels).sum().item())
            topk = logits.topk(min(5, logits.shape[-1]), dim=-1).indices
            top5 += int((topk == labels.unsqueeze(-1)).any(dim=-1).sum().item())
            total += labels.numel()
            sq = (value - values) ** 2
            mse_sum += float((sq * value_mask).sum().item())
            value_rows += float(value_mask.sum().item())
            decisive = value_mask * (values.abs() > 0.5).float()
            sign_hits += float(((torch.sign(value) == torch.sign(values)).float() * decisive).sum().item())
            sign_rows += float(decisive.sum().item())
    return {
        "loss": ce_sum / max(1.0, weight_sum) + value_lambda * mse_sum / max(1.0, value_rows),
        "policyLoss": ce_sum / max(1.0, weight_sum),
        "top1": correct / max(1, total),
        "top5": top5 / max(1, total),
        "valueMse": mse_sum / max(1.0, value_rows),
        "valueSignAcc": sign_hits / max(1.0, sign_rows),
        "valueRows": value_rows,
        "rows": float(total),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--value-lambda", type=float, default=0.5)
    parser.add_argument("--cand-cap", type=int, default=CAND_CAP)
    parser.add_argument("--max-train-rows", type=int, default=0, help=">0 时截断训练集（调试）")
    args = parser.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    started = time.time()
    packed = load_teacher(args.data, cand_cap=args.cand_cap)
    train_idx = packed.indices(SPLIT_TRAIN)
    val_idx = packed.indices(SPLIT_VAL)
    test_idx = packed.indices(SPLIT_TEST)
    if args.max_train_rows > 0 and train_idx.size > args.max_train_rows:
        rng = np.random.default_rng(args.seed)
        train_idx = np.sort(rng.choice(train_idx, size=args.max_train_rows, replace=False))
    if train_idx.size == 0:
        raise RuntimeError("no training rows")
    state_dim = int(packed.states.shape[1])
    candidate_dim = int(packed.candidates.shape[2])
    print(json.dumps({
        "rows": packed.size,
        "train": int(train_idx.size),
        "val": int(val_idx.size),
        "test": int(test_idx.size),
        "overCapRows": packed.over_cap_rows,
        "stateDim": state_dim,
        "candidateDim": candidate_dim,
        "candCap": args.cand_cap,
        "valueRows": int(packed.value_mask.sum()),
        "loadSeconds": round(time.time() - started, 1),
    }), flush=True)

    model = ActionPointerPolicy(state_dim, candidate_dim).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    value_criterion = nn.MSELoss(reduction="none")
    policy_criterion = nn.CrossEntropyLoss(reduction="none")

    train_loader = DataLoader(
        IndexDataset(train_idx), batch_size=args.batch_size, shuffle=True,
        collate_fn=lambda idx: collate_indices(packed, idx),
    )
    eval_idx = val_idx if val_idx.size > 0 else train_idx[: min(4096, train_idx.size)]
    val_loader = DataLoader(
        IndexDataset(eval_idx), batch_size=args.batch_size, shuffle=False,
        collate_fn=lambda idx: collate_indices(packed, idx),
    )

    history: list[dict[str, float]] = []
    best = -1.0
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    for epoch in range(1, args.epochs + 1):
        model.train()
        epoch_started = time.time()
        for batch in train_loader:
            states = batch["states"].to(device)
            candidates = batch["candidates"].to(device)
            mask = batch["mask"].to(device)
            labels = batch["labels"].to(device)
            weights = batch["weights"].to(device)
            values = batch["values"].to(device)
            value_mask = batch["valueMask"].to(device)
            logits, value = model(states, candidates, mask)
            policy_loss = (policy_criterion(logits, labels) * weights).sum() / weights.sum().clamp_min(1e-6)
            value_loss = (value_criterion(value, values) * value_mask).sum() / value_mask.sum().clamp_min(1e-6)
            loss = policy_loss + args.value_lambda * value_loss
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        metrics = evaluate(model, val_loader, device, args.value_lambda)
        metrics["epoch"] = float(epoch)
        metrics["seconds"] = round(time.time() - epoch_started, 1)
        history.append(metrics)
        print(json.dumps(metrics, ensure_ascii=False), flush=True)
        if metrics["top1"] >= best:
            best = metrics["top1"]
            torch.save({
                "model": model.state_dict(),
                "state_dim": state_dim,
                "candidate_dim": candidate_dim,
                "hidden_dim": 128,
                "metrics": metrics,
                "history": history,
                "seed": args.seed,
                "value_lambda": args.value_lambda,
                "cand_cap": args.cand_cap,
                "data": str(args.data),
            }, out_path)
    print(json.dumps({
        "out": str(out_path),
        "trainRows": int(train_idx.size),
        "valRows": int(eval_idx.size),
        "device": str(device),
        "totalSeconds": round(time.time() - started, 1),
    }), flush=True)


if __name__ == "__main__":
    main()
