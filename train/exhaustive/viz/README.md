# 枚举观测台

只读的 `train/exhaustive` 运行观测台。目标不是"看懂每一步棋"，而是回答三个问题：

1. 枚举还在产出结论吗（局面/线/标签的增速）？
2. 结论是在哪一层收口的（turn 阶梯、上限/终局/代判/未定义）？
3. 现在健康吗（停滞、预算、队列、内存、根节点）？

## 启动

```bash
npx tsx train/exhaustive/scripts/viz.ts train/exhaustive/runs/gl2oah0g-n12 --port=5174
# 或：npm run viz:exhaustive -- train/exhaustive/runs/gl2oah0g-n12
```

打开 <http://127.0.0.1:5174/>。同目录下的其它 run 会出现在左上角下拉里，切换时按需索引。

只读：不写运行目录。索引缓存写在 `temp/exhaustive-viz/<run>.index.json`。

## 页面

- **KPI**：唯一局面、边、greedy 线（含预算）、标签（confirmed/假设）、未定义收口、根节点结论。
- **吞吐**：局面/线/标签/未定义 的每分钟增量（60 秒平滑），可切换 5 分钟/30 分钟/2 小时/全部；图例可开关曲线；悬停看具体值。
- **深度阶梯**：每个 turn 的局面数 + 标签构成（confirmed 优/劣、假设、未定义、未判定）。`N` 标出上限，`边` 标出 `N+1` 边界，`≤4` 是假设豁免回合。
- **收口构成**：线结局（撞上限 / 自然终局胜/负 / 打分代判）与标签来源（终局/打分/递推）。
- **健康检查**（7 条）：
  - 运行：进程存活 + events 新鲜度 + 队列/坏行/双写 + RSS；停滞 5 分钟以上告警。
  - 线预算：maxLines 使用率 + 按当前速率估算的触顶时间。
  - 工作队列：open/done/dropped 与 5 分钟增量。
  - 局面多样性：线仍在抽但不再产生新局面/新标签时告警（锚点空转或图饱和的典型症状）。
  - 提前判定：turn<N 的 confirmed 数量与优/劣。
  - 未定义收口：unable / 线，≥95% 告警。
  - 根节点：优/劣/未判定与来源。
- **最近产出**：最近的自然终局/代判线、最近的 turn<N confirmed。事件本身没有时间戳，所以只给尾部记录，不给时间。

## 数据与性能

- `events.jsonl` 只做增量 tail；`nodes.bin` 只读每条记录的 turn；`edges.bin`/`actions.bin` 只看文件长度。
- 缓存保存 events 偏移与累计直方图；重启只读新增事件。`events.jsonl` 头部哈希变化（截断/替换）时自动全量重建。
- 参考：62 MB events 首次索引约 4 秒；97 MB 约 25 秒（首次全量）；缓存命中约 2 秒。
- 10⁷ 级运行目录仍然只占：每个节点 2 B 的 turn 表 + 每个节点 1 B 的 work 状态；events 不保留原文。
- 不做：节点图布局、局面重放、单节点棋盘。需要看具体局面时用 `pending.ts` / 工作台或另外的查看器。

## 离线快照

`原型/昏晓枚举观测台.html` 内嵌了一份真实快照，可直接双击（`file://`）或用 `?demo=1` 打开，不连接服务。

重新生成快照（在仓库根目录）：

```bash
curl -s http://127.0.0.1:5174/api/summary -o /tmp/summary.json
# 然后把 summary.json 的内容替换进 原型/昏晓枚举观测台.html 里的
# <script id="demo-data" type="application/json">…</script>
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 观测台页面 |
| GET | `/api/runs` | 同级运行目录列表（名称、N、大小、是否在跑） |
| GET | `/api/summary?run=<name>` | 聚合摘要（缺省 run 用启动参数） |

## 单局面回溯（trace.ts）

看到某个 turn 的优/劣局面后，想知道它是从根怎么走出来的：

```bash
# 已知 node
npx tsx train/exhaustive/scripts/trace.ts train/exhaustive/runs/gl2oah0g-n12 5592918   --html=temp/exhaustive-report/trace-5592918.html

# 按 turn + 结论自动找（会扫描 events 直到找到）
npx tsx train/exhaustive/scripts/trace.ts train/exhaustive/runs/gl2oah0g-n12 --turn=3 --verdict=good   --html=temp/exhaustive-report/trace-t3-good.html
```

输出：

- 目标节点的标签与因果：terminal/score 来自哪条 line；prop 标签来自哪个子局面、套用了哪条规则。
- 产生它的 line：from / end / outcome / turn / draws / seed / path。
- 根 → 目标的完整节点链；每一步的意图（MOVE/ATTACK/ADD_POINT/SWITCH_PHASE）和 ASCII 棋盘。
- `--html` 生成自包含的棋盘回放：MOVE/ATTACK 箭头、ADD_POINT 绿圈、连/断兵、终局标记。

只读实现：nodes.bin 取 turn/hash，edges.bin 建 parent/action 索引，actions.bin 解意图；不打开 RunStore，7M+ 节点时内存更省。回放会校验每个节点的内容哈希，不一致会在输出里标出。
