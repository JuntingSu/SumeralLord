# /newmapeditor 重构说明

## 入口与约束

- 新页面：`/newmapeditor`（`RequireAuth`），代码位于 `frontend/src/editor/`。
- 旧编辑器 `mapeditor/**` 完全未改动，`/mapeditor/` 仍由后端静态托管；`/modes`、`ModeSelect`、`Lobby` 未改动。
- 个人作品「编辑」与 PVE 测试返回已指向新页；旧编辑器发起的 PVE 测试仍返回旧页（`dl_pve_test_route` 标记区分）。
- 顶栏服务器地址输入框隐藏，API 走同源相对路径，等同旧编辑器 `embed=1` 行为。

## 架构

```
frontend/src/editor/
  NewMapEditorPage.tsx     页面装配、启动/自动同步/离开保护/PVE 交接
  studio/                  地图工作室 UI（2026-11 重做）
    TopBar / BrushPanel / CanvasStage / Inspector / TriggerListPanel / ScriptEditorPanel
    MobileBrushBar / NewMapDialog / OpenDialog / TerrainLibraryDialog / ui.tsx
    map-studio.css         工作室样式，复用 macro-editor.css 的 .mxe-app token
  store/editorStore.ts     可变地图文档 + 版本号 + 画笔/视图/作品同步
  core/                    地图操作、画笔、校验、生成器、IO、hash、PVE 交接
  trigger/                 触发器编辑器（五区 UI + 地图会话）
  canvas/                  六边形几何、命令式渲染
  components/EditorCanvas.tsx 画布交互与 tooltip（其余旧栏已移除）
```

关键设计：

- 页面根为 `mxe-app nle-app`，直接继承地形/宏编辑器的深色 token、按钮、面板与表单；顶栏 56px，三栏轨道固定，窄屏收敛侧栏宽度，移动端单栏。
- 常态布局：左「画笔」、中「画布 + 工具栏 + 状态条」、右「检查器（地图 / 势力 / 地形 / 检查）」。
- 剧本模式：左栏换成触发器文件夹树，右栏换成五区触发器编辑器；画布留在中间用于拾取地块。进入剧本时把 `tool` 切到 `script`，让画布点击交给触发器会话。
- `battlefield` 不进入 React 逐格 state；用可变对象 + `mapVersion`，画布命令式重绘，面板订阅粗粒度版本。画布背景改为透明，底色与点阵由 `.nle-stage` CSS 提供。
- 生成器从常驻左栏移到「文件 → 新建地图」的空白 / 随机 / 对称三个页签；打开地图统一到「打开」弹窗的四个来源。
- 四边扩缩收进工具栏「尺寸」弹窗（步长 1/2/5/10），结构变更统一走确认弹窗。
- 触发器判定与构建不重写：仍是 `trigger/editor` 的五区文档模型与 `@dl/shared` 的 v4 构建/校验；本页只负责宿主与拾取。
- 旧 `components/LeftPanel.tsx`、`RightPanel.tsx`、`Topbar.tsx`、`TerrainImportDialog.tsx`、`trigger/components/TriggerManagerPanel.tsx` 与 `newmapeditor.css`、`trigger/trigger.css` 已删除。

## 触发器编辑器

- 全部 op、参数结构、默认值、哨兵/值域、patch 归属保持旧版。
- `buildLeaf/buildCondition/buildTrigger`、文本 id 改名、文件夹 sanitize/排序继续使用已对拍的纯模块。
- 新 UI 支持 E 型“当/则”、and/or/not、条件/效果卡片、参数控件、值组件弹窗、文本编辑器、行动顺序、文本/变量选择、文件夹树与拖拽。
- 顶部“当/则”类别包含「值」；新建后进入游离值区，可配置并拖入兼容参数槽。
- 值组件放入参数槽后替换字面量输入框，显示为 `当前值·地块`、`当前值·整数` 等“模式·参数种类”标签；旧版 `ƒ` 控件已全部移除。
- 文本编辑器插入 gamestate 变量时，模板参数（如 tile）可输入或从棋盘/势力/触发器列表吸取。
- 断言预期值不再提供来源下拉；预期值可输入字面量，或使用当前值/前态值/变量值组件，值组件可点击配置或从游离值区拖入；地形/归属/阶段等值显示为名称（如 0 → 平原）。
- 条件列表值在编辑时显示完整断言语句（如“断言：地块地形：任意=平原”），可填写路径参数、比较和预期值。
- 断言路径参数允许从对应区域吸取；and/or/not 子组件缩进为 18px。
- 选项文本的选项列表只在文本编辑器内纵向编辑，触发器卡片不显示选项。
- 显示文本/选项文本引用已有 `text_id` 时只保留 id，隐藏内容与位置参数。
- 所有参数输入框与下拉栏按当前内容取宽（2–6 字符）；顶部类别/op 选择保持原宽，“则”行的行为/延时控件放宽到 12 字符。
- 画布地块信息跟随光标，离开地块或画布时立即隐藏。
- “位置”选择绑定地块后，吸取地块写回 `tile:<index>`，不会退回屏幕方位。
- 新增契约测试：
  - `frontend/tests/contracts/trigger-catalog.contract.test.ts`：op/参数结构；
  - `trigger-build.contract.test.ts`：全部 op 构建冒烟；
  - `trigger-pick.contract.test.ts`：吸附类型 → 区域；
  - `trigger-dnd.contract.test.ts`：拖拽/嵌套规则；
  - `trigger-folders.contract.test.ts`：文件夹结构 round-trip；
  - ~~`frontend/tests/e2e/run.mjs`~~：已删除（选择器停留在旧版 mapeditor DOM，随重构失效）。

## 已实现的其他功能

- 新建（空白 / 随机 / 对称 1v1）、本地 JSON 导入/拖放、地图码导入、服务器搜索/导入、我的作品打开、导出 JSON。
- 点击（默认，单击落笔、拖动平移）/ 画笔（连续涂刷）；地形（可选「不选择」，只写归属与兵力）/ 带旗帜预览的归属下拉 / 兵力；撤销/重做；四边扩缩（步长 1/2/5/10）。
- 地图信息、标签推荐、势力增删/座次拖动/旗帜选择、AI/队伍；自定义地形引用与地形库。
- 检查器常驻校验：绘制结束、结构变更与触发器提交后防抖计算错误/警告，保存与 PVE 前仍是硬门槛。
- 保存为我的作品、60 秒自动同步、dirty 状态、未同步离开保护（含浏览器后退 popstate 拦截、保存并退出）。
- PVE 测试交接（顶栏只保留「测试」）；测试往返回到新页并带回地图。
- 移动端：细顶栏 + 底部四格画笔栏（合成预览）、更多菜单、地图设置 bottom sheet；窄桌面自动收敛侧栏宽度。

## 验证

```bash
npm run typecheck:frontend
npm run build:frontend
npm run test -w frontend
npm run test:editor-contracts -w frontend
NL_E2E_BASE=http://127.0.0.1:4098 npm run test:editor-e2e -w frontend
npm run test:shared
npm run typecheck:backend
npm run lint
git diff --check
```

已用 Edge/Playwright 验证：启动、绘制/撤销、尺寸调整、触发器新建/编辑/提交、地块拾取、文件夹树、保存作品、保存并退出、打开我的作品、地形库、新建随机地图、1440/1024/390 三档布局与移动端设置 sheet。

## 生产注意

`/newmapeditor` 与 `/modes` 一样需要 SPA history fallback（仓库内无部署配置）。开发环境 Vite 默认已支持；生产若由外部反向代理托管 `frontend/dist`，需确认 `try_files` 等回退规则。
