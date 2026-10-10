# 数字领主 AI 训练技术报告

> 面向初次接触本项目的读者。介绍 AI 训练的技术路线、训练管线、游戏内原始信息结构、
> 输入/输出信息结构与内部通信结构，以及训练参数与验收标准。
>
> 代码位置：`train/il-ppo/`（TS 环境/管线 + Python 模型/训练）。
> 权威规格：[il-ppo 设计文档](./../train/il-ppo/docs/il-ppo%20设计文档.md)、
> [il-ppo 改进方案-2026-10-09](./../train/il-ppo/docs/il-ppo%20改进方案-2026-10-09.md)（当前观测格式 v3 的依据）。
> 报告对应版本：观测格式 **v3**（2026-10-09 改造）。

---

## 1. 概述

- **游戏**：数字领主（1v1 六边形网格战棋；多势力设计已推迟，全部按 1v1 执行）。
- **目标**：训练一个神经网络策略（actor-critic），替代 v1 的 MCTS + 权重体系（`train/v1`）。
- **技术路线**：**IL（模仿学习，克隆 v1 对局日志）→ PPO（自对弈强化学习）** 两段式。
  IL 提供"行为像 v1"的起点，PPO 在此基础上用胜负奖励把策略做强。
- **第一轮验收门槛**：200 局内对规则 AI（难度 1）达到 60% 胜率（halfRate 口径）。
- **技术栈**：
  - 环境与数据管线：TypeScript（`tsx` 直跑），复用 `packages/shared` 的权威 `reducer`；
  - 模型与训练：Python 3.11 + PyTorch（CPU）；
  - 跨语言桥：定长二进制缓存（TS 写 / Python 读）+ ONNX（Python 导出 / TS 推理）。

---

## 2. 技术路线

### 2.1 环境即引擎（单一事实源）

- 环境 = `packages/shared` 的权威 reducer：`initState`（开局）+ `applyIntent`（意图结算）。
  **纯函数、全整数、确定性、全信息**——训练、评估、线上推理共用同一引擎，杜绝规则分叉。
- **决策拍 = 一个意图**（MOVE / ATTACK / ADD_POINT / SWITCH_PHASE），一拍对应一次模型前向。
- 事件链（SPAWN / UPDATE / DESPAWN / REJOIN / BREAK / BREAK_JUDGE / FORCE_CLEAR / VICTORY）
  双重用途：**观测输入**（事件通道）+ **奖励信号触发源**（事件驱动 shaping）。
- **强制终结**：从 GAME_START 起算意图数达 **500 步**仍未分胜负时——一方连兵数 >2 倍判其胜，否则平局；
  截断检查在真终局判定之后。训练与验收使用同一套终结规则。

### 2.2 数据来源与自举

- IL 数据源：`train/v1/runs/logs/game-*.jsonl`（v1 MCTS 自对弈日志，含内嵌地图，可完整重放）。
  筛选 **局号 ≥ 4461**（v45~v65 权重段，早期局质量不可靠）。
- PPO 数据源：当前模型自对弈 rollout（可混合固定 v1 对手与历史快照），产物为 `.feat/.rl` 二进制。
- 数据自举：rollout 可同时输出 v1 兼容 JSONL 回放日志，可直接回灌 IL 提取管线。

### 2.3 建模路线（v3）

```
观测帧 ─┬─ 标量编码器 ────────────────┐
        ├─ token 编码器（势力 + 连兵网络）┤
        ├─ 空间编码器（CNN 显式平面）────┤──→ 拼接 → LSTM 核 → decoder ─┬─ 候选头 A（行动池）
        ├─ 事件编码器 ──────────────────┤                              ├─ 候选头 P（加点池）
        └─ 前动作编码器 ────────────────┘                              └─ value 头（critic）
```

- **双候选池**（v3 核心）：行动阶段与加点阶段各有一个候选池与对应的决策头（共享编码器/LSTM/decoder）：
  - 行动池：`(from,to)` 移动对 + SWITCH 槽；MOVE/ATTACK 不区分（由目标地块是否有兵决定结算）；
  - 加点池：`(连兵坐标, 档位)` 组合 + SWITCH 槽；
- **无 gate / amount 独立头**：SWITCH 是候选之一；加点数量是加点候选的参数。
- **LSTM 核**：意图级时间步；**阶段边界重置**，跨事件切口连续。
- **value 头**：输出原始标量（不钳制），PPO 用。

---

## 3. 游戏内原始信息结构（GameState）

AI 决策所依赖的全部游戏状态（`packages/shared`）：

