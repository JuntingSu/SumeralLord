# train/uct-v1 — 难度 3（链级 UCT）线上 AI

来源：`feat/ai-mcts-training` 分支工作区的 `train/mcts/lib`（2026-12-14 状态）。

## 与 feat 分支的差异

feat 分支的 `train/` 已拆成自包含仓库，自带一份训练内核 `train/game`（线上内核的副本），
UCT 代码全部通过 `../../game/src/index.js` 引用它。本目录**不搬运内核**：

1. 13 个模块里的内核 import 统一改为线上内核 `@dl/shared`；
2. `online.ts` 直接接收线上 `GameState`（去掉了 `OnlineStateLike` / `fromOnlineState` 结构转换）。

这样 AI 的推演与服务器、前端走同一份 reducer，**不存在规则分歧**（也就不需要为了 AI 去动
`packages/shared` 的 reducer）；代价是 UCT 的计划选择（哈希派生种子）与 feat 线上版不完全相同，
属于同分选择差异，不影响搜索与评估。

## 文件

| 文件 | 作用 |
|---|---|
| `lib/action.ts` / `lib/actionMcts.ts` | 行动阶段行为枚举、链展开；链级 UCT 搜索（`planTurnUct`） |
| `lib/addpoint.ts` | 加点阶段方案（规则位 / 启发位） |
| `lib/phi.ts` / `lib/features.ts` / `lib/eval.ts` | Φ 势函数、E_te 特征与权重 |
| `lib/legacyApe.ts` | 旧 E_ape 打分（仅 `prior:'ape'` 用） |
| `lib/mcts.ts` / `lib/turnplan.ts` | 回合级 MCTS 与回合候选计划 |
| `lib/board.ts` / `lib/battlefield.ts` | 棋盘视图、战场可达/割点 |
| `lib/perf.ts` / `lib/rng.ts` | 计时与确定性 PRNG |
| `lib/online.ts` | 线上入口：`planUctTurn` / `initUctWeights` / `getUctWeights` |

训练专用模块（`driver` / `pool` / `paths` / `weights` / `scripts`）未搬运。

## 调用链

```
backend/src/ai-bot/bot.ts  --computer===3-->  planUctTurn(state, seat)   // @dl/train → train/v1/lib/online.ts 转出
                                                    └─ mctsDecide(..., actionSearch:'uct')
                                                         └─ applyIntent (@dl/shared) 做推演
```

默认参数与 feat 线上版一致：外层 30 次模拟，链级 1200 次模拟，每原点 25 条链，叶交还 4 手，
加点进树且位置走现行规则，单决策 2.5 s 时间预算（`timeBudgetMs`）。

## 后续同步

从 feat 同步 UCT 改进时，只需重拷上述 13 个文件，并把 `'../../game/src/index.js'` 替换为
`'@dl/shared'`；`lib/online.ts` 需按本目录的差异手工合并。
