# il-ppo · 数字领主 AI 训练环境 + IL（模仿学习）

> 目录名 `il-ppo`。技术依据：[docs/il-ppo 技术文档.md](./docs/il-ppo%20技术文档.md)、
> [docs/il-ppo 输入通道.md](./docs/il-ppo%20输入通道.md)、[docs/il-ppo 训练框架.md](./docs/il-ppo%20训练框架.md)、[docs/il-ppo 奖励函数.md](./docs/il-ppo%20奖励函数.md)。

## 管线总览

```
v1 对局日志 (train/v1/runs/logs/game-*.jsonl, game-004461+)
  │  il-extract.ts：重放（权威 reducer）→ 每拍 il-ppo 观测 + 意图标签 → 二进制 IL cache
  ▼
IL cache (runs/il-cache/*.bin)  —— 定长逐拍 uint8 量化
  │  python/train_il.py：按段（阶段边界）切分 → 分层 CE（gate/候选指针/amount）
  ▼
il-checkpoint.pt ── python/export.py（ONNX + 一致性自检）──> il-model.onnx
  │                                                              │
  ▼                                                              ▼
PPO 自对弈（后续阶段）                              scripts/il-check.ts（行为检查判据②）
```

## 目录结构

| 路径 | 内容 |
|---|---|
| `env/format.ts` | 观测格式契约（各通道维度、归一化、二进制读写）；TS ↔ Python 唯一契约 |
| `env/structure.ts` | 结构距离预计算（全图最短距离矩阵，开局一次） |
| `env/networks.ts` | 连兵网络 BFS + 点割集枚举（1~3 点割集，按成员集合缓存重算） |
| `env/tensorizer.ts` | 观测张量化：标量 / 势力 token / 网络 token / 空间平面 / 事件 / 前动作 / 候选；移动力 BFS（模拟 reducer §3.3 规则） |
| `env/env.ts` | 环境封装：日志解析、init/step、事件流、前动作、强制终结（500 步） |
| `scripts/il-extract.ts` | v1 日志 → IL cache（标签优先候选排序、按阶段切段） |
| `scripts/il-check.ts` | 行为检查（判据②）：同状态重放 + ONNX 段级前向 + 分布对比 |
| `scripts/il-play.ts` | 自由对弈检查：模型 argmax vs 随机/规则 AI，能走完率 + halfRate 胜率 |
| `scripts/il-eval.ts` | 200 局 × 3 对手评估（eval-maps）：胜负/上限/先后手统计 + 平均总兵力曲线（CSV+PNG） |
| `scripts/smoke.ts` | 环境冒烟测试 |
| `python/model.py` | il-ppo 网络：多编码器 + LSTM 核 + 分层自回归解码器 |
| `python/data.py` | cache 加载、切段（min 段长 3）、分桶批 |
| `python/train_il.py` | IL 训练：分层 CE、lr 1e-4、早停、曲线 |
| `python/export.py` | ONNX 导出 + PyTorch/ONNX 一致性自检 |
| `env/reward.ts` | 事件驱动中间奖励（il-ppo 奖励函数.md 定稿 + 2026-10-08 修订）+ 终局奖励 ±1000（全局不缩放）；逐拍 items 明细（reward ledger）+ 威慑区计算 |
| `scripts/ppo-rollout.ts` | PPO 采集主编排：多线程并行（§5.3）、β 施加、30% v1 对手、快照池、ledger 汇总 |
| `scripts/ppo-rollout-worker.ts` | rollout 工作线程：温度采样 + 事件切口 + 奖励落地（.feat/.rl 二进制，逐局） |
| `python/ppo.py` | PPO 训练：局级 GAE + 段批裁剪更新 + 熵正则；checkpoint 复用 export.py 导 ONNX |
| `runs/` | 产物：il-cache / weights / 曲线 / 行为检查报告 / ppo rollout / eval |

## 使用