```ts
interface GameState {
  rows: number;           // 行数
  columns: number;        // 列数
  cylindrical: boolean;   // 滚筒地图（左右列相连）
  seed: string;           // 开局随机种子（AI 决策确定性随机源）
  turn: number;           // 全局轮次（从 1 起，末位回绕 +1）
  currentSeat: number;    // 当前行动座次（1..127）
  phase: Phase;           // 'PREPARE' | 'ACTION' | 'ADD_POINT' | 'END'（静止态只会是 ACTION/ADD_POINT）
  forces: ForceState[];   // 全部势力（按 seat 升序，含已灭/无主）
  tiles: TileState[];     // 线性坐标 → 地块（index 0 在左下；滚筒地图列 wrap）
  timeSettings: RoomTimeSettings;
  finished: boolean;
  winners: string[] | null;
  winningTeam: number | null;
}

interface TileState {
  terrain: number;               // 地形编码（见下）
  soldier: SoldierState | null;  // 该地块上的兵（null = 无兵）
}

interface SoldierState {
  owner: number;       // 归属 seat；0=WILD（野生）255=BLOCKER（阻挡）
  strength: number;    // 兵力
  isLinked: boolean;   // 连兵 true / 断兵 false
  hasMovement: boolean;// 本回合是否还有移动力
  counter: number;     // 剩余反击次数（据点为 COUNTER_INFINITE）
}

interface ForceState {
  seat: number; team: number; name: string; flag: number; playerId: number | null;
  isAI: boolean; computer: number; exists: boolean; alive: boolean;
  points: number;      // 可支配点数（跨回合累积，无清零）
}
```

### 3.1 地形（连通性与属性）

| 编码 | 名称 | 连通性 | 据点 | 反击 | 移动 | 备注 |
|---|---|---|---|---|---|---|
| 0 | 平原 PLAIN | NORMAL | 否 | 1 | 1 | 从海洋进入失活 |
| 1 | 据点 CITY | FULL_LINK | **是** | ∞ | 1 | 接触失活（邻格有非同队兵则失活） |
| 3 | 海洋 OCEAN | HALF（半断） | 否 | 1 | 1 | 永为断兵；从海洋出发进入他地形失活 |
| 4 | 山地 MOUNTAIN | FULL_BREAK（全断） | 否 | 0 | 0 | 不可存在兵、不可通过 |
| 5 | 虚空 VOID | FULL_BREAK（全断） | 否 | 0 | 0 | 同上 |

- **结构边（预计算）**：地形静态，开局对每张图做全源 BFS 得到最短距离矩阵；
  可达判据 = **结构距离 ≤ 兵力 − 1**（连兵/断兵一致，每步移动消耗 1 兵力）。
- 六边形邻接：odd-r 布局（0 基奇数行右移半格）；邻接表顺序与行奇偶相关。

### 3.2 玩家意图（AI 的输出目标 / 日志的输入）

```ts
type PlayerIntent =
  | { intentType: 'MOVE';       from: number; to: number }
  | { intentType: 'ATTACK';     from: number; to: number }
  | { intentType: 'ADD_POINT';  coordinate: number; amount: number }
  | { intentType: 'SWITCH_PHASE' }
```

### 3.3 事件链（奖励与观测共用）

一级（玩家发起）：MOVE / ATTACK / SURRENDER / SWITCH_PHASE / END_TURN；
二级（兵操作）：INIT / ADD_POINT / SPAWN / UPDATE / DESPAWN；
三级（连断修复）：REJOIN / BREAK / BREAK_JUDGE；
四级（清除/胜负）：FORCE_CLEAR / VICTORY。
事件携带 tile 地址、兵力 before/after 等字段（SPAWN/DESPAWN 携带 `soldier`）。

---

## 4. 输入信息结构（模型观测，格式 v3）

每次决策构建一帧定长观测，共 7 个通道 + 训练标签元数据。所有数值由 TS 端归一化到 `[0,1]`
并量化为 uint8（`×255`），Python 端 `/255` 反量化。

