# v3 判题工作台（人类标注）

> **用途**：v3 预训练阶段 1（人类加点分配标注）的数据采集工具——人类在真实对局局面上逐步演示加点，标注结果直接写入 data/ 目录，供预训练管线使用。
> **版本**：v0.1（2026-10-05）。
> **关联**：《train/v3/docs/设计备忘-预训练与行动加点分离.md》§1.2。

---

## 1. 定位与数据边界

- 本工作台是 **v3 人类标注工具**（区别于 v2 的 replay-viewer：无日志上传/回放/判题工作台，而是"功能菜单 + 数据采集界面"）。
- **数据只从 `human/data/` 读写**：浏览器经 vite dev 中间件访问 data/ 下的题目与标注结果，不接触日志或其他目录。

## 2. 目录结构

```
human/
├── data/
│   └── addpoint/
│       ├── unlabeled/      # 待标注的加点示范题（采样脚本写入）
│       └── labeled/        # 人类已标注（回填 endPosition + addpointPlan 后移入）
├── public/flags/           # 旗帜图片资源（复用 v2）
├── src/                    # 前端（App = 功能菜单 + 加点示范界面；BoardCanvas 等复用 v2）
├── index.html / package.json / tsconfig.json / vite.config.ts
```

## 3. 运行

```bash
cd train/v3/human
npm install          # 首次
npm run dev          # http://localhost:5181
```

> 构建产物（`npm run build` / `vite preview`）**没有** API 端点，标注写盘仅 dev 模式可用。

## 4. API（vite dev 中间件，只服务 data/）

| 端点 | 方法 | 作用 |
|---|---|---|
| `/api/addpoint/count` | GET | 计数：`{ labeled, unlabeled }` |
| `/api/addpoint/pick` | GET | 从 unlabeled 随机抽一题 + 计数（不移动文件） |
| `/api/addpoint/submit` | POST | 回填 `endPosition` + `addpointPlan` → 写入 labeled、从 unlabeled 移除 |
| `/api/addpoint/reject` | POST | 拒绝作答：题目从 unlabeled 移入 trash |

## 5. 标注流程（加点示范）

1. 启动 `npm run dev`，打开功能菜单 → 点击 **加点示范**；
2. 工作台从 `unlabeled` 随机抽一题，将题目局面（行动阶段结束）经 reducer 演算进加点阶段；
3. 左上角显示 **加点示范（a/b）**（a = 已标注，b = 已标注 + 待标注）与 **当前行动势力：红色/蓝色 · 剩余点数**（先手=红色、后手=蓝色，实时计算）；
4. 点击己方**连兵** +1 点（可连点；点数用尽自动结束回合）；
5. 底部 **悔棋** 撤回最近一步；**结束回合** 将操作序列按规范序（目标格升序）排序、追加 `SWITCH_PHASE`（点数用尽时不再追加）写入 `addpointPlan`，连同 `endPosition`（应用完整方案后的局面）一起提交 → 题目移入 `labeled` → 自动抽下一题；
6. 右上角 **退出** 返回功能菜单（当前题目留在 unlabeled，不保存）。

## 6. 加点示范题格式（data/addpoint/unlabeled/*.json）

```json
{
  "id": "addpoint-000001",
  "kind": "addpoint",
  "createdAt": "...",
  "sourceGameId": "totjlqzfm",
  "sourceFile": "game-006408.jsonl",
  "eventId": 2,
  "turn": 1,
  "seat": 1,
  "points": 5,
  "phase": "ACTION",
  "position": { "...完整 GameState 快照（行动阶段结束局面）..." },
  "endPosition": null,
  "addpointPlan": []
}
```

- `position`：完整局面快照（reducer 可直接使用/演算），工作台无需源日志即可重建；
- `phase`：`ACTION` = 行动阶段结束局面（工作台 apply `SWITCH_PHASE` 进加点）；`ADD_POINT` = 开局 autoSkip 情形（直接可用）；
- 人类标注后：`endPosition` = 应用完整加点方案后的局面，`addpointPlan` = 排序后的意图序列（ADD_POINT 按 coordinate 升序 + 末尾 SWITCH_PHASE，若点数用尽则不追加），`labeledAt` 记录提交时间。

## 7. 采样脚本（数据源）

```bash
npx tsx v3/scripts/sample-addpoint-questions.ts [--count 15000] [--tail-count 3000 | --tail-ratio 0.6] [--max-per-game 5] [--seed <n>]
```

- 从 v1 自对弈日志（`train/v1/runs/logs/`）抽取每个势力**行动阶段结束**的局面（显式切换与 autoSkip 均覆盖），过滤"点数 > 0 且有连兵"；
- 取最近 N 局：`--tail-count`（精确局数）或 `--tail-ratio`（比例，默认 0.6）；
- 分层采样：开局/中盘/残局 × 双座次（6 桶**轮转公平抽取**）+ 每文件上限 `--max-per-game`（多地图覆盖）；
- 产物直接写入 `human/data/addpoint/unlabeled/`，确定性随机（`--seed` 可复现）。

> **容量说明**：总量受 `局数 × max-per-game` 与每局实际候选数共同约束——候选不足 5 的局按实际候选数计。当前题库：最近 3000 局、每局 ≤5 题 → **14309 道**（覆盖 3000 局，分层均衡：开局 ~4988 / 中盘 ~4671 / 残局 ~4650，双座次各半）。

## 8. 与 v3 预训练管线的衔接

- 标注产物（labeled 题目）即 §1.2 的人类最终分配数据源：`addpointPlan`（规范序意图序列）→ 训练管线按 §4.4 归约展开为逐步 BC 目标（饱和 / +1 序列 / 留点 switch）；
- `endPosition` 与 `position` 同源局面，可作价值配对（人类方案 vs 其他方案）数据；
- 当前题库 14309 道（最近 3000 局、每局 ≤5 题），标注吞吐实测后可扩大 `--count` / `--tail-count` 重跑补量。
