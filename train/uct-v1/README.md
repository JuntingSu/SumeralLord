# train/uct-v1 — 难度 3（链级 UCT）线上 AI

来源：`D:\JuntingSu\model\mcts\lib`（2026-12-15 状态）；不搬运训练专用模块（`driver` / `pool` / `paths` / `weights` / `scripts`）。
内核 import 统一走线上内核 `@dl/shared`；`online.ts` 直接接收线上 `GameState`。

## 现状（2026-12-15）

- **搜索**：链级 UCT（动作=行为链；`ocean_spread` / `toward_hold` 默认枚举；允许"不动直接切相位"）；
- **叶**：我方第 **2** 个下一回合的 ADD_POINT 起点（`leafTurns=2`），值 = `kDelta·(Φ(leaf,ψ=1) − Φ(root,ψ=0))`，`kDelta=0.2`；
- **动态 sims**：先跑 `simChunk=1200`，根动作"已明确"（首名访问占比 > 90% 或 `best−second > 2·SE`）即停，
  否则加块直到上限 `simulations=6400` 或 `timeBudgetMs=30000`；
- **热分支叶展开**：所属根分支访问数 ≥ `250` 的叶，继续向下多搜 1 回合（`deepenExtraTurns=1`）；
- **加点**：进树；位置候选 = 全部我方连兵（据点优先，最多 8）；候选先验 = `ΔΦ(全点数)` softmax × `open`（邻格有空平原/空据点）× 8，PUCT；
- **链**：每原点保留 25 条（`actionTopChains=25`），每行为最多 4 条链；`prior=uniform`、`kDelta=0.2`。

## 文件

| 文件 | 作用 |
|---|---|
| `lib/action.ts` / `lib/actionMcts.ts` | 行为枚举、链展开；链级 UCT（`planTurnUct`） |
| `lib/addpoint.ts` / `lib/addpointV3.ts` | 加点规则 / 旧 v3 宏（进树路径默认不用 v3，保留编译依赖） |
| `lib/phi.ts` | Φ 势函数（两项缺口口径） |
| `lib/threat.ts` | 威胁场（`addpointV3` 的 Δnet 依赖） |
| `lib/features.ts` / `lib/eval.ts` / `lib/legacyApe.ts` | E_te / 旧 E_ape |
| `lib/mcts.ts` / `lib/turnplan.ts` | `mctsDecide` 入口与回合候选计划（难度 2 路径仍用） |
| `lib/board.ts` / `lib/battlefield.ts` / `lib/perf.ts` / `lib/rng.ts` | 棋盘视图、战场可达/割点、计时、确定性 PRNG |
| `lib/online.ts` | 线上入口：`planUctTurn` / `initUctWeights` / `getUctWeights` |

## 调用链

```
backend/src/ai-bot/bot.ts  --computer===3-->  planUctTurn(state, seat)   // @dl/train → train/v1/lib/online.ts 转出
                                                    └─ mctsDecide(..., actionSearch:'uct')
                                                         └─ applyIntent (@dl/shared) 做推演
```

默认参数：外层 30 次模拟，链级上限 6400 次（自适应，块 1200，时间上限 30s），每原点 25 条链，叶 2 回合，
加点进树且位置=全部连兵（据点优先，≤8），`prior=uniform`，`kDelta=0.2` —— 单决策耗时约 5–30s。

## 后续同步

从 `model/mcts/lib` 同步时，重拷上述 15 个文件（`action` / `actionMcts` / `addpoint` / `addpointV3` / `battlefield` /
`board` / `eval` / `features` / `legacyApe` / `mcts` / `perf` / `phi` / `rng` / `threat` / `turnplan`），
把 `'../../game/src/index.js'` 替换为 `'@dl/shared'`；`lib/online.ts` 手工维护。