```bash
# 1. 提取 IL cache（数据源 = v1 日志 game-004461+，约 95 万拍）
npx tsx il-ppo/scripts/il-extract.ts                      # 全量（约 3-4 小时）
npx tsx il-ppo/scripts/il-extract.ts --max-games 30       # 小批量验证

# 2. IL 训练（Python 3.11 + torch）
python il-ppo/python/train_il.py --out il-ppo/runs/weights/il-checkpoint.pt

# 3. 导出 ONNX（供 TS 侧行为检查/评估）
python il-ppo/python/export.py --checkpoint il-ppo/runs/weights/il-checkpoint.pt --out il-ppo/runs/weights/il-model.onnx

# 4. 行为检查（判据②：分布同构 + 能走完）
npx tsx il-ppo/scripts/il-check.ts --model il-ppo/runs/weights/il-model.onnx --games 50
npx tsx il-ppo/scripts/il-play.ts --model il-ppo/runs/weights/il-model.onnx --games 20   # vs 随机对手
npx tsx il-ppo/scripts/il-play.ts --model il-ppo/runs/weights/il-model.onnx --games 10 --opponent rule  # vs v1 规则 AI（慢）
```

## PPO（自对弈强化学习）

```
IL checkpoint ──export.py──> ppo.onnx ──ppo-rollout.ts（温度采样自对弈 + 事件奖励）──> .feat/.rl 二进制
     ▲                                                                                        │
     │                                                                                        ▼
ppo.onnx <──export.py── ppo.pt <────────── ppo.py（局级 GAE + 段批 PPO 更新 + 熵正则）
```

```bash
# 1. 初始策略：IL checkpoint → ONNX（已生成 runs/ppo/weights/ppo.onnx）
python il-ppo/python/export.py --checkpoint il-ppo/runs/weights/il-checkpoint.pt --out il-ppo/runs/ppo/weights/ppo.onnx

# 2. rollout（多线程并行采集，默认 8 线程；--beta 为 β 训练参数；30% 局对 v1 对手；--snapshot-dir 为历史快照池）
npx tsx il-ppo/scripts/ppo-rollout.ts --model il-ppo/runs/ppo/weights/ppo.onnx --games 400 --temp 1.0 --beta 0.9 --threads 8 --v1-ratio 0.3 --v1-weights v45 --snapshot-dir il-ppo/runs/ppo/snapshots --out il-ppo/runs/ppo/rollout-000001
npx tsx il-ppo/scripts/ppo-rollout.ts --games 4 --log-json --out il-ppo/runs/ppo/rollout-000001   # 小批量冒烟 + 回放日志 → <out>/logs/game-*.jsonl

# 3. PPO 更新（γ 0.9995 λ 0.95 clip 0.2 熵 0.01 value 0.5，minibatch 4096 拍；β 记录到 checkpoint 元数据）
python il-ppo/python/ppo.py --rollout-dir il-ppo/runs/ppo/rollout-000001 --out il-ppo/runs/ppo/weights/ppo.pt --beta 0.9

# 4. 导出新策略 → 复制到快照池（保留最近 5-10 个）→ 回到步骤 2（下一轮 rollout）
python il-ppo/python/export.py --checkpoint il-ppo/runs/ppo/weights/ppo.pt --out il-ppo/runs/ppo/snapshots/ppo-iter-000002.onnx
```

说明：奖励实现于 `env/reward.ts`（文档定稿条目，2026-10-08 修订：全局不缩放、终局 ±1000、创造威胁/创造骗点威慑精确实现；合理激进/接近据点/消耗反击/消除威胁为显式近似，见文件头注释）；
rollout 每拍 `reward = β × 原始 shaping + 终局(±1000)`（β 由 `--beta` 在采集时施加，§5.5 档位状态随训练配置记录）；
段切分按阶段边界（短段保留，min{阶段意图数,3}）；**事件切口**（原始 shaping 正项总分 > 30，不含负项）标记到 meta 的 GAE_CUT，PPO 训练在 阶段边界 ∪ 事件切口 ∪ 局末 处做 GAE bootstrap（§5.2）；
`ledger.jsonl` 为每局 reward ledger（§5.1）+ 单局 shaping 总量分布（§5.6 训练前测量数据源）。
`--log-json` 输出 v1 兼容 JSONL 回放日志（`env/jsonlog.ts` 写入，`parseLogText` 可读回，
可直接用于回放审查 / il-extract 重新提取 IL 数据（数据自举）/ v3 人工标注；写入/回读一致性有测试覆盖）。
评估对局同理：`il-eval.ts --log-json`。
已知待调项：熵系数/奖励条目权重需首轮正式训练后标定；候选容量统一 128（设计文档 §1.2 修订）。

