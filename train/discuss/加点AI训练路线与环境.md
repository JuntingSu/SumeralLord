# 加点 AI 训练路线、环境与预算

> 状态：阶段 1 完成；阶段 2/3 轻量版完成；完整 beam 规划 + 蒸馏执行中（2026-11-30）。
> 配套文档：`加点-宏观价值特征-技术文档.md`（特征口径）、`加点-宏观价值注意力与规划-备忘.md`（讨论记录）。
> 本文是训练流程的唯一入口；路线、数据、测试环境、预算和结果都写在这里，避免多份文档口径漂移。

---

## 1. 目标与约束

### 1.1 目标

给定任意 `ADD_POINT` 局面，输出我方连兵的加点方案，使加点后的宏观价值最大。

最终推理必须使用**蒸馏后的模型**，不能把搜索教师 / 规划器直接当线上策略。

### 1.2 硬约束

- 不用 v1 的加点行为当训练标签；v1 加点只是旧实现，不是教师。
- 不用 v45 训练；v45 只作为测试基线。
- 不在 `train/eval-maps` 上训练；eval-maps 只用于最终测试。
- 最终策略保持 **每兵一目标 + skip** 的可执行结构；规划器的多目标路线只用于价值 / 标签，不直接塞进策略头。
- 所有特征口径以 `加点-宏观价值特征-技术文档.md` 为准；本文不重新定义特征。

---

## 2. 训练路线

### 2.1 路线总览

```
阶段 0  特征实现与缓存
   ↓
阶段 1  v3 + 宏特征（pair 模型，warm start）
   ↓
阶段 2  宏观价值模型（V(s')）
   ↓
阶段 3  规划器蒸馏回策略（Policy ≈ Planner; V）
   ↓
阶段 4  自对弈 / RL 微调（可选）
   ↓
阶段 5  ONNX 导出 + eval-maps 验收
```

### 2.2 阶段 0：特征实现与缓存

产物：

- `train/action-planner/lib/addpoint-macro.ts`：改良结构距离、威胁层、网络切断、空据点、空平原、敌方据点叫杀、防守特征。
- `train/action-planner/scripts/extract-addpoint-macro.ts`：从原始日志 + 教师 JSONL 生成宏特征缓存。
- `train/action-planner/python/addpoint_macro_data.py`：把宏特征合并进教师 pair npz。

当前实现说明：

- `D/O`、接触失活、登陆终止按技术文档实现。
- 网络割集复用 `train/il-ppo/env/networks.ts` 的 `computeNetworks`。
- 切断威胁实现阶段 0 子集覆盖、阶段 1 总攻力必要条件和阶段 2 top-2 消耗兵回退。
- 防守特征使用敌方视角威胁层、`freeStrengthDiff`、`killed`、制海指标和敌方切断残集。

### 2.3 阶段 1：v3 + 宏特征

模型：

- 复用 v3 `AddPointPairNet`（state MLP + pair MLP + fusion + select / extra 头）。
- 输入：
  - state：31 维旧局面特征 + 13 维全局防守宏特征 = 44；
  - pair：27 维旧 pair 特征（含同兵相对特征）+ 37 维目标宏特征 = 64。
- 输出：每兵一目标 + skip 的 listwise logits；额外 5 类 amount extra。

训练目标：

```
per-soldier listwise softmax(target + skip)
+ acceptable-set loss
+ extra 分类 CE
```

数据：

- 教师数据：`train/temp/addpoint/teacher-pairs-big.jsonl`（11,558 阶段 / 602 局）。
- 宏特征：`train/temp/addpoint/macro-big.jsonl`。
- 合并数据：`train/temp/addpoint/teacher-pairs-big-macro.npz`（state_dim=44，pair_dim=64）。
- 训练 / 验证按 game 切分，val_ratio=0.1。
- 目标阶段过采样：`target_repeat=2`，`target_weight=5.0`。

warm start：