| 通道 | 维度 | 内容 |
|---|---|---|
| `scalar` | 32 | 轮次、当前座次、阶段 one-hot、锚势力摘要（点数/连兵数/据点数/总兵力/可动兵数/候选数）、敌势力摘要（据点/兵力/连兵/点数 ×4）、溢出计数、回合意图数、存活势力数 |
| `force` | 8×8 | 势力 token：seat / 相对队伍 / 存活 / 点数 / 连兵数 / 据点数 / 总兵力 / 有效标记 |
| `net` | 4×133 | 连兵网络 token：所属势力 / 成员数 / 据点数 / 据点中心坐标(r,c) / **点割集 16×4**（割集兵坐标×3 + 残集兵数量，不足 3 点用 255 填充）/ 据点距离 64 |
| `spatial` | 18×15×17 | 显式空间平面（padding 到 15×17，左上对齐）：地形 one-hot 5 / 己方兵力 / 敌方兵力 / 连断性 / 己方移动力 / 反击值 / 归属 4（锚/同队/敌对/中立）/ **威胁 top3**（到达时兵力 = max(1, 兵力 − 结构距离) 降序前 3）/ 可达性掩码 |
| `events` | 16×22 | 最近 16 个事件（最新在前）：类型 one-hot 15 + tile/from/to/amount/兵力/相对座次 |
| `prev` | 12 | 锚势力上一个意图：有/无 + 类型 one-hot 4 + from/to/coordinate/amount |
| `cand` | 128×23 | 候选动作（双池统一 23 维，布局按池不同，多余维恒 0；见下） |

### 4.1 候选特征布局（23 维）

| 池 | 维度布局 |
|---|---|
| **A 池（行动）** | `[0]`kind(0=MOVE/0.5=ATTACK) `[1]`from `[2..7]`**方向 one-hot 6** `[8]`from 兵力 `[9]`to 兵力 `[10]`结构距离 `[11]`to 是据点 `[12]`to 地形 `[13]`from 断兵 `[14]`to 反击 `[15]`我方点数 `[16]`**回合数** `[17]`**目标打击力** `[18]`有效 `[19]`SWITCH 标记 `[20..22]`0 |
| **P 池（加点）** | `[0]`kind(1=ADD_POINT) `[1]`坐标 `[2..7]`**档位 one-hot 6** `[8]`兵力 `[9]`地形 `[10]`**敌兵距** `[11]`**敌据点距** `[12]`**开放性** `[13]`我方点数 `[14]`**回合数** `[15]`有效 `[16]`SWITCH 标记 `[17..22]`0 |

关键设计（v3）：

- **方向表示**：to 必然是 from 的邻格（移动距离 1），故用**统一轴向六方向 one-hot** 取代 to 绝对坐标
  （偶/奇行各一张 deltas→方向查表）——**地图尺寸无关**，解决跨图泛化；
- **目标打击力**（A 池）：`Σ_{我方有移动力兵 i} max(0, strength_i − 结构距离(i, to))`（to 有兵时；否则 0）；
- **位置价值**（P 池）：敌兵距 / 敌据点距（结构距离查表，不可达记 99）+ **开放性布尔**
  （六邻格存在"非友兵且地形非全断/半断"的格 → 1，即"该兵能不能打出去"）；
- **SWITCH 槽**：两池末尾各一个，类型标记 + 其余字段全零。

### 4.2 加点档位（v3：二进制倍增）

- 档位 = **{1, 2, 4, 8, 16, 32}**（6 档）：任意加点量（1~63）唯一二进制分解，每兵每档至多一次；
- v1 数据改造：同一阶段内**同一坐标的加点合并求和 → 二进制分解 → 排序**（坐标不减、同坐标档位升序）；
- **每兵每档至多一次**由候选枚举在**提取与推理双侧统一排除已用组合**实现（不设特征维），
  训练与推理口径一致。

### 4.3 训练标签元数据（meta，6 维 int16）

| 索引 | 字段 | 说明 |
|---|---|---|
| 0 | CAND_IDX | 标签候选槽位（行动拍 = A 池槽；加点拍 = P 池槽；SWITCH = 池末槽） |
| 1 | VALID | 标签是否在候选集内（1/0） |
| 2 | SEG_BOUNDARY | 本拍是新段第一拍（阶段边界，LSTM 重置） |
| 3 | PHASE | 0=ACTION 1=ADD_POINT |
| 4 | SEAT | 本拍行动座次 |
| 5 | GAE_CUT | 事件切口后的新段第一拍（PPO 用，IL 恒 0） |

---

## 5. 输出信息结构（模型输出 → 意图）

### 5.1 网络输出

| 输出 | 形状 | 说明 |
|---|---|---|
| `cand_A` | (B,T,128) | 行动池候选 logits（无效槽 -inf 掩码） |
| `cand_P` | (B,T,128) | 加点池候选 logits（同上） |
| `value` | (B,T) | 状态价值标量（PPO 用；IL 不监督） |

### 5.2 解码为意图

按当前阶段选择对应头，argmax（评估/IL 检查）或温度采样（PPO rollout）：