## IL 标签映射（文档 §6 共识）

- `MOVE/ATTACK` → gate=ACT + 候选指针（(from,to)，容忍 reducer 的 MOVE→ATTACK 自动转换）
- `ADD_POINT` → gate=ACT + 连兵候选指针 + amount bin（{1,2,3,4,5,10,20,全部}）
- `SWITCH_PHASE` → gate=SWITCH（无候选选择标签，不参与 candidate/amount 损失）
- reducer 自动切换（无兵可动/点数用尽）无监督（无意图不产样本）
- 候选容量 IL 阶段 128，标签优先排序置顶；标签不在候选集 → **该拍直接跳过**（§2.2，2026-10-08 修订：不写入 cache，META_VALID 恒 1）
- 切段：按阶段边界；段长 < 3 丢弃；LSTM 段边界重置（与 PPO 切法同构）

## 观测维度（env/format.ts）

| 通道 | 维度 | 说明 |
|---|---|---|
| scalar | 32 | 轮次/阶段/锚势力摘要/敌势力摘要/溢出计数 |
| force token | 8×8 | 势力 token（seat/team/alive/points/连兵/据点/兵力） |
| net token | 4×133 | 连兵网络（势力/成员/据点/位置 + 割集 16×4（坐标×3+残集，2026-10-08）+ 据点距离 64） |
| spatial | 18×15×17 | 地形 5 / 兵力 / 连断 / 移动力 / 反击 / 归属 4 / 威胁 top3 / 可达掩码 |
| events | 16×22 | 最近事件（类型 one-hot 15 + 位置/参数），最新在前 |
| prev | 12 | 前动作 |
| cand | 128×12 | 候选动作（kind/from/to/兵力/距离/地形…） |

空间平面统一 padding 到 15×17（左上对齐）；所有数值归一化到 [0,1] 后量化为 uint8，Python 端 /255 反量化。

## 落地范围与裁剪（相对技术文档）

第一版 IL 环境/管线已落地文档全部主体设计；以下为有意的简化和后续增强项：

- **关系通道**：token transformer 采用类型 embedding + 标准 self-attention（3 层 × 4 头），
  显式"全对全空间偏置 / 接触边 / 可达边 / 结构边"关系图未单独建通道（token 位置信息由网络
  token 的据点坐标、候选 token 的 from/to 坐标特征承载）。**此为设计文档 §3.3/§4.1 的待补项**
  （2026-10-08 评估后暂缓，列为扩展点：后续可在 TokenEncoder 内加空间偏置表）。
- **威胁平面**：按"到达时兵力 = max(1, 当前兵力 − 结构距离)"（§3.4，2026-10-08 修订）降序取 top3。
- **奖励函数（docs/il-ppo 奖励函数.md + 2026-10-08 修订）**：`env/reward.ts` 已实现全部条目（创造威胁/创造骗点威慑按文档定义精确实现；合理激进/接近据点/消耗反击/消除威胁为显式近似，见文件头注释）；IL 阶段无 shaping。
- **点割集**：仅记录 1~3 点割集、上限 16（文档同）；V>40 的网络仅枚举 1~2 点割集控制 O(V³) 开销。
- **强制终结**：500 步、1v1 连兵数 >2 倍判胜/平局（文档共识），已实现于 env.ts。
- **评估协议**（200 局 halfRate）：PPO 验收阶段实施；IL 阶段以判据①②（损失收敛 + 行为检查）为主，
  判据③（对 v1 胜率 40-60%）可用 `il-check` 扩展自由对弈模块后评估。

## 已知限制

- IL 提取为单线程（~5.7s/局，全量约 3-4 小时）；未来可 worker 并行。
- onnxruntime 导出 LSTM 动态 T 轴会产生 shape 校验 warning（无害，前向一致性自检通过）。
- 威胁/可达 BFS 每拍重算（O(兵数×可达集)）；PPO 阶段若嫌慢可缓存"无战斗变化"的帧。
からくり卍ばーすと