- 旧 `addpoint-pair-v3rel.pt`（state_dim=31，pair_dim=27）。
- `state_enc.0` / `pair_enc.0` 按列复制旧权重，新列零初始化；其余层直接复制。
- 旧 v3 / v3rel / v3all 只作为 baseline，不作为唯一初始化。

### 2.4 阶段 2：宏观价值模型

输入：加点后的局面 / 威胁结构。

- 目标 token：技术文档 §2–§3 的宏特征；
- 士兵 token：兵力、连断、据点、到目标距离等；
- 一层 target-target / soldier-target 注意力 + 全局 token；
- 输出 `V(s')`，可附加每个目标的边际价值。

标签：

- 教师 1.5-ply rollout 价值；
- 对手行动后的局面评估；
- 整局胜负 / 终局结果；
- 多候选分配的排序（best > others）。

损失：

```
MSE(V, teacher_value) + ranking_loss(best, others)
```

### 2.5 阶段 3：规划器蒸馏回策略

规划器：

- 枚举 / beam search 目标组合；
- 对每个连兵选目标 + 加点量；
- 用 `V` 给完整分配打分；
- 选出最优分配。

蒸馏：

- 每兵目标：cross-entropy / listwise；
- 加点量：分类或回归；
- 辅助 loss：策略分配的 `V` 接近规划器最优值。

最终导出策略头；规划器 / 价值模型只作为教师。

### 2.6 阶段 4：自对弈 / RL（可选）

- 使用 `train/maps`，不使用 eval-maps。
- 对手池：不同 checkpoint / heuristic / action planner；不使用 v45。
- PPO 或 REINFORCE + value baseline；保留 behavior cloning 正则。

### 2.7 阶段 5：导出与验收

- 导出 ONNX + meta；`pair_dim` / `state_dim` 必须与运行时一致。
- 运行时 `OnnxAddPointPairPolicy` 对 `pair_dim > 27` 的模型自动计算并追加宏特征。
- 最终验收：eval-maps 7 图，默认预算 6000。

---

## 3. 数据资产

| 资产 | 内容 | 用途 |
|---|---|---|
| `train/temp/addpoint/teacher-pairs-big.jsonl` | 11,558 阶段 / 602 局教师 pair 标签 | 阶段 1 训练 |
| `train/temp/addpoint/teacher-pairs-all.jsonl` | 23,558 阶段 / 1,234 局教师 pair 标签 | 阶段 1 扩展（可选） |
| `train/temp/addpoint/teacher-pairs-big-targets.npz` | 基础 pair npz（含 `pair_target` / `pair_tile`） | 合并宏特征 |
| `train/temp/addpoint/macro-big.jsonl` | 11,558 阶段宏特征 | 阶段 1 / 2 |
| `train/temp/addpoint/teacher-pairs-big-macro.npz` | state 44 / pair 64 | 阶段 1 训练 |
| `train/action-planner/action-pointer-v2.onnx` | 行动端策略 | 教师 rollout / 整局测试 |
| `train/v1/runs/logs-v45v65-argmax` | 4,001 局原始日志 | 宏特征重算 |
| `train/action-planner/runs/addpoint/addpoint-pair-v3macro.pt` | v3+macro 训练 checkpoint | 阶段 1 最佳模型 |
| `train/action-planner/runs/addpoint/addpoint-pair-v3macro.onnx` | v3+macro ONNX + meta | 整局推理 |
| `train/action-planner/runs/addpoint/value-after.pt/.onnx` | 加点后价值模型 | 双方案重排 |
| `train/action-planner/runs/addpoint/evalmap-*-200.jsonl` | eval-maps 200 局结果 | 对照 / 汇报 |

数据生成命令：