| 选中的槽 | 产出意图 |
|---|---|
| A 池 kind=MOVE | `MOVE { from, to }` |
| A 池 kind=ATTACK | `ATTACK { from, to }` |
| P 池 (坐标, 档位) | `ADD_POINT { coordinate, amount: AMOUNT_BINS[档位] }` |
| 任一池的 SWITCH 槽 | `SWITCH_PHASE` |

无合法动作时 SWITCH 槽兜底（reducer 亦有自动切换）。

---

## 6. 内部通信结构

### 6.1 TS ↔ Python：IL 缓存二进制（唯一观测契约）

```
文件布局：header(64B) + records(N × recordBytes) + 拍数(u32 tail)
header：magic 'V4ILCACHE'(10B) + version(u16) + recordBytes(u32) + rows(u16) + cols(u16) + records(u32)
record（v3，recordBytes = 8538）：
  uint8 × 8526（scalar/force/net/spatial/events/prev/cand 按序拼接）
  int16 × 6（meta，12 字节）
```

- 契约定义于 `env/format.ts`（TS），Python 端 `python/data.py` 独立实现同一布局并做
  magic/version/recordBytes 校验（任一不符直接报错，防止口径漂移）；
- 每文件最多 200,000 拍（`RECORDS_PER_FILE`）。

### 6.2 PPO rollout 轨迹（`.feat` + `.rl`）

- `.feat`：与 IL 缓存同格式（每拍观测 + meta），header 内 `rows/cols` 为地图尺寸；
- `.rl`：`magic 'V4RLDATA'` + header 16B + N×(4×float32)：
  **`[候选 logp, reward, value, done]`**（reward 已含 β 缩放与终局奖励）。

### 6.3 多进程通信（rollout 主编排 ↔ worker）

- `scripts/ppo-rollout.ts` 作为父进程，按 `--threads`（默认 8）`spawn` 同构 `tsx` 子进程；
  局号按 `[--start, --start+--count)` 切分，**进程间无运行时通信**（仅命令行参数下发、各写各的文件）；
- worker 每局结束向 **stdout 输出一行 JSON**（奖励 ledger 摘要），父进程汇总为 `ledger.jsonl`。

### 6.4 模型产物（checkpoint / ONNX）

- checkpoint（`.pt`）：`{ config: {d_model}, state_dict, epoch, val_total }`（PPO 另含 `hyper` 超参快照与 `rollout_dir`）；
- ONNX：`python/export.py` 导出，输入 `scalar/force/net/spatial/events/prev/cand`，
  输出 **`cand_A / cand_P / value`**；导出时做 PyTorch↔ONNX 前向一致性自检（含 mask 位一致性）。

### 6.5 报告与日志产物

| 产物 | 内容 |
|---|---|
| `runs/weights/il-curve.csv` / `train-il.log` | IL 每 epoch 训练/验证损失（act/add/total） |
| `runs/il-check-report.json` | 行为检查：行动池/加点池 top-1、动作分布（模型 vs v1）、验收线判定、`overallPass` |
| `runs/il-play-report.json` | 自由对弈：走完率、halfRate、平均步数、动作分布 |
| `runs/eval/eval-stats.csv` + `eval-*.csv` + `eval-curve.png` | 判据③ 评估：三场景胜负统计与平均总兵力曲线 |
| `runs/ppo/<rollout>/ledger.jsonl` | 每局奖励 ledger（各 shaping 条目累计 + 单局正/负项总量） |
| JSONL 回放日志（`env/jsonlog.ts`） | v1 兼容格式（`parseLogText` 可读回），供回放审查/数据自举 |

---

## 7. 训练管线

```
v1 对局日志 (train/v1/runs/logs/game-004461+)
  │ il-extract.ts：重放权威 reducer → 逐拍观测 + 意图标签（加点：合并→二进制分解→排序；turn>16 不产样本）
  ▼
IL cache v3 (runs/il-cache/*.bin)
  │ train_il.py：按阶段切段 → 段批（同长分桶）→ 单一 CE 按 phase 路由双头
  ▼
il-checkpoint.pt ── export.py（ONNX + 一致性自检）──> il-model.onnx
  │                                                      │
  │                                                      ├─ il-check.ts（判据②：双池 top-1 + 分布同构 + 走完）
  │                                                      ├─ il-play.ts（自由对弈：走完率 + halfRate）
  │                                                      └─ il-eval.ts（判据③：200 局 × 3 对手）
  ▼
PPO：ppo.onnx ← export.py ← ppo.pt ← ppo.py（局级 GAE + 段批裁剪更新 + 熵正则）
        │                              ▲
        └─ ppo-rollout.ts（多进程并行采样；β 施加；v1 对手混合；快照池；事件切口）
                                        │
                            快照池（历史 ONNX，留最近 5-10 个）
```

