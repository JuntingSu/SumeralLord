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
  newmapeditor.css         从旧 style.css 作用域化生成（.new-map-editor）
  store/editorStore.ts     可变地图文档 + 版本号 + 画笔/视图/作品同步
  core/                    地图操作、画笔、校验、生成器、IO、hash、PVE 交接
  trigger/                 新 React 触发器编辑器（见下）
  legacy/                  触发器纯逻辑：catalog/params/model/build/folders/value-model/statepaths
  canvas/                  六边形几何、命令式渲染
  components/              顶栏、左右栏、画布、信息/势力、移动端 UI
```

关键设计：

- `battlefield` 不进入 React 逐格 state；用可变对象 + `mapVersion`，画布命令式重绘，面板订阅粗粒度版本。
- 触发器编辑器已改为 React 新 UI：`trigger/components/TriggerWorkspace` 管理草稿、文件夹、吸附、对话框；允许视觉重做。
- 触发器判定与构建不重写：新 UI 调用 `legacy/catalog.js`、`trigger-params.js`、`trigger-model.js`、`trigger-build.js`、`trigger-folders.js`、`trigger-value-model.js`。
- 吸附区域由 `trigger/pick-rules.ts` 统一决定：tile/terrain/strength → 棋盘，force → 势力列表，trigger/text/var → 触发器列表；UI 不再散落 if/else。
- 拖拽嵌套规则由 `trigger/dnd.ts` 统一决定，条件区/效果区/游离区/条件组的合法性不变。
- 旧 `legacy/scripteditor.js` DOM 控制器已不再挂载；旧 `/mapeditor` 仍使用自己的 `mapeditor/js/scripteditor.js`，未改动。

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
  - `frontend/tests/e2e/run.mjs`：真实浏览器创建/编辑/提交、吸附、文件夹拖拽、全 op 渲染。

## 已实现的其他功能

- 新建、本地 JSON 导入/拖放、地图码导入、服务器搜索/导入、导出 JSON。
- 画笔/拖动/脚本/随机工具；地形/归属/兵力、三种画笔模式；撤销/重做；四边扩缩。
- 地图信息、标签推荐、势力增删/座次拖动/旗帜选择、AI/队伍。
- 保存为我的作品、60 秒自动同步、dirty 状态、未同步离开保护（含浏览器后退 popstate 拦截）。
- 合法性以 `@dl/shared` 的 `validateMapData` 为准：保存作品和 PVE 前的 `blockingIssues` 先跑 shared；本地 `collectMapIssues` 只补充旧版中文诊断。
- PVE 游玩/测试交接；新页测试往返回到新页。
- 桌面与窄屏布局、悬浮工具、底栏画笔预览、设置/更多/服务器导入/上传菜单/移动端 toast。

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

已用 Edge/Playwright 验证：启动、绘制/撤销、tooltip、触发器新建/编辑/提交、触发器右键菜单、文件夹新建、文本编辑器弹窗、行动顺序弹窗、值组件配置浮层、保存作品、导出、PVE 测试往返、移动端布局。

## 生产注意

`/newmapeditor` 与 `/modes` 一样需要 SPA history fallback（仓库内无部署配置）。开发环境 Vite 默认已支持；生产若由外部反向代理托管 `frontend/dist`，需确认 `try_files` 等回退规则。