```bash
cd train
npx tsx action-planner/scripts/extract-addpoint-macro.ts \
  v1/runs/logs-v45v65-argmax \
  temp/addpoint/teacher-pairs-big.jsonl \
  temp/addpoint/macro-big.jsonl 0 1 Infinity

python -I action-planner/python/addpoint_pair_data.py \
  --jsonl temp/addpoint/teacher-pairs-big.jsonl \
  --out temp/addpoint/teacher-pairs-big-targets.npz

python -I action-planner/python/addpoint_macro_data.py \
  --base temp/addpoint/teacher-pairs-big-targets.npz \
  --macro temp/addpoint/macro-big.jsonl \
  --out temp/addpoint/teacher-pairs-big-macro.npz
```

---

## 4. 训练环境

### 4.1 硬件 / 软件

| 项 | 值 |
|---|---|
| OS | Windows 10 x64 |
| CPU | 8 物理核 / 16 逻辑核 |
| 内存 | 14.8 GB 物理内存 |
| GPU | 无（`torch.cuda.is_available() == False`） |
| Python | 3.11.3 |
| PyTorch | 2.14.0+cpu |
| NumPy | 2.4.6 |
| ONNX | 1.23.0 |
| Node / tsx | 项目 `node_modules` 内 |
| 推理 | `onnxruntime-node` CPU |

### 4.2 训练资源

| 阶段 | 预算 |
|---|---|
| 宏特征提取（11.5k 阶段） | 实测 4 分 36 秒 |
| npz 合并（1.5GB） | 实测 18 秒 |
| v3+macro 训练（35 epoch 上限） | 实测 29–32 秒 / epoch；25 epoch 早停，约 13 分钟 |
| 阶段 1 整局测试（80 局） | 预计 10–30 分钟，取决于 v45 模拟数 |
| 阶段 2/3 | 视阶段 1 结果再定；不预先承诺预算 |

资源上限：训练线程 `12`；内存峰值控制在 6GB 附近（数据 1.5GB + 模型/批处理）。

---

## 5. 测试环境与预算

### 5.1 图池

- 只用 `train/eval-maps` 的 7 张 9×9 二人图。
- 不在 eval-maps 上训练 / 调参。
- 训练图池 `train/maps` 只用于自对弈或调试，不作为最终汇报。

### 5.2 整局预算

| 项 | 值 |
|---|---|
| 加点 / 行动预算 | `applyBudget = 6000` |
| action planner beam | `beamWidth = 6` |
| action planner max nodes | `maxNodes = 800` |
| v45 模拟数 | `v45Sims = 30` |
| v45 根决策 | `mode = sample`，`temperature = 1.0`（不是 argmax） |
| v45 随机源 | 按 `seed|turn|seat` 种子化的 xorshift，保证可复现但同图不同局不同 |
| 每局最大回合 | `maxTurns = 60` |
| 座位 | 奇偶局交替先手 |
| 局数 | 80 局起；结论不稳时加到 200 局 |

### 5.3 对照

1. 旧 v3（当前 baseline）；
2. v3 + macro（阶段 1）；
3. fill；
4. heuristic；
5. 教师 / 规划器（只作上限参考）。

> 正式口径：v45 使用 `temperature=1.0` 的 sample（不是 argmax）；下表前两行是 1000 局正式结果，后面是旧 argmax 结果，只作历史参考。

200 局实测（eval-maps，预算 6000，v45Sims 30）：

| 方案 | 胜 / 200 | 胜率 |
|---|---:|---:|
| v3+macro（v45 temp=1.0，1000 局） | 521 | 52.1% |
| 旧 v3rel（v45 temp=1.0，1000 局） | 460 | 46.0% |
| v3+macro（旧 argmax，200 局） | 114 | 57.0% |
| 双方案价值重排（旧 argmax，200 局） | 115 | 57.5% |
| fill（旧 argmax，200 局） | 72 | 36.0%（14 未完成） |
| heuristic（旧 argmax，200 局） | 71 | 35.5% |

### 5.4 测试命令