步骤细则：

1. **IL 提取**：重放 v1 日志（`applyIntent` 逐条结算），每决策拍生成观测 + 标签；
   加点阶段按 v3 规范化（合并 → 二进制分解 → 坐标+档位升序排序）；`turn > 16` 的拍只执行不产样本。
2. **IL 训练**：流式（val 集入内存、train 集逐文件加载即训即释放）；损失 = 候选 CE
   （行动拍 → A 头、加点拍 → P 头），梯度裁剪 0.5；val 损失连续 3 epoch 无改善即早停，保存最优。
3. **导出与检查**：ONNX 导出 → 行为检查（判据②）→ 自由对弈参考。
4. **判据③ 评估**：200 局 × 3 场景（v1 MCTS / 规则 AI / random），地图池轮换 + 先后手轮换，固定 seed。
5. **PPO 采样（rollout）**：多进程并行；对局模式 = 自对弈（对手从**历史快照池**随机抽，池空则对自身）
   + 固定 v1 对手（`--v1-ratio`）；每拍 `reward = β × 原始 shaping`；终局 ±1000 加到双方最后一拍（done=1）；
   **事件切口**：该拍原始 shaping 正项总分 > 30 → 下一记录拍标记 GAE_CUT（只切 GAE，LSTM 不跨段重置）。
6. **PPO 更新**：局级 GAE（在 阶段边界 ∪ 事件切口 ∪ 局末 处 bootstrap）→ 变长段按长度分桶成批
   （minibatch 4096 拍）→ 裁剪目标 + value 回归 + 熵正则 + advantage 批内 z-score。
7. **β 降档循环**：β 作为训练参数**每次启动时显式给出**（0.9 → 0.5 → 0.1 → 0），
   每档训练若干迭代让 value 跟上，按行为判据 + 胜负判据决定降档。
8. **验收**：200 局固定 seed，对规则 AI halfRate ≥ 60%，回放全量落盘并抽样审查。

---

## 8. IL（模仿学习）训练原理与方案

IL 阶段的目标不是"把 AI 练强"，而是**得到一个行为像 v1 的策略作为 PPO 起点与基线对手**
（判据③ 明确要求对 v1 胜率 40-60%：太高说明没学到 v1 的行为分布，太低说明克隆失败）。
本章展开讲数据如何构建、输入为何这样设计、损失如何定义、训练与验收如何进行。

### 8.1 问题设定：逐拍决策克隆

- **训练样本的原子单位是"决策拍"**：在 `ACTION` / `ADD_POINT` 两个静止态下，当前行动方各有一个待决策意图；
- 样本 = （该拍观测，该拍的"正确动作"标签）；目标是让模型在每个决策点上复现 v1 的选择；
- 之所以不学"整个回合"或"整局"，是因为**决策拍是游戏的最小决策粒度**——一个回合包含多个意图，
  每个意图都对应一次模型前向（推理时同样如此），因此训练与推理的分辨率必须一致。

### 8.2 数据构建（`il-extract.ts`）

**第一步：重放权威 reducer。** 不从日志里"猜"局面，而是 `GAME_START → initState`、
逐条 `applyIntent` 推进——每拍的观测都来自与对局完全相同的引擎状态。这保证：
（a）观测永远不会与真实对局不一致；（b）日志只要可重放，数据就可无限重建（提取是确定性的，
同一日志两次提取逐字节一致）。

**第二步：标签映射。** 把 v1 的意图映射到"候选槽位"：

| v1 意图 | 标签 |
|---|---|
| MOVE / ATTACK `(from,to)` | 行动池对应 `(from,to)` 候选槽（容忍 reducer 的 MOVE→ATTACK 自动转换） |
| SWITCH_PHASE | 行动池/加点池的 SWITCH 槽 |
| ADD_POINT `(坐标, 数量)` | 加点池 `(坐标, 档位)` 组合槽（经下方规范化） |

reducer 的**自动**阶段切换（无兵可动 / 点数用尽）不产生显式意图 → 该拍没有标签（模型不与 v1 对齐，
但观测照常进入段内，供 LSTM 学习状态演化）。

**第三步（v3 核心）：加点数据规范化。** 这是 IL 数据质量的关键，分四步：

1. **可交换性前提**：同一加点阶段内对同一批坐标加点，**执行顺序不影响终局**（加法交换律）。
   因此 v1 日志里的加点序列顺序是"实现细节"，不是需要克隆的行为；
