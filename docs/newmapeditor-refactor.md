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
  legacy/                  旧版触发器编辑器原样移植（见下）
  canvas/                  六边形几何、命令式渲染
  components/              顶栏、左右栏、画布、信息/势力、触发器宿主、移动端 UI
```

关键设计：

- `battlefield` 不进入 React 逐格 state；用可变对象 + `mapVersion`，画布命令式重绘，面板订阅粗粒度版本。
- 触发器编辑器不再重写：`legacy/scripteditor.js`、`legacy/valueeditor.js`、`legacy/statepaths.js` 由 `mapeditor/js/` 对应文件原样转换而来，DOM 结构、CSS 类名、交互逻辑、校验与提交逻辑均保持旧版。
- `LegacyScriptPanel` 只负责渲染旧版 `#script-panel` DOM 骨架，并在 `map` 就绪后实例化旧控制器；`EditorCanvas` 在脚本模式下把棋盘点击转给旧 `handleBoardClick`。
- 旧控制器通过一个极小的 `Editor` 适配器读写 Zustand store（`getState/commit/setTool/onUI`），其余仍是旧代码。
- `valueeditor.js` 的值配置浮层挂载到 `.new-map-editor` 根节点，以复用作用域 CSS。
- 旧控制器注册的事件监听、MutationObserver 在 React 卸载时统一清理，兼容 StrictMode。

## 触发器编辑器

- 完整复制旧版：E 型“当/则”、and/or/not、全部条件/效果、参数槽、值组件、拖拽吸附、右键菜单、游离组件/游离值、文本编辑器、行动顺序编辑器、选择文本/变量、触发器文件夹树。
- 触发器目录与校验逻辑以旧 `scripteditor.js` 为准；新编辑器不再维护第二份触发器目录。
- 如需新增触发器 op，需同步修改 `legacy/scripteditor.js` 的 CATALOG（与旧编辑器一致），否则旧/新编辑器都不会识别。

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
npm run test:shared
npm run typecheck:backend
npm run lint
git diff --check
```

已用 Edge/Playwright 验证：启动、绘制/撤销、tooltip、触发器新建/编辑/提交、触发器右键菜单、文件夹新建、文本编辑器弹窗、行动顺序弹窗、值组件配置浮层、保存作品、导出、PVE 测试往返、移动端布局。

## 生产注意

`/newmapeditor` 与 `/modes` 一样需要 SPA history fallback（仓库内无部署配置）。开发环境 Vite 默认已支持；生产若由外部反向代理托管 `frontend/dist`，需确认 `try_files` 等回退规则。
