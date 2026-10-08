#!/usr/bin/env bash
# run-il.sh — IL 训练 + ONNX 导出 + 行为检查（判据①②）一键管线
# 前置：il-extract.ts 已产出 runs/il-cache（全量）
# 用法：bash il-ppo/run-il.sh [epochs]
set -e
cd "$(dirname "$0")"

EPOCHS="${1:-5}"
PY=python
TSX="npx tsx"

echo "===== [1/4] IL 训练（分层 CE，lr 1e-4，epochs=${EPOCHS}） ====="
$PY python/train_il.py --epochs "$EPOCHS" --out runs/weights/il-checkpoint.pt

echo "===== [2/4] ONNX 导出（前向一致性自检） ====="
$PY python/export.py --checkpoint runs/weights/il-checkpoint.pt --out runs/weights/il-model.onnx

echo "===== [3/4] 行为检查：同状态重放（分布同构） ====="
$TSX scripts/il-check.ts --model runs/weights/il-model.onnx --games 50

echo "===== [4/4] 自由对弈检查（能走完 + halfRate） ====="
$TSX scripts/il-play.ts --model runs/weights/il-model.onnx --games 20

echo "===== 完成。产物：runs/weights/il-checkpoint.pt, il-model.onnx, il-check-report.json, il-play-report.json ====="
