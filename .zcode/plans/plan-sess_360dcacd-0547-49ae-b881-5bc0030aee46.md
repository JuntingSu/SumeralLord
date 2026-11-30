## 任务目标

写一个只读统计脚本，对 `train/v1/runs/logs-v45v65-argmax` 下全部（默认 4000 局，可限数）对局做**权威重放**（`packages/shared` reducer 的 `initState` + `applyIntent`），在**每个行动阶段入口**（ACTION 相位起点）记录并统计：

- **a** 当前回合数 `turn`
- **b** 先手/后手（起始座位 seat1=先手，logs 中即先行动方）与**可动兵数量**（= reducer `hasMovableSoldier` 口径：`hasMovement && !(isLinked && strength===1)`）
- **c** 每个可动兵：**兵力**、**可达集大小**（讨论稿02 ％１.２ 口径）、**操作树叶链数**（§4.3 操作树，已确认 = 叶链数）
- **d** 地图大小（rows×columns）

输出：**逐阶段明细 JSONL 落盘 + 控制台聚合统计报告**（均按先手/后手分组）。

## 已确认的口径定义

1. **行动阶段入口检测**（已在 10 局冒烟验证，0 拒绝）：逐条意图重放，应用前若 `phase==='ACTION'` 且 `(turn, seat)` ≠ 上一个已记录入口 → 新入口并度量；若某 `(turn,seat)` 的首条意图是 ADD_POINT 且从未出现 ACTION 入口 → 零长行动阶段（自动跳过，可动兵=0），计入并单独计数（冒烟 10 局为 0）。

2. **可达集（讨论稿02 ％１.２）**：场景构造 = 删除所有其他兵，仅保留**友方连兵**（其格从可达集排除）与**敌方据点兵**（其格也排除；其邻格触发接触失活终点步）；从该兵出发 BFS，步数上限 = **兵力 + 1**；海洋→平原/据点（海洋进入失活）与接触失活均作为**终点步**（写入可达性、不再扩展）。可达集大小 = ≥1 步可达格数（不含起点）。

3. **操作树（§4.3 / %2.1.4）**：纯地形限制生成（**无视一切占位/兵**）；意图 = `(from,to)` 地形合法（to 非全断、`hexDist ≤ to 地形 moveDistance`、to≠from；**允许空间折返**——无 visited 集）；深度上限 = **兵力 + 1**；海洋→平原/据点终点步截止（无子节点）。**叶链数 = 全部最大可行运动路径条数**。关键优化：子树与路径历史无关 → 记忆化 DAG `G(tile, depth, prevIsOcean)`，每张地图预计算一次、全目录按 mapId 缓存，任意兵力查表即得（O(地图格数×最大兵力) 一次）。

## 实现步骤

1. 新建 `train/il-ppo/scripts/measure-action-phase.ts`（仿现有 `temp-measure-*` 脚本风格）：
   - 复用 `env.ts` 的 `parseLogText`、`@dl/shared` 的 `initState/applyIntent/neighborsOf/hexDistance/TERRAIN_PROPS/isFullBreak/TERRAIN`。
   - 实现 `reachableSetSize(...)`（％１.２ BFS）与 `opTreeLeafCount(...)`（记忆化，含 mapId 级缓存）。
   - 重放循环 + 入口检测 + 每入口度量（tile、strength、isLinked、reach、leaves）。
   - **明细 JSONL**（每入口一行）：`{gameId, turn, seat, first, rows, columns, movableCount, soldiers:[{tile, strength, isLinked, reach, leaves}]}` → 默认 `train/il-ppo/runs/action-phase-stats.jsonl`。
   - **聚合报告**（控制台）：入口总数（先手/后手、零长 ACTION 数）；可动兵数分布（总体 + 按回合段 1-5/6-10/11-15/16+）；每兵 兵力/可达集/叶链数 的 均值/最大/p50/p95/p99 + 直方图（叶链数按 log2 分桶）；可达集×兵力、叶链数×兵力 交叉均值表；地图大小分布；每局回合数概览。
   - **完整性校验**：重放终局胜方 vs 日志 `GAME_OVER.winningTeam` 对比，报告不一致数（>0 则提示重放分歧）；统计意图拒绝数（应为 0）。
   - 参数：`logsDir`（默认 `logs-v45v65-argmax`）、`from`、`games`（默认全部）、`outPath`；每 N 局进度输出。
2. 先跑 20 局验证 + 抽查若干入口（手动核对单个兵的 reach/leaves 合理性与边界，如 0 兵力、起点在海洋等）。
3. 基准吞吐（100 局计时）估算全量耗时；若预计 >30 分钟，改用**多进程分片**（child_process 按文件区间切分、各自写分片 JSONL、主进程合并——参照 `train/v1/scripts/pool-worker.ts` 模式），否则单进程全量。
4. 全量运行，汇总关键数字给用户。
5. 删除临时冒烟脚本 `temp-smoke-replay.ts`。

## 边界与取舍

- 零长行动阶段在意图流中不可直接观察，用"首条意图为 ADD_POINT 且无 ACTION 入口"检测（预期极少），计为可动兵=0 条目。
- 重放依赖当前 reducer 版本；与生成日志版本的任何差异会体现为意图被拒或终局不一致——以拒绝数与胜方校验双保险，如实报告。
- 叶链数随兵力指数增长（如 4^26≈4.5e15），用 Number 存储、直方图 log2 分桶；超出 2^53 的精度损失对统计无影响。
- ％１.２ 场景构造的细节（友方连兵格排除、敌方据点兵保留并触发接触失活、敌方据点格自身排除）以代码注释写明。