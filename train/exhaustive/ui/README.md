# 标注工作台（exhaustive/ui）

给 `train/exhaustive` 的枚举结果做人工标注的本地界面。**只做标注**，不负责枚举、不负责传播。

## 启动

```bash
# 先有运行目录（run.ts 建的）
npx tsx train/exhaustive/scripts/run.ts train/eval-maps/map_gl2oah0g.json train/exhaustive/runs/gl2oah0g-r1 --N=20

# 启动工作台
npx tsx train/exhaustive/scripts/annotate.ts train/exhaustive/runs/gl2oah0g-r1 --port=5173
# open http://127.0.0.1:5173
```

参数：`--port`（默认 5173）、`--by`（写进事件的标注人，默认 human）、`--map`（默认取 `meta.json` 的 `map.path`）、`--host`。

## 数据流

```
枚举器 ──emit req──▶ events.jsonl ◀──emit human/unable── 工作台
                         │
                         ├─ 首次：RunStore.open 重放（建图 + 历史状态）
                         └─ 之后：只增量 tail 新增事件行
```

- 读：`store.stateOf(node)` 还原局面、`store.requests` 找待标注节点；标签状态由事件增量维护。
- 写：向 `events.jsonl` 追加与 `label.ts` **完全同构**的事件：

```json
{"k":"human","node":6,"v":1,"by":"human","at":"..."}   // v: 1=优, 2=劣
{"k":"unable","node":6,"by":"human","at":"..."}         // 局面废弃
```

因此 `pending.ts` / `label.ts` / 枚举器都能直接看到工作台写的结果。

## 语义（与设计文档 §6 一致）

- 一个局面一条请求；请求以 **node** 为键。
- 标注后立即离开待标注池，**不可修改**（服务端拒绝第二次提交）。
- 「无法评价」写 `unable`：该局面在本轮废弃，不再问、不进工作项。
- 工作台不显示打分，避免锚定偏差。
- 「上一个 / 下一个」在本次加载的列表内导航；已标注的可回看，按钮禁用。
- 页面每 **3 秒**轮询一次，枚举器新产出的请求会自动出现（不打断当前选中的节点）。

## 界面

- 六边形棋盘：实心 = 连兵，虚线 = 断兵，金边 = 据点，数字 = 兵力。
- 顶部用与棋盘同色的色块标出「刚走完这一回合的一方」——取 `perspectiveOf(state)`，不是 `state.currentSeat`；不显示 seat 编号。
- 侧栏：双方总兵力、可支配点数、刚行动 / 待行动。
- 左上进度：`待标注 · 共 N · 已加载 M`（一页 500 条，超出时只标注当前页，轮询会补位）。
- 键盘：`1` 优 · `2` 劣 · `3` 无法评价 · `←` `→` 切换。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/meta` | run、地图尺寸、计数、错误（**不构建棋盘**） |
| GET | `/api/items` | `?status=all&limit=200&offset=0`；默认只回 pending，limit ≤ 1000 |
| POST | `/api/label` | `{node, verdict}`；要求 `content-type: application/json`，同源 Origin 才放行 |

## 工程约束

1. **单实例锁**：启动时写 `<runDir>/.annotate.lock`，检测到同目录已有存活实例会拒绝启动。异常退出后锁文件可能残留，确认无进程后手动删除即可。
2. **双写**：枚举器与工作台都 append `events.jsonl`。设计上是**交替工作流**（跑完 → 标注 → 再跑）；不要同时跑两个写者。
3. **坏行容错**：`RunStore.open` 会跳过 `events.jsonl` 里的坏行/半行（首次警告），工作台提交前还会补一个换行，避免新事件与坏行黏连。
4. **地图校验**：若 `meta.map.sha256` 存在则启动时比对文件字节；缺失时打印当前哈希并继续（建议 `run.ts` 落盘该字段）。
5. **规模**：
   - 事件状态走增量 tail，标注不影响重放开销；
   - 但 `nodes.bin` 增长（出现新节点）仍会整体重开一次 —— `RunStore` 没有增量图接口，这是当前上限；
   - `/api/meta` 只算计数；`/api/items` 分页，每页构建棋盘。
6. `label.ts` 是另一条写路径（CLI），它不校验「必须 pending」；工作台走 `view.submit`（有校验）。两条路径的校验不一致是已知项。
