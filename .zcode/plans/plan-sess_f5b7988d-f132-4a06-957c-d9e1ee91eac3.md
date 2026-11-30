## Context

当前 `packages/shared/src/game/reducer.ts` 提供确定性的权威状态转移，但 `train/il-ppo/env/env.ts` 仍是逐拍原子候选环境。目标是新增独立的 `train/action-planner/`，从 `ACTION` 初态开始，在 shadow `GameState` 上动态生成合法 `MOVE/ATTACK`，内部可以使用宏目标、部分序、回溯和交换约简，最终一次性返回一条可由 reducer 重放的原子 intent 序列。

`ADD_POINT` 由独立模型/策略处理。ACTION planner 不依赖 ADD_POINT 模型的内部结构，但在评价候选 ACTION 边界时，通过一个可替换的 continuation evaluator 估计“后续合理加点后的潜力”。首版不依赖人工逐候选加点，也不要求已有强 ADD_POINT teacher，而采用确定性的加点潜力评价器。

## 已确定口径

- 只规划 `ACTION`；`ADD_POINT` 不混入同一原子动作空间。
- 终点是第一次离开 `ACTION` 的完整 reducer 状态：显式 `SWITCH_PHASE`、最后动作触发的自动跳过、势力清除或终局均算边界。
- 对外输出真实 `PlayerIntent[]` 原子序列；内部可以使用任何决策表示。
- 每一步从最新 shadow state 重新生成合法候选，不在初态固定全部后缀。
- 规划阶段的失效后缀回溯；最终执行前完整 replay 校验，执行中不回滚或静默替换为 `SWITCH_PHASE`。
- 人类日志是行为示范，不视为最优 teacher。
- 小局面可 exact，大局面使用显式预算并记录不完整原因。
- 第一版排除 `SURRENDER`。
- ACTION 的搜索价值由“动作边界特征 + 确定性加点潜力特征”组成；加点潜力 evaluator 可替换，当前不依赖 ADD_POINT 神经模型。

## 两阶段合作契约

新增 `lib/continuation.ts`：

```ts
interface AddPointContinuationEvaluator {
  evaluate(state: GameState): ContinuationEvaluation;
}

interface ContinuationEvaluation {
  scalarValue: number;
  features: Record<string, number>;
  representativePlan?: PlayerIntent[];
  endState?: GameState;
  complete: boolean;
  source: 'allocation-potential' | 'human' | 'policy' | 'search' | 'critic';
  version: string;
}
```

首版实现 `allocation-potential`：

- 输入为 ACTION 边界状态；若已终局则直接返回终局价值；
- 读取当前势力的连兵和 points，生成若干确定性加点分配候选；
- 小 points/少量候选兵时枚举分配；大局面使用固定 tie-break 的 greedy/beam，预算可配置；
- 每个候选最终通过 `applyIntent` 真实 replay，不能只依赖轻量 probe；
- 以加点后的可解释特征计算潜力分数：总 strength、连兵/据点、有效威胁数量、敌方可防守压力、剩余点数等；
- 保留 `complete`、预算、source、version，明确这是“理想/启发式潜力”而非真实最优 ADD_POINT 策略；
- ACTION 行为克隆可以不使用该分数，搜索排序和后续 ranking/value 数据使用该分数。

## 新目录和核心文件

### 工程配置

新增：

- `train/action-planner/tsconfig.json`
- `train/action-planner/vitest.config.ts`
- `train/action-planner/README.md`

沿用 `train/il-ppo` 的 ES2022、NodeNext、strict 和 Vitest 隔离配置；在 `train/package.json` 增加显式 `typecheck:action-planner`、`test:action-planner`、`extract:action-planner`，不依赖默认 train test。README 说明 ACTION 边界、动态候选、回溯、continuation evaluator、exact/budgeted 完整性和人类标签的非最优性质。

### 类型、状态与 reducer facade

新增 `lib/types.ts`：

- ACTION intent 子集；
- `ActionCandidate`；
- `ActionPlannerObservation`；
- `ActionPlan`/`PlanTrace`；
- `SearchBudget`；
- `PlannerDiagnostics`；
- `PlanResult`；
- 可注入 `ActionPlannerPolicy`。

新增 `lib/state-key.ts`：

- 使用稳定序列化作为 exact state key；
- 纳入 phase/currentSeat/turn/finished/winners/winningTeam、force 的 exists/alive/points 和每个 soldier 的全部未来相关属性；
- `hashGameState` 只作为快速索引，不能单独作为精确等价证明。

新增 `lib/reducer.ts`：

- 封装 `applyIntent`；
- 返回后继 state、chain、reject reason；
- 识别第一次离开 ACTION 的终点；
- 保存前缀和 trace，不复制 shared reducer 规则，不伪造自动 switch。

### 动态候选、交换判定与搜索

新增：

- `lib/candidates.ts`
- `lib/commutativity.ts`
- `lib/search.ts`

候选生成：

- 复用 `@dl/shared.listAiActions` 和共享几何/队伍语义；
- 每个 shadow state 重新枚举完整 ACTION 候选并追加 `SWITCH_PHASE`；
- 不受现有 `CAND_CAP` 限制；
- 所有候选最终仍由 `applyIntent` 验证。

交换判定：

- 在同一 shadow state 上分别模拟 `a;b` 和 `b;a`；
- 要求两种顺序均合法且完整 exact state 相等；
- phase/currentSeat/turn/finished、force clear、victory 任一有差异即不可交换/global barrier；
- 不把 from/to 不相交或讨论稿广义可达集直接当作严格证明。

