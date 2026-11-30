# action-planner/ref — 固定 action 决策点与强度评测

## 决策点套件

`decision-suite-v1.jsonl`：369 个 ACTION 阶段起点，来自 `v1/runs/logs-v45v65-argmax` 的前 20 局。

- 按回合分层：1–4 / 5–8 / 9–12 各 100 个，13+ 共 69 个（该桶在 20 局里只有 69 个可用阶段）。
- 每行：`gameId / mapId / phaseIndex / seat / turn / humanIntents / startState`（完整 `GameState`）。
- 只取 `complete`、有人类意图、起点是未终局 `ACTION` 的阶段。
- 构建：`npx tsx action-planner/scripts/build-decision-suite.ts <logsDir> <games> <perBucket> <out.jsonl>`

## 强度评测协议

`npx tsx action-planner/scripts/eval-action-strength.ts <suite.jsonl> <model.onnx> [--judge-sims=60] [--judge-version=45] [--budget=1500] [--limit=0] [--out=report.json]`

每个决策点：

1. **B（参照）**：`v1 mctsDecide`，30 sims、argmax、权重 v65、`turnPlan.action = {candidates:3, maxChainsPerOrigin:2, maxLeaves:30, maxApplies:3000}`；只取 `actionIntents`。
2. **A0（策略）**：`planAction` beam 1500 / width 4 / ONNX 策略，`terminalSelection='heuristic'`。
3. **A1（策略+value 终局）**：同上，`terminalSelection='learned'`。
4. 三个计划都走**同一个** `AllocationPotentialEvaluator` 收尾（ACTION → ADD_POINT → 切阶段），保证差异只在 ACTION 段。
5. **裁判**：对每个边界局面跑 `v1 mctsDecide`（默认 60 sims、权重 **v45**——与 B 的规划权重 v65 不同，降低同源偏置），取最常访问根子节点的 `meanValue`，按 negamax 翻到 A 的座位视角；终局用精确 ±1e6。
6. **统计**：配对 Δ = judge(A) − judge(B)；报告胜/平/负、`winRateDecided`、均值 Δ 与 bootstrap 95% CI，并按回合分桶；同时给护栏（plan 耗时、截断率、reject、平均 intent 数）。

## 读法与门槛（建议）

- 主判据看 `winRateDecided` 与 `meanDeltaCI`：要求 ≥55% 且 CI 下界 > 50%，或均值 Δ 的 CI 排除 0。
- `secondary.valueVsPolicy` 是 A1 对 A0 的配对比较——这是检验 value 终局选择是否真的有贡献的**低方差**方式。
- 裁判与 B 同属 v1 E_te 家族，天然偏向 B；若 A 仍然不输，结论更可信。若 A 小幅落后，需要用第二个裁判版本（如 v65 或更高 sims）复核再下结论。

## 注意

- 套件来自 v1 自对弈分布（100 张 `sym-map-*`），不含昏晓；昏晓的 value 校验在 `train/exhaustive/ref`。
- 本评测只覆盖"一个 ACTION 阶段的计划质量"，不等于整局胜率；整局 A/B（`scripts/temp-arena-ab.ts`）只作 sanity check。
- 结果对 `--judge-sims` / `--judge-version` 敏感，报告里必须带上这两个参数。
