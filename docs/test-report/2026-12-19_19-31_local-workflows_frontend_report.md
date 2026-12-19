# JSON Dialect v1.16.0 浏览器验收

2026-12-19 · [使用指南](../03-研发/v1.16.0-使用指南.md) · [交付说明](../03-研发/v1.16.0-交付说明.md) · [实现与性能](../06-迭代/v1.16.0-迭代验收.md)

**结论**　解压交付 ZIP 后，Chromium 本地页面回归 29 组、462 项通过。160 个页面状态的自动辅助功能扫描未发现可自动检出的问题。当前环境限制实际加载未打包的浏览器扩展，MV3 宿主与系统交互仍待复核。

## 验证环境和范围

| 项目 | 记录 |
|---|---|
| 构建 | `0008d47` 的 `dist/`，版本 1.16.0。从 `b4fb33c` 快照独立重建，此后新增的练习和验证脚本不参与扩展构建 |
| 工具 | Linux x86_64，Node.js 24.22.3，npm 11.19.1，Python 3.12.14，Vite 6.4.3，Vitest 2.1.9 |
| 页面 | Chromium 156.0.8078.79 无头模式，Puppeteer Core 22.15.0，axe-core 4.10.3。页面为解压后的 `panel.html`、`app.html` |
| 真实执行 | CodeMirror、键盘与焦点、DOM 选区、渲染和样式、工作线程、实际文件读取与下载、刷新和页面存储。输入文件与示例均为合成数据 |
| 模拟部分 | [浏览器测试入口](../../tools/ui-harness.mjs) 提供 `chrome.runtime`、`chrome.windows`、`chrome.sidePanel` 和 `chrome.storage` 替身。合成拖放与粘贴，剪贴板在页面内存中。输入法组合使用协议模拟 |
| 网络与权限 | Vite 仅在 `127.0.0.1` 的临时端口提供构建文件，使用扩展清单中的页面策略。阻止并记录不同来源的请求，所有受检场景无意外外部请求 |
| 证据 | [35 张截图](assets/v1.16.0/)和[原始性能数据](assets/v1.16.0/bench.json)。截图来自本轮示例演练与页面回归。界面无浏览器外框，含深浅两种主题与模拟强制颜色 |

### 可复验命令