搜索：

- `first-valid`：动态候选和 replay 冒烟；
- `beam`：普通大局面预算搜索；
- `exact-small`：小地图/低兵力 oracle；
- 用 exact state 转置表合并相同 shadow state；
- 对已确认的可交换动作固定 canonical 顺序，真正顺序敏感的动作保留分支；
- 后继状态仍在 ACTION 时继续规划，离开 ACTION 时调用 continuation evaluator；
- 对失败后缀回溯，不把失效 intent 留在最终输出中；
- 统计 reducer apply、节点、深度、回溯、交换约简、continuation 调用、wall-clock 和预算截断。

第一版不把“相关块最多 6 个兵”、点割集大小限制、路径压缩等未证明假设写成正确性条件；它们后续只能作为优化。

### 价值特征和加点潜力

新增 `lib/value.ts`：

- ACTION 边界特征：双方总 strength、连兵数、可动兵数、据点数、网络安全/压力、当前 points 和可加点兵摘要；
- continuation 特征：按确定性加点分配后的总 strength、可形成的有效攻击/威胁数量、敌方据点/网络压力、剩余 points；
- 终局精确胜/负/平处理；
- 特征向量和 scalar score 分离；
- 可配置权重、版本化 evaluator。

该分数只用于候选排序、搜索 value 或后续 ranking 标签；人类行为克隆仍使用人类实际序列，不把 heuristic 分数伪装成 ground truth。

### 人类日志重放与数据集

新增 `lib/replay.ts`、`lib/dataset.ts`、`scripts/extract-action-phases.ts`。

复用：

- `train/il-ppo/env/env.ts` 的 `parseLogText`；
- `ILPPOEnv.fromParsed/fromState` 的初始化模式；
- `@dl/shared.initState/applyIntent`；
- v1/v2/v3 的 replay 校验模式；
- `train/il-ppo/env/jsonlog.ts` 的日志格式。

从原始 JSONL（不从现有 `.bin` cache 反推）切出每个 ACTION 阶段并保存：

- gameId/phaseIndex/seat/turn/mapId；
- 完整 startState/endState；
- raw human ACTION intents；
- 显式 switch、自动跳过、force clear/victory 的终止原因；
- 每个前缀状态的动态候选摘要；
- ACTION 特征与 continuation features/value；
- replay validity、reject、truncated、source commit/version。

按 `gameId` 切分训练/验证，避免同局阶段泄漏。独立 JSONL/快照 schema，不修改现有 `V4ILCACHE`、`train/il-ppo/python/data.py`、`train_il.py`、`model.py` 或旧 actor checkpoint。

第一版数据生成目标是：

1. 人类 ACTION 序列行为克隆样本；
2. 可选的同初态候选计划排序样本；
3. exact-small 与 budgeted planner 的诊断统计。

不把“人类加点行为”作为 ACTION 的必要在线依赖；只把确定性 allocation-potential 作为可替换的搜索评价器。

## 测试与验证

新增 `tests/`，覆盖：

1. 非 ACTION 初态被拒绝；
2. 每个 shadow state 都重新生成候选；
3. 初态非法但前置动作后合法的 intent；
4. 初态合法但前置动作后失效的 intent；
5. 显式 `SWITCH_PHASE` 是最后一步；
6. 最后一个动作自动离开 ACTION 时不伪造 switch；
7. 回溯恢复 state/prefix/trace；
8. 两种顺序均合法且完整状态相等时只保留 canonical 分支；
9. 断连/重连/据点清除/终局不能误判可交换；
10. 计划逐条 replay 必然到达 ACTION 边界；
11. 人类日志阶段分段 replay 与 reducer 一致；
12. continuation evaluator 收到正确 ACTION 边界 state；
13. allocation-potential 的 exact-small/beam 结果确定且最终 replay 合法；
14. evaluator 的 source/version/complete/预算正确记录；
15. exact/budgeted 的 `searchComplete` 和诊断统计正确。

## 验证流程

1. 运行新目录 TypeScript typecheck 和 Vitest；
2. 用 shared 代表性测试局面和现有 v1 日志验证所有输出 intent 都能被 reducer 接受；
3. 在小地图/小兵力局面比较 brute-force 终态集合和交换约简搜索，确认不漏终态；
4. 抽取现有人类日志 ACTION 阶段，核对显式 switch、自动跳过和终局边界；
5. 用 mock continuation evaluator 验证每个 ACTION 叶都在 phase 边界调用 evaluator；
6. 用 deterministic allocation-potential 验证不同 ACTION 末态可比较，且不依赖人工逐候选加点；
7. 统计 raw expansions、unique states、commutedPruned、backtracks、continuationCalls、searchComplete；
8. 生成独立 JSONL，确认不影响现有 il-ppo cache/checkpoint。

## 暂不做

- 不修改 shared reducer；
- 不规划 ADD_POINT 原子序列；
- 不修改现有 il-ppo 原子候选、张量和模型契约；
- 不把人类日志当作最优 teacher；
- 不把 heuristic continuation 当作真实最优加点策略；
- 不把广义可达集分块当作严格正确性证明；
- 不承诺普通大局面 exhaustive；
- 不做 ACTION/ADD_POINT 联合神经模型；
- 不要求 ACTION planner 读取 ADD_POINT planner 的网络结构或内部策略，只依赖 continuation evaluator 接口。