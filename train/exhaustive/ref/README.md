# exhaustive/ref — 固定 value 回归集

从 `train/exhaustive/runs/` 的 5 段独立分支枚举图里抽样，冻结成的 value 头回归集。
它只评估**局面打分**（自己视角），不用于计划归因。

## 数据集

- 文件：`value-set-v1.jsonl`，24,925 行，来自
  `gl2oah0g-n12`、`-r2`、`-r3`、`-r4`（各 ~4,980 行）与 `gl2oah0g-n20`（~4,990 行）。
- 每行：`run / node / turn / seat / src / lstate / wMover / target / material / features[21]`。
- 采样条件：节点有 `|W| >= 0.05`、未被放弃；重建后必须**未终局且 `phase = ACTION`**；
  每段独立 reservoir 抽样（固定种子），段与段之间不共享身份。
- 视角：`target = -W`。W 是枚举图的 mover（上一手行动方）视角，这里翻成**当前行动方**
  （`state.currentSeat`）视角，与 value 头的训练分布（`currentSeat == seat`）一致。
- `features` 就是 `action-planner` 的 21 维 `stateFeatures(state, seat)`，可直接喂 ONNX `states`。

## 门槛（v2 基线）

| 指标 | v2 | 门槛 |
|---|---|---|
| 全部符号准确率 | 0.870 | ≥ 0.84 |
| 强标签 `|W|>=0.5` | 0.940 | ≥ 0.92 |
| 早期（turn 1–4） | 0.729 | ≥ 0.68 |

参考基线：材料差符号准确率 0.744；未训练的 v1 value 头 0.548（Pearson 0.176）。

## 命令

```bash
# 评估一个模型（不达标时进程退出码 1）
npx tsx train/exhaustive/scripts/eval-value-set.ts \
  train/exhaustive/ref/value-set-v1.jsonl \
  train/action-planner/action-pointer-v2.onnx \
  --json=train/exhaustive/ref/report.json

# 超参门槛可覆盖：--min-acc= --min-strong-acc= --min-early-acc=

# 重建数据集（每段一个进程，避免 2GB 内存峰值叠加）
npx tsx train/exhaustive/scripts/build-value-set.ts train/exhaustive/runs/gl2oah0g-n12 5000 train/exhaustive/ref/value-set-v1.jsonl
for r in gl2oah0g-n12-r2 gl2oah0g-n12-r3 gl2oah0g-n12-r4 gl2oah0g-n20; do
  npx tsx train/exhaustive/scripts/build-value-set.ts "train/exhaustive/runs/$r" 5000 train/exhaustive/ref/value-set-v1.jsonl --append
done
```

## 分桶（v2）

- 按回合：1–4 `0.729`（材料 0.520）/ 5–8 `0.840`（0.680）/ 9–12 `0.947`（0.858）/ 13+ `1.000`（1.000）。
- 按 `|W|`：0.05–0.3 `0.609` / 0.3–0.7 `0.725` / 0.7–1 `0.980`。

## 注意

- 标签 `W` 是枚举图里 negamax 传播出来的**启发式**分数（r4：85% 来自 PROP 推导、15% 来自 score 阈值、终局仅 0.3%），不是 minimax 真值；它衡量的是"与这批标签的一致度"，不是绝对棋力。
- 只有昏晓（9×9）一张图；v1 训练日志是 100 张 `sym-map-*`，因此这是**完全 held-out 的图**——跨越了地图分布。
- 枚举图节点是**回合边界**；ADD_POINT 边界（`terminalSelection` 真正查询的状态）不在本集内，需要另建。