先安装[开发与浏览器测试依赖](../../README.md#作为开发者)。默认入口读取当前目录下的 `dist/`。完整回归请使用默认本地服务，保持内存剪贴板。

```bash
npm run verify:all
npm run package
npm run verify:ui -- --list
npm run verify:ui
npm run verify:orders
npm run verify:layout
npm run verify:a11y
```

单独复验可运行 `npm run verify:ui -- --only verifyFilteredRedaction verifyBatchReview verifyEscapeFlow`。截图默认写入 `.tmp/verify-ui/`，逐状态的可访问性检查记录写入 `.tmp/verify-a11y.json`。两者不随扩展分发。

**安装包复核步骤**　在空目录展开本次源码快照，将跟踪的 `dist/` 移到独立对照目录，执行 `npm ci --offline --no-audit --no-fund`、`npm run verify:all` 与 `npm run package`。离线安装使用已填充的 npm 缓存，空缓存首次安装请用 `npm ci`。npm 对 esbuild 安装脚本给出提示，构建与测试正常。对照目录与新构建无文件差异，重新生成的 ZIP 与交付 ZIP 逐字节相同。移开新构建，将交付包解压为 `dist/`，再次比较并运行隐私、归档、页面和辅助功能检查。

## 29 组工作流

| 测试分组 | 重点检查 |
|---|---|
| `verifyPanel`、`verifyDark`、`verifyApp` | 320、360、500 像素侧栏与独立页。路径条、输入空态、焦点、搜索、复制、主题、分隔条和宽度切换 |
| `verifyExamples`、`verifyKeyboard`、`verifyForcedColors`、`verifyShortWorkspace` | 示例直接执行、已有输入保护、命令搜索、列表键盘操作、高对比度和低高度窗口 |
| `verifyClipboard`、`verifyFileDrop`、`verifyTyping` | 拖放只读一次，混合换行与选区保真，25,000 行整段键入、一次撤销、重做、组合编辑与自动补括号 |
| `verifyFindPanel`、`verifyCharacters` | 全文查找、转义与正则、替换、控制符标注、错误选择、合法 JSON 的显式转义副本 |
| `verifyProcessing`、`verifyLimits`、`verifyReview`、`verifyTypeBatch` | 正在处理时禁用旧输出，停止与切页，安全上限、压缩重试、重复键和类型覆盖 |
| `verifyEscapes`、`verifyEscapeFlow` | URL 与表单、编码方向与变体、逐步检查、失败定位、只导出最终结果和送回格式化后撤销 |
| `verifyStringExplorer`、`verifyExtraction`、`verifyTable`、`verifyTableProfile` | 转义外壳和字符串内层、选列、未选列排除、分页外记录、标量分布、精确十进制与行身份 |
| `verifyRedaction`、`verifyFilteredRedaction` | 副本独立、规则失效、列投影、按提取顺序定位、遮盖后下载 NDJSON、预览焦点和关闭后返回 |
| `verifyBatchFiles`、`verifyBatchReview` | 多文件顺序与来源、问题清单、部分成功保护、修订预览与撤销、前缀选择、原文回查及中止 |
| `verifyComparison` | 独立打开两份文件、行内差异、重排配对、数字写法、过滤和定位回源 |
| `verifyPolicy`、`verifyRefresh` | 本地页面策略实际拦截，跨工作区刷新与原文下载、快照失败和存储禁用 |

[运行入口](../../tools/v14-verify.mjs) · [工作流注册](../../tools/ui-workflows.mjs) · [分组脚本](../../tools/browser/)

## 发现与回归

| 原有或迭代中暴露的情况 | 修正及复测结果 |
|---|---|
| 文件拖到编辑器正文时可能由外层和编辑器各读一次 | 只在捕获阶段接管文件。正文和外层路径都验证一次读取、失败不覆盖、一次撤销恢复。普通文本拖放仍沿用原编辑行为 |
| 矮窗口拉到极限比例后输出区高度可降为 0 | 输入、输出和类型区共同保留可操作空间。320×500、640×360、1140×400 验证菜单、列表末行、调整分栏、修正与查找同时出现等 19 项 |
| 提取后的长预览首次聚焦会跳至末行，直接归顶又会妨碍主动定位 | 普通预览初始光标位于开头。定位错误先折叠到目标再扩选。分别验证 320 与 1120 像素的长修订、375 像素的多步转义以及两种宽度的脱敏结果 |
| 递归查询同时提取父项和子项，按共享对象替换会误伤其他位置 | 对本次提取的节点路径分别处理。单元回归覆盖重叠引用。浏览器中从 94 行筛出 47 行，选 3 列，遮盖 47 项令牌与首条编号，逐字核对下载、金额尾零与末尾换行 |
| 重用缓存时条件请求的 304 响应可能没有可读策略头 | [策略测试](../../tools/browser/safety.mjs)关闭缓存，要求两个入口均为 200 且响应头等于清单。尝试读取本机同源清单时，观察到 `connect-src` 拦截事件，未发出该请求 |
| 后台启动可能遇到接口未提供、同步异常或 Promise 拒绝 | [后台脚本测试](../../tests/tools/background.test.mjs)直接加载构建后的 `background.js`，模拟安装、更新、启动及失败后的再次初始化。没有实际唤醒 Chrome 服务工作线程 |

## 窗口布局和文件练习

[布局检查](../../tools/verify-layout.mjs)与辅助功能检查共用[40 个交互状态](../../tools/browser/states.mjs)。从 320×360 到 1440×900 选取 23 种尺寸，包含 500 / 501、660 / 661 和 899 / 900 像素。前 9 种为侧栏，其余为独立页。每种尺寸测试一种主题，按顺序交替深浅色。

- [几何判定](../../tools/browser/geometry.mjs)检查页面溢出、受检控件越界、非滚动容器裁切和原生控件被压扁。横向和纵向分别追溯可滚动祖先，排除隐藏区、编辑器内部滚动内容和测量节点。14 像素是发现异常压缩的警戒线，无法用它判断点击区域是否满足 WCAG。
- 先用故意撑宽页面、裁切控件、移出视口的样例核对报错，再用可滚动容器核对通过。840×460 等矮窗口的底部操作栏可能覆盖尚未滚到的内容。按 Tab 切到批次第 2 行，检查焦点和中心点击位置后再展开修订。
- 920 个组合均通过。结果只适用于上述检查范围，无法发现所有文本遮挡或视觉问题。[各尺寸和检查数量](assets/v1.16.0/layout.json)的 `controls` 数组与 `states` 一一对应，含重复出现的控件和受检区域。运行时详情写到 `.tmp/verify-layout/results.json`，发现几何异常时另存截图。
- [两份订单练习](../../samples/orders/README.md)另外在 320 像素侧栏和 1120 像素独立页[运行](../../tools/verify-orders.mjs)。通过浏览器接口选择两份本地文件，复核第 2 份第 1 行，补齐金额后筛选、选列和脱敏。按 UTF-8 读取六次实际下载，逐字对照三份预期结果，输入文件未改动。布局组合和练习结果均未计入 462 项功能检查。

## 可访问性

[自动检查](../../tools/verify-accessibility.mjs)覆盖 320×780、1140×820 浅色与 360×820、1140×800 深色，每组 40 个状态。使用 WCAG 2.0/2.1 的 A 和 AA、WCAG 2.2 AA 及 best-practice 标签。检查等待字体和有限时长动画结束后再运行。

- 160 个状态均未报告 `violations`，未发现缺失或重复的受检 ARIA 引用。除 axe 外，逐一核对 `aria-controls`、`aria-labelledby`、`aria-activedescendant`、`aria-describedby`。核对 1,400 处有明确控制目标的弹出控件角色及实际展开状态。
- axe 有两类未能判定的结果。32 个状态的 `aria-valid-attr-value` 涉及 220 个节点，107 个状态的 `color-contrast` 涉及 661 个节点。这些状态可重叠。隐藏菜单仍需结合真实操作核对。
- [颜色复核脚本](../../tools/browser/contrast.mjs)按计算样式合成纯色背景，估算值均不低于 4.5。661 处中 139 处单独标记原生控件，81 处单独标记中心不可见，另 2 处兼有二者。估算不能涵盖图片、遮挡、原生绘制、抗锯齿和全部交互状态。
- 键盘、组合编辑、系统强制颜色和焦点返回另有工作流测试。自动化结果不能证明读屏、认知负荷或真实系统主题达到无障碍规范。

[完整的 462 条断言名称和 160 个状态的待核查数量](assets/v1.16.0/checks.json) · [各组性能测量方法](../06-迭代/v1.16.0-迭代验收.md#性能对照)

## 样张索引

![筛选后按提取序号遮盖编号和令牌，预览保留金额精度](assets/v1.16.0/masked-rows-1100.png)

| 场景 | 截图 |
|---|---|
| 从示例到记录 | [JSON 转为 Python](assets/v1.16.0/workspace.png) · [示例库](assets/v1.16.0/library.png) · [按路径找订单](assets/v1.16.0/orders.png) · [特殊键的指针](assets/v1.16.0/pointer.png) · [字符串内层](assets/v1.16.0/payload.png) · [重复键与两处原文](assets/v1.16.0/duplicates.png) |
| 表格与分享 | [筛选已付订单](assets/v1.16.0/table.png) · [窄栏表格](assets/v1.16.0/table-320.png) · [精确数值分布](assets/v1.16.0/profile-numeric-1120.png) · [从取值反查](assets/v1.16.0/profile-owner-1120.png) · [只导出所选列](assets/v1.16.0/projected.png) · [仅遮盖订单编号](assets/v1.16.0/table-masked.png) · [三处字段遮盖](assets/v1.16.0/redact.png) · [窄栏跨页预览](assets/v1.16.0/masked-rows-320.png) · [独立页跨页预览](assets/v1.16.0/masked-rows-1100.png) |
| 日志与文件 | [逐行 JSON](assets/v1.16.0/ndjson.png) · [展开错误](assets/v1.16.0/ndjson-issue.png) · [复核记录](assets/v1.16.0/ndjson-review.png) · [修订后复核](assets/v1.16.0/repaired.png) · [日志前缀确认](assets/v1.16.0/logs-review.png) · [文件顺序与模式](assets/v1.16.0/batch-files-1120.png) · [按文件查看](assets/v1.16.0/batch-multi-320.png) · [从批次查字段](assets/v1.16.0/batch-query-320.png) · [成功记录表格](assets/v1.16.0/batch-table-1120.png) |
| 转换与检查 | [Map 编号改类型](assets/v1.16.0/map.png) · [窄栏类型面板](assets/v1.16.0/type-panel-320.png) · [连续编解码](assets/v1.16.0/steps.png) · [订单重排对比](assets/v1.16.0/compare.png) · [窄栏字符检查](assets/v1.16.0/characters-320.png) · [特殊字符定位](assets/v1.16.0/characters-1080.png) · [窄栏查找](assets/v1.16.0/find-320.png) · [正则与替换](assets/v1.16.0/find-1100.png) |
| 键盘和布局 | [按关键词查命令](assets/v1.16.0/commands.png) · [系统强制颜色](assets/v1.16.0/contrast-examples-320.png) · [低高度分栏](assets/v1.16.0/short-workspace-320.png) |

## 尚需在真实浏览器核对

| 环境或操作 | 建议复核方法与预期 |
|---|---|
| MV3 安装及更新 | 在允许加载扩展的 Chrome 安装解压目录，点击工具栏图标，切换活动网页，确认侧栏仍可操作。重启、更新和后台休眠恢复后复测。使用独立的测试配置与虚构数据 |
| 实际交接 | 打开三个工作区，输入不同文本，锁定来源，应用类型覆盖。从侧栏打开标签页，核对接收确认后才关闭侧栏。交接中修改侧栏内容，确认新输入保留 |
| 页面刷新 | 独立页分别测试普通和大文档、浏览器禁用存储或配额不足。风险提示可见，刷新期间用户键入优先。不要依赖刷新恢复批次修订、片段、类型覆盖与撤销历史 |
| 真实系统输入 | 用 macOS、Windows、Linux 的中文输入法和系统剪贴板，核对组合文字、换行与系统保留快捷键。一次插入多行后可撤销。先备份剪贴板内容 |
| 最低版本与辅助技术 | 在监测到相应能力存在时核对 Chrome 114 侧栏、关闭行为与下载。用 NVDA 或 VoiceOver 核对按钮名称、错误播报、组合框、焦点顺序和多层弹窗退出。系统高对比度下复核选中与禁用状态 |

本报告不沿用 [v1.15.0 的 macOS 实装结论](2026-12-14_15-33_iteration-workspace_frontend_report.md)。本轮浏览器测试和安装包也未向外部服务发布。