```bash
cd train
npx tsx action-planner/scripts/controlled-v45.ts \
  80 60 action-planner/runs/addpoint/evalmap-pairv3macro-80.jsonl \
  action-planner/action-pointer-v2.onnx pair 30 \
  action-planner/runs/addpoint/addpoint-pair-v3macro.onnx \
  6000 6 800 eval-maps

# 双方案价值重排
npx tsx action-planner/scripts/controlled-v45.ts   200 60 action-planner/runs/addpoint/evalmap-ensemble-200.jsonl   action-planner/action-pointer-v2.onnx ensemble 30   action-planner/runs/addpoint/addpoint-pair-v3macro.onnx   6000 6 800 eval-maps   temp/addpoint/addpoint-pair-v3rel-fresh.onnx   action-planner/runs/addpoint/value-after.onnx
```

---

### 5.45 完整 beam 规划器（执行中）

用户给出 7 天蒸馏数据预算，因此单局面分支放大：

| 参数 | 值 |
|---|---|
| 每兵候选 | `topK = 4` |
| beam width | `64` |
| 每阶段 value 评分叶子 | `leafLimit = 24` |
| 阶段数 | 23,558（`teacher-pairs-all.jsonl`） |
| 并行 | 8 shards |
| 候选生成 | `addpoint-pair-v3macro.onnx` 的每兵 top-4 |
| 叶子评分 | `value-after.onnx` |
| 蒸馏数据 | 规划器选中的每兵目标 + amount extra |

规划器流程：

```
afterDefense
  → pair 模型给出每兵 top-4（含 skip）
  → beam 64 维护组合
  → 取前 24 个完整组合
  → 每个组合 apply + exposedFill + 宏特征
  → value-after 打分
  → 选最高分的组合
  → 写成 v3 pair 蒸馏标签
```

命令：

```bash
cd train
for i in 0 1 2 3 4 5 6 7; do
  npx tsx action-planner/scripts/generate-addpoint-planner.ts     v1/runs/logs-v45v65-argmax     temp/addpoint/teacher-pairs-all.jsonl     temp/addpoint/planner-all.part-$i.jsonl     $i 8 Infinity 64 4 24     action-planner/runs/addpoint/addpoint-pair-v3macro.onnx     action-planner/runs/addpoint/value-after.onnx &
done
wait
```

---

### 5.5 阶段 2/3 轻量实现（已完成）

当前没有实现完整的目标组合 beam planner；先实现了一个**双方案价值重排**版本：

- `primary`：v3 + macro pair；
- `secondary`：旧 v3rel pair；
- `value`：加点后宏观价值模型 `value-after.onnx`；
- 每个 ADD_POINT 阶段生成两个完整方案（防守 + pair + exposed fill），去掉 SWITCH 后计算宏特征，用价值模型选择 logit 更高者。

代码：

- `train/action-planner/lib/addpoint-ensemble.ts`
- `train/action-planner/python/value_after_data.py`
- `train/action-planner/python/train_value_after.py`
- `train/action-planner/python/export_value_after.py`

结果（eval-maps 200 局，同图同种子）：

| 方案 | 胜 / 200 | 胜率 |
|---|---:|---:|
| 旧 v3rel（旧 argmax） | 101 | 50.5% |
| v3+macro（旧 argmax） | 114 | 57.0% |
| 双方案价值重排（旧 argmax） | 115 | 57.5% |

结论：

- 阶段 1 的宏特征收益明确：相对旧 v3rel +13 胜，配对 +28/-15。
- 双方案价值重排只比 macro 多 1 胜；它修正了 `map_avv7huzg` 的回归，但在 `map_gl2oah0g` 又丢掉一局，整体边际。
- 这说明“只在两个完整方案之间选”不够；下一阶段需要真正的目标组合 / 每兵候选规划，而不是二选一。

---

## 6. 验收指标

### 6.1 阶段级

- `acceptable_acc`：教师可接受目标命中率；
- `target_acc`：教师精确目标命中率；
- `skip_acc`：该 skip 的兵是否 skip；
- `extra_acc`：amount extra 命中率；
- `phase_hit`：阶段内至少一个目标命中；
- `l1_per_point`：每点金额误差。

### 6.2 整局

