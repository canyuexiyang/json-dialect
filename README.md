# JSON Dialect

一个**纯本地**的 Chrome 扩展（MV3），读取 Python 字面量、标准 JSON、Java 转义字符串和 `Map.toString()`，并输出 Python 字面量、标准 JSON 或 Java 转义字符串。

**v1.15.0** 新增结构树和 JSONPath 查询、日志批处理、双文本与 JSON 结构对比。五个里程碑合并交付，变更与兼容性见 [交付说明](docs/03-研发/v1.15.0-交付说明.md)。

[安装与校验](docs/03-研发/v1.15.0-交付说明.md#安装升级与回退) · [使用示例](#从示例开始) · [迭代与验收](docs/06-迭代/v1.11.1-v1.15.0-迭代验收.md) · [文档索引](docs/README.md)

> 全部处理在本地完成。仅申请 `storage` 和 `sidePanel`，无主机权限。独立页在页面会话中保存刷新快照，详见[隐私与安全](#隐私与安全)。清单声明最低 Chrome 114，自动关闭侧栏会先检测浏览器能力。

## 快速开始

### 作为用户（加载已构建产物）

1. 从 [GitHub Releases](https://github.com/canyuexiyang/json-dialect/releases) 选择对应版本的 `json-dialect-dist-v1.15.0.zip` 并解压。使用源码时，直接选仓库内的 `dist/`。
2. Chrome 打开 `chrome://extensions/`，开启右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择**能直接看到 `manifest.json` 的那一层目录**
4. **点击扩展图标，侧边栏会从右侧展开**

> 目录选错一层 Chrome 会拒绝加载，这是最常见的安装失败原因。

**找不到侧边栏入口？** v1.3 删掉了原来的弹窗，图标点击现在是「展开侧边栏」。
若点击无反应，用 Chrome 的侧边栏下拉菜单（工具栏右侧的侧边栏按钮）手动选择
「JSON Dialect」。

### 作为开发者

```bash
npm install

npm run verify:all      # 全量门禁（推荐，见下）
npm run build           # 构建 → dist/
```

**`npm run verify:all`** 串起六项自动检查。界面改动还需运行浏览器回归。

| 检查 | 覆盖范围 |
|---|---|
| `typecheck` | TypeScript 严格检查 |
| `check:notices` | 生产依赖和随包字体许可与生成文件一致 |
| `test` | 转换、编辑器、界面状态、属性测试与性能基准 |
| `verify:python` | 73 个转换样本和 16 条转义链路，覆盖 12 个方向。用独立 Python 实现核对，Java 字符串通过解码校验 |
| `build` | Vite 重建 `dist/`，复制扩展清单、图标和许可，检查入口 |
| `check:privacy` | 扫描源码与产物，缺少扩展清单或页面时失败 |

更新样本报告可执行 `npx vite-node tools/emit_outputs.mjs --report-only`。省略此参数会在转换成功后更新历史预期文件。新增的 `samples/golden/` 预期值单独维护。

单跑某一类：`npm run test:unit` / `test:prop` / `test:ac` / `bench`。

**`npm run verify:ui`（改 UI 必跑）** 使用 Puppeteer 驱动 Chrome，覆盖 CM6 样式、三档宽度和浮层、编辑器查找、深色主题、空态、过期输出统计、`Tab` 焦点链、macOS Option 键位和 `Esc` 二次确认。

先运行 `npm run build`，再运行 `npm run verify:ui`。脚本通过 Vite 在本机临时端口提供 `dist/`，测试结束后自动关闭。截图保存在 `.tmp/verify-ui/`。

脚本需要 `puppeteer-core` 22.x 和 Chrome 或 Chromium。可用 `npm install --no-save --package-lock=false puppeteer-core@22` 安装，也可设置 `JSON_DIALECT_PUPPETEER_MODULE` 指向已有模块入口。脚本会查找常用安装路径，找不到时请设置 `JSON_DIALECT_CHROME`。已有本地服务器和截图目录可通过 `JSON_DIALECT_UI_URL`、`JSON_DIALECT_UI_SHOTS` 指定。浏览器页面测试模拟扩展 API，默认使用内存剪贴板。设置 `JSON_DIALECT_TEST_CLIPBOARD=system` 会覆盖测试浏览器剪贴板内容。真实扩展权限与侧栏交接另行验证。

**`npm run verify:a11y`** 使用同一个本地 Chromium 测试环境，覆盖浅色和深色、侧栏和独立页。可在仓库外安装测试依赖，或在仓库中使用 `npm install --no-save --package-lock=false puppeteer-core@22 axe-core@4.10.3`。外部安装时将 `JSON_DIALECT_AXE_SCRIPT` 指向 `axe-core/axe.min.js`。自动检查失败时命令返回非零状态。需要人工核查的项目保留在 `.tmp/verify-a11y.json`，仍需在真实扩展中使用读屏软件检查操作体验。

> `build` 于 v1.3 纳入 `verify:all`。此前产物审查可以被绕过 ——
> `check:privacy` 检查的是**上一次构建留下的陈旧 `dist/`**。

---

## 它能做什么

### 三个工作区

| 工作区 | 适合的操作 | 关键行为 |
|---|---|---|
| 格式化 | 检查语法、整理缩进 | 默认严格，按识别或手动锁定的来源校验。Map 没有无损输出格式，明确提示回退到 Python |
| 转义 | JSON / Java 字符串、URL、Base64 | 可切换方向。JSON 解码提供外层引号和严格转义选项，空白也作为输入 |
| 转换 | 四种来源到三种目标 | 自动或指定输出，支持逐项调整类型。超过 50 个值时可分页筛选 |

三个工作区各自保留输入、选区与撤销历史。用「结果转输入」替换当前内容，或按 `Alt+K` 搜索「将结果送到」传给另一工作区。两种操作都可在接收处撤销。

### 从示例开始

**查询接口数据**　选择「示例库」里的分页订单，载入后按 `Alt+J`。查询 `$.orders[*].id` 应命中 `101` 和 `102`。点「定位原文」返回编辑器。可用 `$..id` 找同名键，`$['a.b']` 查带点号的键。

**处理多条日志**　把多行文本放在输入区，打开「批量处理」。NDJSON 按行严格解析。日志模式可识别跨行容器，先选中候选并确认剥离前缀。展开任一记录可检查原文，从工作区发起时还能跳回输入区。

**导出成功行**　含失败行或待确认项时先检查记录，勾选「仅导出成功行」才可复制 JSON 数组或下载 NDJSON。单批最多 100,000 个物理行，超出时需拆分，空行计入上限。

**对比配置**　「对比」直接查看当前输入与有效输出。通过「更多 → 双文本对比」可独立编辑两份文本，选择文本或严格 JSON 结构模式。支持按唯一字段配对数组、忽略字段或精确路径、定位和导出差异。

**管理片段**　「更多 → 存为片段」保留最近 8 条。可筛选、预览、改名（`F2`）、插入和删除。片段只在当前页面内存中保留。

### 路径定位（v1.4 新增；v1.5 起格式化与转换 tab 均可用）

把光标点到任意 key 或 value 上，判定条下方那条就会显示它的 **JSONPath**：

```
路径  $.data.list[3].userName                    [数字]  [复制]
```

- 点 key 与点 value 得到**同一条路径**，右侧徽标告诉你点中的是哪个（键 / 字符串 / 数字 / 布尔 / null / 数组 / 对象）
- **三种复制方式**：点「复制」、双击路径文本、在路径条上按回车
- 落在 `,` `:` 或空白上时**保持上一次**，横拖选字不会闪断
- 键名不是合法标识符时退化为方括号写法：`$['a.b']`、`$['中文']`、`$['a\'b']`
- **Java 转义字符串格式不支持**（解码后的偏移与源码对不上；宁可不给，也不给错路径）
- 输入区与输出区都能点，两侧路径口径一致；路径由 IR 计算，**不读编辑器文本**
- 只在格式化 / 转换 tab 出现（转义是纯文本通道，无结构），不落盘、不随标签页继承

严格档报错时路径条会明说「语法错误，无法定位路径」并禁用复制，
但输出区里上一次的结果仍然可以点 —— 那份结果有自己的坐标。


### 格式互转示例

| 方向 | 输入示例 | 输出示例 |
|---|---|---|
| Python → JSON | `{'name': '张三', 'vip': True}` | `{"name": "张三", "vip": true}` |
| JSON → Python | `{"a": null, "b": false}` | `{'a': None, 'b': False}` |
| Java 转义 → Python | `"{\"k\":\"v\"}"` | `{'k': 'v'}` |
| `Map.toString()` → Python | `{a=1, b=[x, y]}` | `{'a': 1, 'b': ['x', 'y']}` |


### 快捷键

| 键 | 作用 |
|---|---|
| `Alt+1` / `Alt+2` / `Alt+3` | 直达 格式化 / 转义 / 转换 tab |
| `Alt+T` | 在标签页中打开（侧边栏形态） |
| `Alt+C` | 复制输出 |
| `Alt+S` | 下载 |
| `Alt+A` | 全选输出并聚焦（CM6 的 `Ctrl+A` 只作用于当前编辑器） |
| `Alt+K` | 按名称或键位搜索命令，用上下键选择，回车执行 |
| `Ctrl/Cmd+Enter` | 立即处理当前输入 |
| `Alt+I` / `Alt+O` | 聚焦输入区 / 输出区 |
| `Alt+J` | 在格式化或转换工作区打开结构查询 |
| `Alt+P` / `Alt+V` | 复制当前路径 / 节点值 |
| `Alt+E` | 跳至当前解析错误 |
| `Alt+M` | 美化 / 压缩，最小化时恢复美化 |
| `Alt+W` | 独立页宽度达到 900px 时切换上下或左右布局 |
| `Esc` | 先关闭对比浮层或已打开的菜单。焦点在编辑器外时可关闭侧边栏 |
| `Tab` / `Shift+Tab` | 正常切换焦点（v1.5.1 起不再被编辑器缩进拦截；缩进用 `Ctrl/Cmd+[` / `]`） |
| `Ctrl/Cmd+F` | **编辑器内查找**（v1.6 起恢复 CM6 搜索面板；浏览器原生查找对虚拟滚动命中率差）。**macOS 上 `Cmd+F` 被浏览器查找占用，请用 `Ctrl+F`**（编辑器已显式补 `Control-f` 键位） |
| `Ctrl/Cmd+Shift+[` / `]` | **折叠 / 展开光标处节点**（v1.7 起；macOS 上为 `Cmd+Alt+[` / `]`） |
| `Ctrl+Alt+[` / `]` | **折叠全部 / 展开全部**（v1.7 起；仅 json / python 语言档生效，转义 tab 无结构不可折叠） |

在 macOS 上 `Alt` 对应 `Option`，扩展按物理键位识别。浏览器可能占用 `Ctrl/Cmd+Shift+C`、`Ctrl/Cmd+Shift+A` 等组合。打开弹窗时先操作弹窗。焦点位于编辑器外、任一工作区有输入时，侧栏关闭需在 3 秒内再次按 `Esc`。

### 布局与主题

侧边栏宽度由 Chrome 管理。本扩展不设置侧栏宽度，可手动拖动边缘或按 `Alt+T` 打开独立标签页。

宽独立页可拖动分隔条，或聚焦分隔条后用方向键调整。侧栏和不足 900px 的独立页上下排列，次要操作收在「更多」。主题跟随系统，代码字体随扩展本地提供。详见 [UI 规范](docs/03-研发/v1.8-UI设计规范.md)。

![将分页订单从 JSON 转成 Python](docs/test-report/assets/v1.15.0/workspace-convert.png)

[窄屏菜单](docs/test-report/assets/v1.15.0/menu-light.png) · [深色格式化](docs/test-report/assets/v1.15.0/panel-dark.png) · [结构查询](docs/test-report/assets/v1.15.0/structure-query.png) · [批量处理](docs/test-report/assets/v1.15.0/batch-dark.png) · [结构对比](docs/test-report/assets/v1.15.0/structure-compare.png)

### 使用边界

| 操作 | 范围与限制 |
|---|---|
| 文件 | 支持选择或拖入 UTF-8 文本，最多 20 MiB。无效 UTF-8、含 NUL、读取失败或迟到的文件不会替换当前新输入 |
| 实时处理 | 超过 10 万个 Unicode 码点时关闭高亮，超过 100 万时需手动确认。等待、失败和超限时保留的上次结果不允许直接复制或下载 |
| 结构查询 | 只读子集支持根、属性、引号键名、整数下标、通配符和递归键。暂不支持切片、过滤器、联合选择或递归通配符 |
| 转义 | 「切换方向」保留原输入。要把输出再解一层，请用「结果转输入」。按编辑器实际收到的换行转换，系统剪贴板可能已先规范化换行 |
| 对比 | 左右合计最多 200,000 个 UTF-16 码元。文本模式每侧最多取前 2,000 行，结构模式最多保留 2,000 条明细，明细路径与值合计最多 2,000,000 个码元。截断时有提示 |

### 转换前后检查

合法数字保留原始表示，包括大整数、`1.0` 和 `1e5`。Python 同语言输出保留元组和非字符串键。字符串化后的键可能相撞，单条转换会提示，批处理将该记录标为失败。重复字段请先核对原文，其他工具读取时可能只保留最后一个值。

报错时查看行列和错误详情。容错模式会显示修正动作与可用的前后片段。单条日志如 `INFO {"a":1}` 需要手动确认剥离，原文不改。连续多条 JSON 请切换到批量处理。

## 架构

```
输入文本
  └─ lexer(text) ──────────► Token[]   （一次扫描，带 {line, col, raw, marks}）
       ├─ detect(Token[]) ──► 首选来源格式（手动锁定则跳过）
       └─ for fmt of [首选, ...回退顺序]:
              parse(strict=true)  成功 → 状态「已解析」
              parse(strict=false) 成功 → 状态「已修复」（修正记录来自 token.marks）
           全部失败 → 精确行列错误
                        │
                        ▼
                    IR（JVal）
                        │
              ┌─────────┼─────────┐
        toJson(IR)  toPython(IR)  toJavaEsc(IR)
                        │
                        ▼
                    输出文本

转义 tab 走旁路：text ──escapeText()──► text（纯字符串，不进 IR）
```

来源判定与各格式解析尽量复用词法结果。Java 内层字符串、日志候选主体等场景需要再次解析，单次转换共用截止时间。批量任务优先走本地 Worker，不可用时在主线程分段执行。

### 目录结构

```
src/core/                 纯函数内核（禁止 import 任何浏览器 API / chrome.*）
  ├─ lexer.ts             一次扫描 → Token[]
  ├─ detect.ts            来源格式打分器（信号封顶 + 结构前提）
  ├─ ir.ts                JVal 中间表示（判别联合）
  ├─ parse/               json / python / mapText / javaEsc 四个 parser + engine
  ├─ serialize/           toJson / toPython / toJavaEsc
  ├─ escapeText.ts        转义 tab 内核（json/java/url/base64 × 方向）
  ├─ logPrefix.ts         日志前缀识别（复用 lexer Token 流）
  ├─ path.ts / query.ts   路径坐标、节点身份、JSONPath 只读查询
  ├─ batch.ts             NDJSON、日志分段、统计与导出
  ├─ diff.ts / structuralDiff.ts   文本对齐与结构差异
  ├─ fixLog.ts            修正记录（源自 token.marks）
  ├─ errors.ts            带行列的错误类型 + 超时控制
  └─ index.ts             convert() 统一入口
src/ui/                   界面层
  ├─ shell.ts             **单一 DOM 模板**（panel / tab 两形态共用，v1.3）
  ├─ panel.ts             侧边栏入口（v1.3 主入口）
  ├─ app.ts               独立标签页入口（继承 session）
  ├─ background.ts        MV3 service worker（仅注册面板行为）
  ├─ explorer / compare / batch / batch.worker   结构、对比与批处理
  ├─ actions / commandHelp / examples / snippets   命令、示例与片段
  └─ editor / controller / clipboard / download …
tests/                    unit · prop · golden · acceptance · bench + setup
tools/                    copy-manifest.mjs · check-privacy.mjs · emit_outputs.mjs · 样本生成/校验脚本
samples/                  67 组历史转换样本、6 组独立黄金样本（golden/）、16 条转义样本（escape/）
docs/                     全过程文档（见下）
```

### 不可违背的约束

| 约束 | 说明 |
|---|---|
| 纯函数内核 | `src/core/` 不得引用浏览器 API 或 `chrome.*` |
| 输出来源 | 复制 / 下载**必须取程序产物**，不取 DOM 文本 |
| 权限最小化 | 仅 `storage` + `sidePanel`（均非host 权限）；标签页用 `window.open`，**禁用 `chrome.tabs.create`** |
| 承载形态 | 侧边栏（`side_panel.default_path`）为唯一主入口；`default_popup` 必须删除，否则优先级更高会顶掉面板行为 |
| 面板作用域 | 面板以 **window** 为单位（`windowId`），传 `tabId` 会让面板只属于那一个 tab，切 tab 即失效 |
| 存储分工 | 界面偏好 → `storage.local`，一次性交接 → `storage.session`，独立页刷新 → `sessionStorage` |
| 字符计数 | 主编辑器统计按 Unicode 码点流式计数。对比上限按 UTF-16 码元计数 |
| 高亮开关 | 用 CodeMirror 6 `Compartment` 动态卸载，**不重建编辑器**（保光标与 undo 栈） |
| 初始化顺序 | 编辑器创建**必须先于任何 `await`**；所有 `chrome.*` Promise 一律套超时兜底 |
| 偏好优先级 | 先渲染可操作的默认值，异步偏好只能补齐未被本次编辑、显式选择或会话继承覆盖的值 |

「初始化顺序」与「偏好优先级」两条是真机 P0 缺陷换来的：企业托管 Chrome 下 `chrome.storage` 的 Promise 可能既不 resolve 也不 reject，若 `await` 排在 `createEditor()` 前，界面骨架照常渲染但输入区完全点不动。详见 `docs/05-缺陷/`。

---

## 隐私与安全

| 范围 | 保存内容与时机 |
|---|---|
| `chrome.storage.local` | 仅界面偏好，含布局、档位与转换选项 |
| `chrome.storage.session` | 侧栏交接时一次性传入各工作区输入、锁定、已确认前缀和类型覆盖。接收端读取后尝试清理，回执到达且来源未改变才关闭侧栏。超时或失败时保留原输入 |
| 独立页 `sessionStorage` | 离页时保存各工作区输入、锁定、已确认前缀和设置，下次启动时消费。不保存类型覆盖、输出、片段、选区和编辑历史。浏览器禁用存储或超过配额时可能无法恢复 |
| 当前页面内存 | 片段、编辑历史及计算结果。关闭或刷新前请自行导出需要保留的内容 |

`npm run check:privacy` 静态核查源码、构建文件及权限，`npm run verify:ui` 记录页面外部请求。字体、脚本和 Worker 随扩展打包。用户手动复制和下载的内容由系统剪贴板与文件系统管理。

## 文档索引

[文档索引](docs/README.md) 按需求、评审、研发、验收和迭代阶段组织。

| 目录 | 内容 |
|---|---|
| `docs/01-需求/` | [PRD v1.18](docs/01-需求/PRD.md) 是现行需求与验收依据。本轮为 FR-AA～FR-AE、AC-206～228 |
| `docs/02-评审/` | `技术评审报告.md` v1.0（代码怎么写：架构、IR、目录分层、任务拆分） |
| `docs/03-研发/` | [v1.15.0 交付说明](docs/03-研发/v1.15.0-交付说明.md) · [UI 设计规范](docs/03-研发/v1.8-UI设计规范.md)及历史版本 |
| `docs/04-验收/` | 历史验收归档。当前浏览器结果与截图见 [前端验收报告](docs/test-report/2026-12-14_15-33_iteration-workspace_frontend_report.md) |
| `docs/05-缺陷/` | `缺陷7-UI初始化被storage阻塞.md`（真机 P0；v1.5.1 在放大页入口发现同类复发 N11）、`2026-11-30-v1.8.1-输入面板缺陷修复.md`（空态 P0 + 8 项）、`2026-11-30-v1.8.2-下载图标基础样式修复.md`（`.ico` 基类 + 官方图标） |
| `docs/06-迭代/` | [五个开发里程碑的验收与边界](docs/06-迭代/v1.11.1-v1.15.0-迭代验收.md)及历史迭代计划 |

---

## 历史记录 · v1.3.1 审查缺陷修复（2026-10-20）

已修复非法数字输出、Python 字符串转义、严格语法边界、类型覆盖与目标格式、过期结果导出、完整处理预算、会话交接及工作区状态等问题。三个功能 tab 按 FR-L4 分别保留输入、来源锁定和类型覆盖。独立标签页的刷新恢复范围见上文隐私说明。

验证：287 个测试通过；54 个**当前引擎输出**通过目标语言解析及黄金样本语义比对；构建与隐私静态检查通过。类型、顺序和值均参与黄金样本比较，不改写期望文件。

详见 [缺陷修复记录](docs/05-缺陷/2026-10-19-审查缺陷修复记录.md) 与 [前端验证报告](docs/test-report/2026-10-19_12-16_audit-fixes_frontend_report.md)。该版本交付时 `dist/` 与 package/manifest 均为 v1.3.1。安装包与校验文件见 [Release v1.3.1](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.3.1)，发布详情见 [v1.3.1 发布说明](docs/03-研发/v1.3.1-发布说明.md)。

---

## 版本与当前状态

> v1.8.0 至 v1.8.3 的系列台账见 [`v1.8.x 总览`](docs/06-迭代/v1.8.x-视觉与修复系列总览.md)，逐项校验见 [`v1.8.x 验收清单`](docs/04-验收/v1.8.x-验收清单.md)。

| 版本 | 日期 | 要点 | 门禁 |
|---|---|---|---|
| [**v1.15.0**](docs/03-研发/v1.15.0-交付说明.md) | **2026-12-14** | v1.11.1 至 v1.15.0 集成交付，涵盖数据保护、工作区、结构浏览、批量处理与独立对比 | [595 项测试、89 项交叉校验、119 项浏览器检查](docs/06-迭代/v1.11.1-v1.15.0-迭代验收.md) · [扩展实测](docs/test-report/2026-12-14_15-33_iteration-workspace_frontend_report.md) |
| **v1.11.0** | **2026-12-07** | **对齐对比与真正最小化**：按内容对齐的行级 diff、下一/上一差异与统一视图、独立「最小化」输出、超限截断提示；PRD 升 v1.17（FR-Z1～Z5 / AC-200～205） | **467 测试 / 83 项交叉 / 浏览器 110/110**；见[交付说明](docs/03-研发/v1.11.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.11.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.10.0** | **2026-12-07** | **结构定位与本地数据流**：路径父子/同级/同名键导航与复制值（独立导航行）、可见文件导入、会话片段命名过滤、方言边界与日志候选正确性修复；PRD 升 v1.16（FR-Y1～Y9 / AC-188～199） | **451 测试 / 83 项交叉 / 浏览器 107/107**；见[交付说明](docs/03-研发/v1.10.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.10.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.9.0** | **2026-12-07** | **一致性与可发现性**：统一动作注册表与 `Alt+K` 区域命令帮助、迟到交接版本保护、自动重算入口收口、完整错误详情与可见文件入口、独立页宽屏左右分栏；PRD 升 v1.15（FR-X1～X10 / AC-172～187） | **442 测试 / 83 项交叉 / 浏览器 106/106**；见[交付说明](docs/03-研发/v1.9.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.9.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.8.3** | **2026-12-04** | 修复 Alt 同级折叠和展开，保留大文本折叠与高亮提示，修复转义输出折叠槽残留、格式化输出提示、压缩文案及对比焦点 | **426 测试 / 83 项交叉 / 浏览器 101/101**，另完成实际扩展验收。[交付说明](docs/03-研发/v1.8.3-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.3) |
| **v1.8.2** | **2026-11-30** | **下载图标与 `.ico` 基础样式修复**：v1.8.0 漏掉 `.ico` 的 `fill:none + stroke:currentColor`，所有线性图标被默认 fill 填成实心；恢复基类，下载改用 DSH 官方实心图标 `ic_ds_download_outline_16`（托盘 + 下箭头）。PRD 不变（纯视觉） | **418 测试 / 83 项交叉 + 真机 101/101**；交付说明 `docs/03-研发/v1.8.2-交付说明.md`；缺陷记录 `docs/05-缺陷/2026-11-30-v1.8.2-下载图标基础样式修复.md`；tag `v1.8.2` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.2) |
| **v1.8.1** | **2026-11-30** | **空态输入 P0 修复**：恢复 `.emptyhints` 的 `pointer-events:none`（v1.8.0 重写丢失，导致三 tab 空态无法点击/键入/粘贴/拖文件）；补空输入全局粘贴、首次点击收起提示；修复窄视口对比浮层（单栏）、转义空态文案、风格 chip、锁定「自动识别」徽章、状态 title、宽度引导文案；PRD 升 v1.14（FR-W1～W6 / AC-167～171） | **417 测试 / 83 项交叉 + 真机 100/100**；缺陷记录 `docs/05-缺陷/2026-11-30-v1.8.1-输入面板缺陷修复.md`；交付说明 `docs/03-研发/v1.8.1-交付说明.md`；tag `v1.8.1` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.1) |
| **v1.8.0** | **2026-11-27** | **DSH「中性精修」视觉重构**：单一令牌层 + 0.5px 发丝线 + 反色主按钮；侧边栏模式 chip + 更多菜单；CM6 语法高亮改 CSS 变量 `HighlightStyle`（移除 `oneDark`）；空态/报错/类型面板/对比浮层令牌化；PRD 升 v1.13（FR-V1～V5 / AC-164～166）；新增视觉规范 `v1.8-UI设计规范.md`、9 张真机截图 | **416 测试 / 83 项交叉 + 真机 95/95**（产物 515.63 kB / gzip 171.75 kB）；交付说明 `docs/03-研发/v1.8.0-交付说明.md`；tag `v1.8.0` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.0) |
| **v1.7.2** | **2026-11-17** | **维护批次**：`@codemirror/*` 补丁升级（view 6.43.15 / state 6.7.6 / language 6.13.1 / autocomplete 6.20.4）；修复切 tab 后首次 `Ctrl+F` 失效（根因是焦点留在 tab 按钮，全局键位兜底接管）；新增 `THIRD-PARTY-NOTICES.md` 与 `check:notices` 门禁；PRD 升 v1.12（FR-U9 / AC-163） | **412 测试 / 83 项交叉 + 真机 94/94**（产物 509.92 kB / gzip 170.31 kB）；交付说明 `docs/03-研发/v1.7.2-交付说明.md`；本次仅提交推送，未打 tag / 未发布 Release |
| **v1.7.1** | **2026-11-17** | **缺陷修复批次**：放大页刷新快照持续同步（D23 修正）、继承转义 tab 语言档一致（AC-150 补全）、判定条 LED 保留；错误态输出高亮用 `lastGoodLang`、T2 路径闸门前移、偏好未变不重复转换；清理死代码与重复定义，修复 3 条假绿测试并补 3 项回归（407→410）；gen_samples 防覆盖、隐私门禁产物侧扫网络 API、依赖去重、PRD 折叠键位与全文档口径纠错；PRD 升 v1.11（FR-U1～U8 / AC-157～162） | **410 测试 / 83 项交叉 + 真机 91/91**；交付说明 `docs/03-研发/v1.7.1-交付说明.md`；tag `v1.7.1` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.7.1)（id `448291440`） |
| **v1.7.0** | **2026-11-13** | **编辑器节点折叠批次**：FR-T 输入/输出区结构化折叠（折叠槽箭头走铭牌令牌、`[+]` 文本占位符、`Alt+Click` 手风琴折全部同级、`foldKeymap` 快捷键、折叠态零记忆零落盘）、转义 tab 纯文本无折叠点（AC-150）、切 tab 输入区语言档切换；**有意反转 v1.5 白名单「不装 foldGutter」决策**（同 v1.6 恢复 search 模式）；排查并记录切 tab 后首次 `Ctrl+F` 需敲键激活的已知限制；PRD 升 v1.10（FR-T1～T8 / AC-148～156） | **407 测试 / 83 项交叉 + 真机 91/91**（产物 508.28 kB / gzip 171.32 kB）；交付说明 `docs/03-研发/v1.7.0-交付说明.md`；tag `v1.7.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.7.0)（id `444066970`） |
| **v1.6.0** | **2026-11-10** | **体验与性能批次**：N08 类型面板真降级（搜索/分页/指纹不重建）、N10 严格档修正可见、N13 深色令牌单写 + CM6 底色令牌化、N14 320px 兜底与菜单边界、N16 跨 tab 状态收口、N17 下拉资源释放、E4 恢复编辑器内查找、N12 对比上限、N18 路径口径说明；PRD 升 v1.9（FR-S1～S9 / AC-138～147） | **392 测试 / 83 项交叉 + 真机 75/75**（产物 501.19 kB / gzip 169.05 kB）；交付说明 `docs/03-研发/v1.6.0-交付说明.md`；commit `7ee46d7` + `806aa25` / tag `v1.6.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.6.0)；两版合并台账 `docs/03-研发/v1.5.1-v1.6.0-迭代交付总览.md` |
| **v1.5.1** | **2026-11-10** | **缺陷修复版**：N11 放大页入口 await 顺序、N01 超大文本闸门统一、N02/N03 macOS 键位与浏览器保留键、N04 `Tab` 焦点链、N05 `Esc` 二次确认、N06 类型覆盖丢数据；顺手修 N07/N09/N15/N19/N20/N21，补 18 项回归；PRD 升 v1.8（FR-R1～R10 / AC-126～137）；新增 `minimum_chrome_version: 114` | **380 测试 / 83 项交叉 + 真机 66/66**（产物 474.10 kB / gzip 159.94 kB）；交付说明 `docs/03-研发/v1.5.1-交付说明.md`；commit `26748b7` + `1b54f1d` / tag `v1.5.1` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.5.1) |
| **v1.5.0** | **2026-11-03** | **全面优化**：梳理报告 D1～D27 全量落地（Map 回退明示、CM6 白名单扩展+全量令牌化 543→473KB、主题跟随系统、容错一键出口、转换 tab 压缩/美化与类型面板、路径开放到转换 tab、空态示例、清空/拖文件/内存片段/对比、全局快捷键、T2 提至 1M、Java 目标与转义链路进交叉校验）；`verify:ui` 升级为改 UI 必跑第二门禁 | **362 测试 / 67+16 样本 + 真机 60 项**（commit `e7c81d1` / tag `v1.5.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.5.0)） |
| **v1.4.0** | **2026-10-26** | **格式化 tab 元素路径定位**（FR-P1～P11 / AC-89～104） | **341 测试 / 54 样本**（commit `b52bb26` / tag `v1.4.0`） |
| **v1.3.1** | **2026-10-20** | **审查缺陷修复 D01–D17**：解析与转义、公共类型覆盖、独立工作区、会话交接、错误恢复、大文本与键盘操作；发布门禁改为校验当前输出 | **287 测试 / 54 当前样本输出** |
| **v1.3.0** | **2026-10-08** | **承载形态重构：popup →侧边栏 + 独立标签页**；布局响应化（320px 可用）；新增 service worker；单模板替代两份重复 HTML；死代码剔除；splitter 加固；发布前按真机反馈修「侧边栏不关」并加宽度引导条 | **232 测试 / 54 样本**（commit `695bb65` / tag `v1.3.0`） |
| v1.2.0 | 2026-09-23 | UI 全量重构（工业仪表面板）+ 自绘下拉 + 字体本地内嵌；业务逻辑零改动 | 197 测试 / 54 样本 |
| v1.1.1 | 2026-09-22 | 转义方向可见化 + 外层引号自动剥离；格式化/转换 tab 零改动 | 197 测试 / 54 样本 |
| v1.1.0 | 2026-09-22 | 三 tab 重构、目标格式解耦（4×3）、Java 转义输出、日志前缀、尾部残留报错 | 187 测试 / 54 样本 |
| v1.0.0 | 2026-09-21 | M0~M3 四个里程碑、28 个子任务全部完成 | 141 测试 / 40 样本，AC 51/52 |

**v1.1.1 真机 Chrome 冒烟 9 项全过**：方向控件可见、默认增加转义、切换即时生效、
`{\"a\":1}` → `{"a":1}`、带外层引号一次解干净且提示、Base64 `中文`⟷`5Lit5paH` 往返、
底部反向按钮、格式化 tab 未受影响。

**v1.2.0 真机验收**：零外部请求 / 零 `fetch`/XHR（AC-37 结清）、字体加载正常、
720×600 无溢出、三 tab 通道换色正确、深浅色令牌落地正确、
下拉（点开 / 选中 / change 冒泡 / 点外部收起 / Esc 收起 / 不溢出）全部正常、
解压产物可加载运行。

**v1.3.0 真机验收**（脚本 `tools/v13-verify.mjs`，截图见 `docs/03-研发/`）：
320 / 360 / 500px × 三 tab 共 9 组**零横向滚动、零控件裁切**，
「复制」「下载」「标签页」全部完整可见可点；
标签页形态正确继承输入内容 + tab 状态 + 来源判定，且不带「标签页」按钮；
点「标签页」后**侧边栏自动关闭**（端到端断言收到 `close({windowId})`），不会留下两个实例；
宽度引导条在 320px 下正常换行无裁切；
AC-37 复验**外部请求 0 个**。

**v1.5.0 真机验收**（`npm run verify:ui` = `tools/v14-verify.mjs`，60/60）：三档宽度下
CM6 行号槽 / 活动行 / 选区 computed style 等于设计令牌计算值、长路径不撑破、
自绘下拉不被容器裁切、`Ctrl+F` 不弹 CM6 搜索面板（**v1.6.0 已有意反转：恢复编辑器内查找**）、空态示例可点即灌入；
`verify:ui` 自此成为改 UI 必跑的第二门禁。

**v1.5.1 真机验收**（`verify:ui` **66/66**）：在原有 60 项基础上，把此前只能人工验的项目转成自动断言 ——
`Tab` 能离开输入区且焦点链可达「转换」按钮、macOS `Option+1/2/3` 的 `¡/£` 仍能切 tab、
非空输入首次 `Esc` 只警告 / 3s 内第二次才真正关闭、三档宽度底部工具栏不被裁。
原有三档宽度、路径条与建议条不溢出、CM6 令牌 computed style、自绘下拉、空态示例、零外部请求（AC-37）全部复跑通过。
唯一控制台警告是浏览器默认请求本地 `/favicon.ico` 的 404，与扩展无关、非外部请求。

**v1.6.0 真机验收**（`verify:ui` **75/75**）：新增 `Ctrl/Cmd+F` 搜索面板存在且令牌化（三档宽度 ×2 条）、
深色 computed style 四条（`body.theme-dark` / `.cm-editor` 底色 = `--bg-inset` / toolbar 阴影 / 小字令牌）、
64 值类型面板真降级与内部路径口径两条；原有 66 项在三档宽度全部复跑通过。

> **v1.6 仍需人工**：AC-82 跨标签页存活、深色观感目测（`oneDark` 与令牌叠加的观感，computed style 已由真机断言覆盖）、
> 关闭面板后重开恢复、扩展更新后 worker 生效与 MV3 CSP。AC-81 图标唤起已于 v1.3.0 真机确认。

### 仍需补验

本轮在 macOS 的 Chrome for Testing 中加载了实际扩展，验证了侧栏交接、刷新与批处理。工具栏图标的人工点击、扩展升级后的长期运行、最低版本浏览器、Windows / Linux 快捷键和读屏器仍需单独验证。

## 踩过的坑（改动前建议先读）

1. `GutterMarker` / `gutter` / `Decoration` 在 `@codemirror/view`，**不在** `codemirror` 元包。
2. jsdom 缺 `Range.getClientRects`，CodeMirror 6 会抛异常 → `tests/setup/cm6-jsdom.ts` 已补。
3. 错误行高亮别用 `querySelector('.cm-line')[n-1]`（重排会错位），要用 `StateField` + `Decoration`。
4. `Write` 类工具会吃掉 `\"`、`\u0000` 这类字面转义 → 含控制字符的 TS 源码改用 python heredoc 写入。
5. Map 语法里**空白是有效内容**，parser 必须扫描原文，不能用 token 拼接还原。
6. **Vite 不会把根目录的 `manifest.json` 和 `icons/` 拷进 dist** —— 产物会直接无法加载。`tools/copy-manifest.mjs` 已补上（含产物内图标存在性断言），**任何门禁都测不出这个，只能手验**。
7. `die()` 返回 `never` 但 TS 不推断 → 需 `return die(...)` 或加 `need()` 类型守卫收窄。
8. `await` 任何 `chrome.*` Promise 都可能永不 settle → 必须套超时，且**不得挡在编辑器创建之前**。
9. **Base64 必须走 UTF-8**：原生 `btoa('中文')` 抛 `InvalidCharacterError`（只吃 Latin-1），须 `TextEncoder → btoa` / `atob → TextDecoder`。
10. **剥外层引号不能只比首尾字符** —— 必须扫描确认中间同种引号都被 `\` 转义，否则 `a" + "b` 会被误判。
11. ESM 不认 `NODE_PATH`：探针脚本要放在 `node_modules` 所在目录里跑，否则 `ERR_MODULE_NOT_FOUND`。
12. 测试里断言列号要数准：`{"a":1} garbage` 中 `g` 在第 **8** 列（`}`6、空格7、`g`8）。
13. **组件的显式 `display` 会盖掉 `[hidden]` 的默认 `display:none`** —— `.seg` / `.sel` 设了 `display:inline-flex`，被 `hidden` 后**依然占位**，判定条上留一截空白缺口。修法是全局补 `[hidden]{display:none!important}`，并让包装容器跟随原生控件同步显隐。**197 个测试全绿也测不出，只能真机量高度。**
14. **自绘下拉必须保留真实 `<select>` 在 DOM 里** —— 既有测试与控制器都依赖原生 `change`。做法：原生 select 用 `clip: rect(0 0 0 0)` 视觉隐藏（不能用 `display:none`，`options` 仍要可读），自绘菜单选中后写回 `value` 再派发原生 `change`；装饰全程 try 包住，失败静默降级。
15. **零网络约束下不能引 CDN 字体** —— 把 woff2 下载到 `src/ui/fonts/`，Vite 会打包进 `dist/assets/` 并把 `url()` 改写成 `/assets/xxx.woff2`（扩展根绝对路径，在 `chrome-extension://` 下正确解析）。`fonttools` 检查可变轴需先 `pip install brotli`。
16. **真机验证比肉眼可靠** —— 写脚本断言 `getComputedStyle`（令牌是否真的落地）与 `getBoundingClientRect`（是否溢出/占位），比看截图更能发现真问题。坑 13 就是这么抓出来的。
17. **puppeteer 访问 `chrome-extension://` 会被 `ERR_BLOCKED_BY_CLIENT`** —— 改起本地静态服务器托管 dist 走 `http://127.0.0.1:<port>`，再注入 `window.chrome` 即可复现 UI 层问题。后台 server 要用 `run_in_background`，否则父 shell 退出即死。
18. **`evaluateOnNewDocument` 会把函数序列化后注入，闭包变量全部丢失** —— 外部变量必须先用一段字面量脚本写进 `window`。
19. **模拟 `chrome.storage` 必须遵守真实 API 形状** —— `get(key)` 返回 `{ [key]: value }` 而不是 `value`。
    另外 `storage.session` 必须**跨JS 上下文共享**（`window.open` 出的新页是独立上下文），
    否则「侧边栏 → 标签页」的继承永远测不出来，且症状只是「静默不继承」，极难定位。用 `localStorage` 模拟即可。