2. **合并求和**：同一阶段内**同一坐标**的全部加点意图合并为一条（`+1, +1, +1` → 合计 `3`）。
   v1 被设计为逐点加点，逐点序列会让模型只学会"+1"，与"灵活分配点数"的目标行为不符；
3. **二进制分解**：合计值唯一分解为 **{1,2,4,8,16,32}** 的组合（`3` → `+1, +2`；`10` → `+2, +8`）。
   二进制倍增档位的好处：**任意 1~63 的加点量都有唯一表示**，标签无歧义、无需"最近档位"映射；
4. **排序**：全阶段操作按 **坐标不减，同坐标档位升序** 排序后重放。
   由于可交换，排序无损；收益是**标签唯一化**——同一局面只有一种规范表示，
   消除了"同局面不同顺序对应不同标签"的顺序噪声（v2 时代加点候选 top-1 仅 23.6% 的重要原因）；
   推理侧无须施加顺序约束（可交换性兜底：模型即使输出逆序，执行结果相同）。

此外，**"每兵每档至多一次"**（分解唯一性的数学基础）由候选枚举在**提取与推理双侧统一排除已用组合**
实现——模型看到的候选里永远不含已用档位，训练与推理口径一致（不依赖模型学习该约束）。

**第四步：回合截断与容量处理。**
- **`turn > 16` 的拍不产样本**（v1 后期多为弱模型互耗的垃圾时间，行为参考价值低），但状态继续推进；
- 单兵合计 > 63 不处理（数据侧跳过）；
- **候选容量 128 + 标签优先置顶**：命中标签的候选被排到 index 0，其余按原序填充，超出部分截断
  （溢出量记入标量通道，模型可知"候选被截断过"）。

产出：**IL 缓存 v3**（定长二进制，`recordBytes = 8538`；每文件 ≤ 200,000 拍），
是 TS 与 Python 之间唯一的观测契约。

### 8.3 输入表示为何这样设计

| 设计 | 动机 |
|---|---|
| **双候选池**（行动池 20 有效维 / 加点池 17 有效维，统一张量 23 维） | 两类决策的"候选语义"不同（选移动目标 vs 选加点位置与数量）。共用一套 query/proj 会让两类偏好互相拉扯、并浪费大量无关特征维；分叉决策层（共享编码器/LSTM/decoder）保留多任务表示学习的收益 |
| **方向 one-hot 取代 to 绝对坐标** | 移动候选的 to 必为 from 的邻格（移动距离恒 1），方向是**地图尺寸无关**的语义（9×9 与 15×17 上"向左上推进"同义）；绝对坐标在不同尺寸地图上分布不同，泛化差 |
| **位置价值特征**（P 池：敌兵距 / 敌据点距 / 开放性布尔） | 实测 v1 加点位置系统性偏向"靠近敌人（敌距 2.23 vs 随机基线 3.85）+ 有可打出去的开口（开放性 55.8% vs 36.9%）"。这些信息若不在候选特征里，模型必须从全局观测自行推断，128 候选点乘时学不会（v2 实测加点候选 top-1 仅 23.6%）。放进候选特征后，"哪个位置值得加点"变成一级匹配 |
| **目标打击力**（A 池） | `Σ max(0, 兵力 − 结构距离)` 聚合"我方所有可动兵对该目标的可投入兵力"，用于评估"打这个目标值不值" |
| **回合数 turn 进入候选特征** | 候选价值随时局阶段变化（早期扩张 / 中后期决战），让模型在候选层面直接条件化于时间 |
| **归一化 + uint8 量化** | 所有数值归一化到 [0,1] 后量化，缓存体积可控、跨语言读取零歧义 |

### 8.4 训练目标（`train_il.py`）

- **损失 = 单一交叉熵，按阶段路由**：
  `L = CE(cand_A[行动拍], 标签槽)` + `CE(cand_P[加点拍], 标签槽)`；
  一次前向同时算出两个池的 logits，但**每拍只用对应池计算损失**（另一池的 logits 该拍不参与梯度）。
- 为什么是分类而非回归：候选选择天然是"从最多 128 个离散候选中选一个"，
  交叉熵直接最大化正确候选的 logit；`value` 头在 IL 阶段**不监督**（留给 PPO）。
- 无效候选槽以 `-inf` 掩码，CE 不受影响。

### 8.5 训练流程与优化细节