- eval-maps 80 局胜率（vs v45）；
- 与旧 v3 / fill / heuristic 的同图同预算对照；
- 先手 / 后手分组；
- 未完成局数、reject 数、平均加点目标数。

### 6.3 通过标准

阶段 1 只回答“宏特征是否值得继续投入”：

- `target_acc` 或 `phase_hit` 相对旧 v3 提升；
- eval-maps 胜率不低于旧 v3，且至少不显著变差；
- 若阶段级提升但整局不变，进入阶段 2/3，而不是否定特征。

---

## 7. 执行记录

| 日期 | 步骤 | 结果 |
|---|---|---|
| 2026-11-30 | 宏特征提取 11.5k 阶段 | 11,558 / 11,558，缺失 0；4m36s |
| 2026-11-30 | 合并 npz | state 44 / pair 64；1.5GB；18s |
| 2026-11-30 | v3+macro smoke 2 epoch | target_acc 0.2156，phase_hit 0.6735（未收敛，仅链路验证） |
| 2026-11-30 | v3+macro 正式训练 | best epoch 18：target_acc 0.2867 / acceptable 0.3728 / phase_hit 0.7445 / l1 0.0431；25 epoch 早停 |
| 2026-11-30 | eval-maps 80 局 | v3+macro 45/80；v3rel 40/80；配对 +11/-6，净 +5。逐图方差大，扩到 200 局 |
| 2026-11-30 | eval-maps 200 局（旧 argmax 口径） | v3+macro 114/200；v3rel 101/200；配对 +28/-15。已弃用 |
| 2026-11-30 | eval-maps 200 局（v45 temp=1.0） | v3+macro 99/200；v3rel 96/200；4 / 2 未完成；小样本 +3 |
| 2026-11-30 | eval-maps 1000 局（v45 temp=1.0） | v3+macro 521/1000（52.1%）；v3rel 460/1000（46.0%）；配对 +59 净胜；14 / 20 未完成 |
| 2026-11-30 | 价值数据提取 | 6,070 阶段有教师选择；3,577 个有胜负标签；411 局 |
| 2026-11-30 | 价值模型 | AUC 0.9564 / acc 0.8939（707 val，按局切分） |
| 2026-11-30 | 双方案价值重排 200 局（旧 argmax 口径） | ensemble 115/200；macro 114/200；v3rel 101/200。已弃用 |
| 2026-11-30 | beam 规划蒸馏数据 | 20,645 阶段 / 1,234 局；beam 64 / topK 4 / leaf 24；8 shards |
| 2026-11-30 | planner-distilled 策略 | best epoch 22：target 0.6862 / acceptable 0.8331 / phase_hit 0.8812 / extra 0.8270（相对于规划器标签） |
| 2026-11-30 | planner 策略 eval-maps 1000 局 | 434/1000（43.4%）vs macro 521/1000；38 未完成；纯规划器蒸馏退化 |
| 2026-11-30 | teacher+planner 混合数据 | teacher×2 + planner 10k = 33,116 阶段 / 1,234 局；训练中 |
| 2026-11-30 | fill / heuristic 200 局（旧 argmax 口径） | fill 72/200（14 未完成）；heuristic 71/200。已弃用，改用 temperature 重测 |

---

## 8. 风险与决策点

1. **宏特征稀疏**：目标宏特征里只有少数通道对多数目标非零；如果阶段 1 不升，先检查特征归一化和目标覆盖，不要直接否定特征。
2. **pair 模型上限**：per-soldier 独立 softmax 不能表达多兵协同；阶段 1 不升时，优先进入阶段 2/3。
3. **规划器成本**：价值模型评估每个候选分配都要重算宏特征；先做“重跑 extractor”，再考虑增量更新。
4. **蒸馏对齐**：最终策略仍是每兵一目标 + skip；规划器的多目标路线只用于价值 / 标签，必要时分轮执行。
5. **测试方差**：eval-maps 只有 7 图；80 局结论不稳时加到 200 局，并报告分图结果。