20. **jsdom 会把 `style.flex = '0.95'` 归一化成 `'0.95 1 0%'`** —— 断言时不能直接 `Number()`（得 NaN），要取第一段。
21. **写这类断言时别让关键词出现在注释里** —— 「controller 不再含 isPage」这类断言若用全文匹配，
    会因为解释性注释里提到了 `isPage` 而永远失败。**一旦失败就没人敢信的断言等于没有断言**。
    做法：`readCode()` 剥掉注释行再匹配。
22. **超大文本闸门别下沉到 `run()`**（v1.5.1 N01）—— 「转换」与「仍要转换」也直接调 `run()`，
    下沉会把显式入口一起锁死；应抽 `guardOversize()` 让 `schedule()` / `setInput()` / 首屏继承共用。
23. **类型覆盖保留 `slot.raw`**（v1.5.1 N06）—— bool/null 才按节点语义 + `outLang` 生成文本；
    num/str 若也重写会毁掉 Map 前导零 `0012`（`audit-regressions` 37 项立刻红）。
24. **macOS 的 `Mod-f` 是 `Cmd+F`，被浏览器查找占用**，网页收不到 keydown（v1.6.0 E4）——
    CM6 需额外绑 `{ key:'Control-f', run: openSearchPanel }`，Mac 用户用 `Ctrl+F`。
25. **深色令牌挂在 `body.theme-dark` 而非 `:root`**（v1.6.0 N13）—— computed 断言读 `documentElement`
    会拿到浅色值造成假阴性；另 `.emptyhints` 用 flex 居中会把示例按钮压在 `.cm-content` 中心，
    真机 `page.click` 的坐标点击会被按钮接走 → 改顶部对齐 + `page.focus()`。
26. **切 tab 后焦点不会自动回到编辑器**（v1.7.2）—— 点击 tab 或 `Alt+1/2/3` 后
    `document.activeElement` 是 tab 按钮，CM6 keymap 收不到 `Ctrl+F`，症状酷似
    「panelPlugin 坏了」。排查时先打印 activeElement；修法是在全局 keydown 里
    对 `.cm-editor` 之外的情况兜底「聚焦输入区 + openSearchPanel」，不要重建编辑器。

---

## 许可

MIT

随包第三方代码及字体适用各自许可。详见
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)（由 `npm run notices` 生成，
`npm run check:notices` 校验生产依赖与字体声明）。