- **切段与段批**：按**阶段边界**切段（LSTM 段边界重置），段内 LSTM 跨拍滚动；
  变长段**按段长分桶**、同长段成批（`--batch-segments 64`）——既避免 padding 浪费，又保持批内形状一致；
  短段保留不丢弃（v1 的阶段可能只含 1-2 个意图）。
- **流式训练**：验证段一次性收集入内存（约 10%），训练段**逐文件加载 → 训练 → 释放**，
  使内存与数据总量解耦（93 万拍级别数据集在普通机器上可训）。
- **验证集划分**：按段内容做**确定性 hash**（座次 / 相位 / 段长——**不含标签字段**）划分，
  跨 epoch 稳定且不泄漏标签信息；同一段永远属于同一侧。
- **优化**：Adam（lr 1e-4，IL 阶段不衰减）、梯度裁剪 0.5、每 epoch 保存"验证损失最优"的 checkpoint；
  **早停**：验证损失连续 3 个 epoch 无改善即停止（单次训练上限 30 epoch）。
- **续训**：`--resume` 可从已有 checkpoint 继续（校验 d_model 与 state_dict 兼容），epoch 编号延续。

### 8.6 验收与诊断

IL 的退出判据是**顺序执行**的三关（详见 §9.4）：① 验证损失收敛；② 行为同构（行动池/加点池 top-1 各 ≥45%、
走完率 ≥80%）；③ 对 v1 胜率 40-60%。

其中**判据②（行为检查）**是 IL 的核心度量，它用 teacher forcing 方式重放 v1 日志：
每拍在 v1 的真实局面上让模型 argmax 解码，与 v1 的动作比较，输出：

- 行动池 / 加点池 top-1 准确率（拆分统计，避免"总量掩盖短板"）；
- 动作类型分布（模型 vs v1）——检查是否塌缩（如"几乎不切换阶段""只会移动不会攻击"）；
- 能走完率（模型闭环走完整局的比例）。

**这套拆分的意义**：v2 时代单一的"候选准确率 37%"曾掩盖了"加点位置选择只有 23.6%"这一主瓶颈——
拆分统计直接暴露了"点数被加在错误位置 → 行动阶段无兵可用 → 不会进攻"的失败链，
是 v3 全部改造（加点规范化、位置价值特征、双池）的直接依据。

### 8.7 已知限制

- 加点规范化的收益取决于 v1 原始顺序的混乱程度（若 v1 本身接近有序，去噪收益有限）；
- 位置价值特征（敌兵距等）在提取时按局面签名缓存，跨帧复用；其计算使提取耗时略增；
- IL 的上限是"v1 行为"——攻击时机、进攻主动性受 v1 自身保守程度的限制，
  真正变强需要 PPO 阶段（这正是把 IL 定位为"起点"而非"终点"的原因）。

---

## 9. 训练参数与验收标准

### 9.1 模型超参

| 项 | 值 |
|---|---|
| token_dim（d_model） | 128 |
| 关系 transformer | 3 层 × 4 头 |
| 空间编码通道 | 48 |
| LSTM hidden | 256 |
| 解码器 hidden | 256 |
| 候选容量 | 128（A/P 两池各自独立） |
| 参数量 | ≈ 1.52M |
| amount 档位 | {1,2,4,8,16,32} 6 档（二进制唯一分解） |

### 9.2 IL 训练参数

| 参数 | 值 | 说明 |
|---|---|---|
| `--cache-dir` | `runs/il-cache` | IL 缓存目录 |
| `--out` | `runs/weights/il-checkpoint.pt` | 最优 checkpoint 输出 |
| `--epochs` | 30（上限） | 实际由早停决定 |
| `--lr` | 1e-4 | Adam |
| `--batch-segments` | 64 | 每批段数（同长分桶） |
| `--val-ratio` | 0.1 | 验证集比例（按段内容确定性 hash 划分，不含标签信息） |
| `--resume` | 路径（可选） | 从已有 checkpoint 续训（校验 d_model 与 state_dict） |
| `--seed` | 0 | 全部随机源 |
| 早停 | patience 3 | 验证损失连续 3 epoch 无改善即停 |
| 梯度裁剪 | 0.5 | |
| 数据筛选 | 局号 ≥ 4461；`--turn-cutoff 16` | 局号与回合截断 |

### 9.3 PPO 参数（超参表）

| 模块 | 参数 | 值 |
|---|---|---|
| 折扣 | γ | 0.9995 |
| GAE | λ | 0.95 |
| 采集 | 每次迭代规模 | 20-50 万拍（多线程并行，默认 8 线程） |
| 采集 | 采样温度 | 1.0（训练采样）；评估 argmax |
| 采集 | 对手混合 | 自对弈（历史快照池随机）+ 固定 v1 对手（`--v1-ratio`，默认 0.3） |
| 采集 | β（shaping 权重） | 显式训练参数，启动时给出（阶梯 0.9→0.5→0.1→0） |
| 更新 | minibatch | 4096 拍（变长段按长度分桶） |
| 更新 | epochs | 4 |
| 更新 | clip ε | 0.2 |
| 优化 | lr | 3e-4（后期线性衰减至 1e-4） |
| 优化 | max_grad_norm | 0.5 |
| 损失 | value 系数 | 0.5 |
| 损失 | entropy 系数 | 0.01（后期 0.005） |
| 归一化 | advantage | batch 内 z-score（必做） |
| 奖励 | 终局 | 胜 +1000 / 负 −1000 / 平 0（原始量级，不缩放） |

### 9.4 验收标准与方式

**IL 阶段三判据（顺序执行）**

1. **验证损失收敛**——连续 3-5 epoch 不再下降（早停机制判定，`train-il.log`/`il-curve.csv` 可查）；
2. **行为检查（判据②，`il-check.ts`）**——同状态重放 v1 日志（加点按 v3 规范化后逐操作对比），
   argmax 解码与 v1 实际动作比较：

   | 验收项 | 门槛 |
   |---|---|
   | 行动池候选 top-1 | ≥ **45%** |
   | 加点池候选 top-1（含档位） | ≥ **45%** |
   | 完整走完率 | ≥ **80%** |
   | 动作类型分布（MOVE/ATTACK/ADD_POINT/SWITCH） | 与 v1 分布同构（报告项；SWITCH 比例**不单独验收**） |

   脚本输出逐项 PASS/FAIL 与 `overallPass`（写入 `il-check-report.json`）。
3. **对 v1 评估胜率 40-60%**（`il-eval.ts`，200 局 halfRate 口径）——克隆保真确认
   （IL 不强不是退出障碍，行为不像才是）。

**PPO 阶段验收**

- 200 局固定 seed（地图池轮换 + 先后手轮换），argmax 解码，**对规则 AI（难度 1）halfRate ≥ 60%**；
- 对 v1 模型胜率作为第二基线；回放全量保留并抽样审查（防被动 exploit——胜率之外的独立检查维度）；
- 反例警戒：PPO 更新后胜率不得低于 IL 基线（历史教训：value 头未归一化时 vf 损失可主导训练、
  破坏共享表示，导致策略全面退化）。

---

## 附录 A：目录与文件速查

| 路径 | 作用 |
|---|---|
| `env/format.ts` | 观测格式契约（维度/归一化/二进制读写）——TS 与 Python 的唯一契约 |
| `env/env.ts` | 环境封装（日志解析、init/step、事件流、前动作、强制终结） |
| `env/tensorizer.ts` | 观测张量化（标量/势力/网络/空间/事件/前动作/候选；移动力 BFS） |
| `env/structure.ts` / `env/networks.ts` | 结构距离矩阵 / 连兵网络 BFS + 点割集枚举 |
| `env/reward.ts` | 事件驱动中间奖励 + 终局奖励 + reward ledger |
| `scripts/il-extract.ts` | v1 日志 → IL 缓存（含 v3 加点规范化） |
| `scripts/il-check.ts` / `il-play.ts` / `il-eval.ts` | 行为检查 / 自由对弈 / 判据③ 评估 |
| `scripts/ppo-rollout.ts` / `ppo-rollout-worker.ts` | PPO 采集主编排 / 工作进程 |
| `python/model.py` / `data.py` / `train_il.py` / `ppo.py` / `export.py` | 网络 / 数据加载 / IL 训练 / PPO 训练 / ONNX 导出 |
| `runs/` | 全部产物（il-cache / weights / ppo / eval / 报告） |

## 附录 B：术语表

- **意图（intent）**：一次玩家决策，即一拍；
- **阶段（phase）**：回合内 ACTION（行动）与 ADD_POINT（加点）两个静止态；
- **连兵/断兵**：`isLinked`，连兵受据点/网络约束，断兵脱离网络；
- **点割集**：删除后使连兵网络断开且一部分无据点的点集（网络脆弱性特征）；
- **shaping**：事件驱动的中间奖励（相对终局 ±1000 的稀疏奖励）；
- **事件切口**：原始 shaping 正项总分超过阈值的位置，作为 GAE bootstrap 边界（只切 GAE）；
- **快照池**：PPO 自对弈对手的历史策略池（防同质化退化）。
