# JSON Dialect

在 Chrome 侧边栏里读接口响应、整理日志、转换数据。支持标准 JSON、Python 字面量、Java 转义字符串和 `Map.toString()`。文本在本机处理，扩展只申请 `storage` 和 `sidePanel`，无主机权限。

**v1.16.0** 可以把几份日志合在一起，修订坏行，筛出需要的记录，再选择要分享的列。复制或下载前可检查完整的脱敏副本。可按文件和行号回查原始记录。

[快速安装](#快速开始) · [14 个操作示例](docs/03-研发/v1.16.0-使用指南.md) · [升级与校验](docs/03-研发/v1.16.0-交付说明.md) · [迭代验收](docs/06-迭代/v1.16.0-迭代验收.md) · [文档索引](docs/README.md)

![从订单中筛出两笔已付记录，核对编号与金额](docs/test-report/assets/v1.16.0/table.png)

## 快速开始

### 作为用户（加载已构建产物）

1. 解压 `json-dialect-dist-v1.16.0.zip`，或直接使用本仓库的 `dist/`。清单要求 Chrome 114 及以上。
2. 打开 `chrome://extensions/`，开启「开发者模式」，点击「加载已解压的扩展程序」。选择**直接包含 `manifest.json` 的目录**。
3. 点击扩展图标，或从 Chrome 侧边栏菜单选择 JSON Dialect。按 `Alt+K` 搜索「示例库」。在 macOS 上用 `Option` 代替 `Alt`。
4. 在空白的格式化或转换工作区选择「筛选订单与导出列」，点击「打开表格」。输入「已付」能看到 101 和 103 两笔订单。下文给出[导出方法](#从示例开始)。

想自己试一次多文件处理，可以用[两份订单练习文件](samples/orders/README.md)。其中一行故意缺少金额。修订后筛出已付订单，遮盖编号，再用三份对照文件检查下载结果。

> 请先保存需要保留的输入与结果。独立页有刷新恢复能力，临时片段和批量修订仅存在于当前页面，详见[隐私与安全](#隐私与安全)。

### 作为开发者

使用 Node.js 24、npm 11 和 Python 3.12 可复现本轮验证。首次安装需能读取 npm 依赖，扩展本身离线工作。

```bash
npm ci
npm run verify:all
npm run package
```

`verify:all` 重建 `dist/`。只构建可用 `npm run build`。`package` 重新构建并把安装包和 `SHA256SUMS.txt` 写入 `.tmp/release/v1.16.0/`。

| `verify:all` 的步骤 | 覆盖范围 |
|---|---|
| `typecheck`、`check:notices` | TypeScript 严格检查、生产依赖和字体的许可清单 |
| `test:tools`、`test` | 扩展策略与打包工具、核心转换、编辑器、交互、属性测试和性能用例 |
| `verify:python` | 用 Python 核对 73 个转换样本与 22 条转义链路，含 12 个转换方向和 14 条日志前缀 |
| `build`、`check:privacy` | Vite 生成页面与后台脚本，复制清单、资源和许可，再检查源码及构建产物 |
| `check:package` | 用模拟的扩展接口运行构建后的后台脚本，在内存中校验安装包内容与版本 |

只运行某组用 `npm run test:unit`、`npm run test:prop`、`npm run test:ac` 或 `npm run bench`。更新样本报告用 `npx vite-node tools/emit_outputs.mjs --report-only`。省略 `--report-only` 会在成功后改写历史预期文件。`samples/golden/` 单独维护。

**改动界面后**，先构建，再用本机 Chrome 或 Chromium 检查完整工作流。可选测试依赖可装在仓库外。

```bash
npm install --prefix .tmp/browser --no-save --package-lock=false puppeteer-core@22.15.0 axe-core@4.10.3
export JSON_DIALECT_PUPPETEER_MODULE="$PWD/.tmp/browser/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js"
export JSON_DIALECT_AXE_SCRIPT="$PWD/.tmp/browser/node_modules/axe-core/axe.min.js"
npm run verify:ui
npm run verify:orders
npm run verify:layout
npm run verify:a11y
```

`npm run verify:orders` 用浏览器自动化接口选取上述两份本地练习文件，分别在窄栏和独立页逐字核对修订、筛选和脱敏后的下载内容。`npm run verify:layout` 在 23 种窗口尺寸中检查页面溢出、容器裁切和意外压扁的控件，结果与异常截图写到 `.tmp/verify-layout/`。

找不到浏览器时把 `JSON_DIALECT_CHROME` 指向可执行文件。`npm run verify:ui -- --list` 列出分组，`npm run verify:ui -- --only verifyTyping verifyPolicy` 可单独复验。性能实测见[对照结果与复现方法](docs/06-迭代/v1.16.0-迭代验收.md)。

页面回归在本机临时端口加载 `dist/` 并使用清单中的内容安全策略。扩展 API 使用模拟实现，默认剪贴板仅在内存中。`JSON_DIALECT_TEST_CLIPBOARD=system` 会修改系统剪贴板。截图和待人工核查项分别写到 `.tmp/verify-ui/`、`.tmp/verify-a11y.json`。可用 `JSON_DIALECT_UI_SHOTS` 指定截图目录。设置 `JSON_DIALECT_UI_URL` 指定已有本机服务会跳过策略拦截测试，完整验证请用默认服务。实际安装、扩展权限、读屏器等还需单独验证。

## 它能做什么

### 三个工作区

| 工作区 | 适合的操作 | 关键行为 |
|---|---|---|
| 格式化 | 严格校验、定位错误、美化、压缩、最小化 | 自动判断或锁定来源。Map 缺少无损输出格式，会提示改用 Python |
| 转义 | JSON / Java 字符串、URL、表单值、Base64、Base64url | 仅转换文本。支持最多 8 步连续编解码，逐步查看结果，定位失败步骤 |
| 转换 | 将四种来源转成 JSON、Python 字面量或 Java 转义字符串 | 可逐项改类型，也可按键名、路径或原类型批量预览，整批合法后应用 |

三个工作区各自保留输入、选区和撤销历史。「结果转输入」替换当前输入，`Alt+K` 搜索「将结果送到」可发往另一工作区。替换后可在接收处撤销。通过「存为片段」暂存最近 8 条，支持筛选、预览、改名（`F2`）和插入。

### 从示例开始

**只分享已付订单的金额。** 在快速开始的筛选结果中点「选列」，清空选择后勾选 `id` 和 `amount`，点击「应用」。提取 2 行，选择 NDJSON。若需遮盖编号，点击「脱敏预览」，填入 `$[*].id`。核对两行后从脱敏窗口复制或下载。

```jsonl
{"id":"[已脱敏]","amount":18.50}
{"id":"[已脱敏]","amount":15.00}
```

筛选范围包括全部命中页，金额保留原始小数位。路径按这次提取的记录从 0 编号，`/0/id` 只匹配第一条。关闭脱敏窗口会返回**未脱敏**的提取结果。

![从已选列预览遮盖编号后的逐行 JSON](docs/test-report/assets/v1.16.0/table-masked.png)

| 要完成的任务 | 操作 |
|---|---|
| 查出接口里的订单编号 | 选「分页接口与订单」，执行 `$.orders[*].id`，得到 `101` 和 `102`。`/orders/1/id` 只取第二笔 |
| 看字符串中的 JSON | 选「字符串里的 JSON」，查看内层 `payload`，查询 `$.uid`。可沿解码映射返回原始转义片段 |
| 找出异常金额 | 在表格里打开字段分布，按类型、取值、出现次数和数值极值检查。可从具体值返回匹配记录 |
| 合并日志文件 | 多选或拖入文件，调整顺序，选择「每份 JSON」、NDJSON 或逐行日志。检查候选前缀，只确认需要剥离的记录 |
| 处理坏行 | 展开问题记录，修订并校验预览，应用到本批。可下载问题清单，**其中含文件来源和原文** |
| 核对两份配置 | 打开「双文本对比」，分别选文件。JSON 结构模式可按唯一键配对数组、区分数字写法、过滤差异并定位两侧原文 |
| 找出不可见字符 | 搜索「字符检查」，检查方向控制符、零宽字符和混合换行。标准 JSON 可下载转义副本 |

**两种筛选影响不同。** 批量窗口的列表筛选只帮助找记录，整批导出仍包含全部成功项。存在失败或待确认项时，先勾选「仅导出成功行」。要只取一部分，请进入查询或表格，选择条件和列，再使用「提取」。

### 路径定位

在格式化或转换中点击键和值，路径条显示 JSONPath 和类型。点击「复制」、双击路径或在路径条按回车均可复制。键和值共享路径，带点号的键可写成 `$['a.b']`。逗号、冒号和空白处保留上一次选择。

`Alt+J` 在结构浏览器中查看实际节点，支持 JSONPath 子集、JSON Pointer 和 URI 片段。试试 `/a~1b/~0prices/1`，其中 `~1` 代表斜杠，`~0` 代表波浪号。重复键可能无法用单个指针表示，可通过「逐项检查」分别定位。Java 整体转义串和纯文本转义区没有主编辑器结构路径。解析失败时灰色旧输出仍使用自身的坐标。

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
| `Ctrl/Cmd+F` | 在当前编辑器查找，输入区还可替换。若 macOS 占用 `Cmd+F`，可改用 `Ctrl+F` |
| `F3` / `Shift+F3` | 下一处 / 上一处命中，查找框内也可用 `Enter` / `Shift+Enter` |
| `Ctrl/Cmd+Shift+[` / `]` | **折叠 / 展开光标处节点**（v1.7 起；macOS 上为 `Cmd+Alt+[` / `]`） |
| `Ctrl+Alt+[` / `]` | **折叠全部 / 展开全部**（v1.7 起；仅 json / python 语言档生效，转义 tab 无结构不可折叠） |

在 macOS 上 `Alt` 对应 `Option`，扩展按物理键位识别。浏览器可能占用 `Ctrl/Cmd+Shift+C`、`Ctrl/Cmd+Shift+A` 等组合。打开弹窗时先操作弹窗。焦点位于编辑器外、任一工作区有输入时，侧栏关闭需在 3 秒内再次按 `Esc`。

### 布局与主题

侧边栏宽度由 Chrome 管理。本扩展不设置侧栏宽度，可手动拖动边缘或按 `Alt+T` 打开独立标签页。

宽独立页可拖动分隔条，或聚焦分隔条后用方向键调整。侧栏和不足 900px 的独立页上下排列，次要操作收在「更多」。主题跟随系统，代码字体随扩展本地提供。详见 [UI 规范](docs/03-研发/v1.8-UI设计规范.md)。

![将分页订单从 JSON 转成 Python](docs/test-report/assets/v1.16.0/workspace.png)

[深色侧栏](docs/test-report/assets/v1.16.0/table-320.png) · [多文件导入](docs/test-report/assets/v1.16.0/batch-files-1120.png) · [独立对比](docs/test-report/assets/v1.16.0/compare.png) · [更多场景与实测](docs/test-report/2026-12-19_19-31_local-workflows_frontend_report.md)

### 使用边界

| 操作 | 范围与限制 |
|---|---|
| 文件与批量 | UTF-8 文本，单次最多 20 MiB。多文件最多 100 份、共 10 万个物理行，含空行。无效 UTF-8、含 NUL、读取失败或迟到的文件不会覆盖新输入 |
| 实时处理 | 超过 10 万个 Unicode 码点停用语法着色，优先用可停止的本地工作线程。超过 100 万需手动触发。单行超过 20 万个 UTF-16 码元暂停语法分析与匹配括号标记 |
| 单份转换 | 最多嵌套 200 层、100 万词元、10 万处修正。受限结果上限 33,554,432 个 UTF-16 码元。等待、失败或超限时旧结果禁用复制和下载 |
| 结构查询 | JSONPath 支持根、属性、引号键名、整数下标、通配符和递归键。暂不支持切片、过滤器、联合选择或递归通配符。字符串内层最多 6 层，每层最多 100 万字符 |
| 表格 | 至多 512 列，按每页 40 行、每组 12 列查看。最多固定 8 条条件叠加当前条件。缺失、空串、`null` 分开统计 |
| 脱敏 | 支持 4 组预设、256 个精确字段和 32 条路径。必须能完整预览，最多 2,097,152 个 UTF-16 码元 |
| 查找 | 正则由独立线程执行，2.5 秒超时。最多高亮 2 万处，多选 1,000 处，全部替换 2 万处。输出只读 |
| 转义 | 「切换方向」保留输入。用「结果转输入」可再解一层。表单值里 `+` 代表空格，URL 模式保留加号。换行按编辑器实际收到的内容处理 |
| 对比 | 左右合计最多 200,000 个 UTF-16 码元。文本模式每侧最多取前 2,000 行，结构模式最多保留 2,000 条明细，明细路径与值片段合计最多 2,000,000 个码元。截断时有提示 |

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

来源判定与各格式解析尽量复用词法结果。Java 内层字符串、日志候选主体等场景需要再次解析，单次转换共用截止时间。批量任务优先走本地 Worker，不可用时在主线程分段执行。大文档转换、多步编解码、刷新压缩、正则查找各有本地工作线程。修改输入、切换方案或停止处理会使旧任务失效。仅改输出格式与类型时复用最近一次解析。

### 目录结构

```
src/core/                 纯函数内核（禁止 import 任何浏览器 API / chrome.*）
  ├─ lexer.ts             一次扫描 → Token[]
  ├─ detect.ts            来源格式打分器（信号封顶 + 结构前提）
  ├─ ir.ts                JVal 中间表示（判别联合）
  ├─ parse/               json / python / mapText / javaEsc 四个 parser + engine
  ├─ serialize/           toJson / toPython / toJavaEsc
  ├─ escapeText.ts / escapeSteps.ts    字符串、URL、表单值及两种 Base64 的单步与多步处理
  ├─ logPrefix.ts         日志前缀识别（复用 lexer Token 流）
  ├─ path.ts / query.ts / pointer.ts   源坐标、节点身份、JSONPath 与 JSON Pointer
  ├─ table.ts / columnProfile.ts / records.ts   行列筛选、统计与提取
  ├─ redaction.ts / characters.ts / find.ts     脱敏、字符检查和查找
  ├─ batch.ts / batchReview.ts    多文件与日志分段、复核和导出
  ├─ process.ts / render.ts / typePlan.ts      任务传输、重渲染与类型计划
  ├─ diff.ts / structuralDiff.ts   文本对齐与结构差异
  ├─ fixLog.ts            修正记录（源自 token.marks）
  ├─ errors.ts            带行列的错误类型 + 超时控制
  └─ index.ts             convert() 统一入口
src/ui/                   界面层
  ├─ shell.ts             **单一 DOM 模板**（panel / tab 两形态共用，v1.3）
  ├─ panel.ts             侧边栏入口（v1.3 主入口）
  ├─ app.ts               独立标签页入口（继承 session）
  ├─ background.ts        MV3 service worker（仅注册面板行为）
  ├─ explorer / table / recordExport / redaction   查询、表格、提取与脱敏
  ├─ compare / batch / batchFiles / batchRepair    对比、多文件与逐条修订
  ├─ *.worker.ts         转换、批量、查找与刷新快照的工作线程
  ├─ actions / commandHelp / examples / snippets   命令、示例与片段
  └─ editor / controller / clipboard / download …
tests/                    unit · prop · acceptance · bench · tools · setup
tools/                    构建与归档、许可与隐私检查、样本校验、浏览器回归和基准
samples/                  67 组历史转换样本、6 组独立黄金样本（golden/）、22 条转义链路（escape/）和多文件练习（orders/）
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
| 字符计数 | 主编辑器统计按 Unicode 码点计数，局部编辑做增量更新。对比上限按 UTF-16 码元计数 |
| 高亮开关 | 用 CodeMirror 6 `Compartment` 动态卸载，**不重建编辑器**（保光标与 undo 栈） |
| 初始化顺序 | 编辑器创建**必须先于任何 `await`**；所有 `chrome.*` Promise 一律套超时兜底 |
| 偏好优先级 | 先渲染可操作的默认值，异步偏好只能补齐未被本次编辑、显式选择或会话继承覆盖的值 |

企业托管 Chrome 下 `chrome.storage` 的 Promise 可能既不 resolve 也不 reject，若 `await` 排在 `createEditor()` 前，界面骨架照常渲染但输入区完全点不动。详见 `docs/05-缺陷/`。

---

## 隐私与安全

| 范围 | 保存内容与时机 |
|---|---|
| `chrome.storage.local` | 仅界面偏好，含布局、档位与转换选项 |
| `chrome.storage.session` | 侧栏交接时一次性传入各工作区输入、锁定、已确认前缀和类型覆盖。接收端读取后尝试清理，回执到达且来源未改变才关闭侧栏。超时或失败时保留原输入 |
| 独立页 `sessionStorage` | 离页时保存各工作区输入、锁定、已确认前缀和设置，下次启动时消费。不保存类型覆盖、输出、片段、选区和编辑历史。大输入可提前在内存中压缩，仍只在离页时写入。浏览器禁用存储、退出过快或超过配额时可能无法恢复 |
| 当前页面内存 | 片段、批次修订、编辑历史、脱敏规则及计算结果。关闭或刷新前请自行导出需要保留的内容 |

**分享前请复核预览。** 脱敏只替换匹配到的值。键名、自由文本、嵌套字符串等可能仍携带敏感信息。原文下载、失败记录清单与对比报告不会沿用脱敏规则。编辑器及其他窗口中的原文不会被覆盖。

`npm run check:privacy` 静态核查源码、构建文件及权限，`npm run verify:ui` 记录页面外部请求。字体、脚本和 Worker 随扩展打包。用户手动复制和下载的内容由系统剪贴板与文件系统管理。

## 文档索引

[全套文档及历史版本](docs/README.md)

| 需要了解 | 入口 |
|---|---|
| 安装、升级、回退、SHA-256 | [v1.16.0 交付说明](docs/03-研发/v1.16.0-交付说明.md) |
| 实际操作与示例 | [14 个场景的图文指南](docs/03-研发/v1.16.0-使用指南.md) |
| 需求与设计 | [PRD v1.19](docs/01-需求/PRD.md) · [UI 设计规范 v1.2](docs/03-研发/v1.8-UI设计规范.md) |
| 技术方案与排障 | [初版技术评审](docs/02-评审/技术评审报告.md) · [缺陷归档](docs/05-缺陷/) |
| 测试、性能与边界 | [本轮迭代验收](docs/06-迭代/v1.16.0-迭代验收.md) · [浏览器报告与截图](docs/test-report/2026-12-19_19-31_local-workflows_frontend_report.md) |

## 历史记录 · v1.3.1 审查缺陷修复（2026-10-20）

已修复非法数字输出、Python 字符串转义、严格语法边界、类型覆盖与目标格式、过期结果导出、完整处理预算、会话交接及工作区状态等问题。三个功能 tab 按 FR-L4 分别保留输入、来源锁定和类型覆盖。独立标签页的刷新恢复范围见上文隐私说明。

验证：287 个测试通过；54 个**当前引擎输出**通过目标语言解析及黄金样本语义比对；构建与隐私静态检查通过。类型、顺序和值均参与黄金样本比较，不改写期望文件。

详见 [缺陷修复记录](docs/05-缺陷/2026-10-19-审查缺陷修复记录.md) 与 [前端验证报告](docs/test-report/2026-10-19_12-16_audit-fixes_frontend_report.md)。该版本交付时 `dist/` 与 package/manifest 均为 v1.3.1。安装包与校验文件见 [Release v1.3.1](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.3.1)，发布详情见 [v1.3.1 发布说明](docs/03-研发/v1.3.1-发布说明.md)。

---

## 版本与当前状态

> v1.8.0 至 v1.8.3 的系列台账见 [`v1.8.x 总览`](docs/06-迭代/v1.8.x-视觉与修复系列总览.md)，逐项校验见 [`v1.8.x 验收清单`](docs/04-验收/v1.8.x-验收清单.md)。

| 版本 | 日期 | 要点 | 门禁 |
|---|---|---|---|
| [**v1.16.0**](docs/03-研发/v1.16.0-交付说明.md) | **2026-12-19** | 多文件修订、结构查询、表格筛选与脱敏导出，完善大文本、类型与转义工具 | [1,156 项测试、95 个跨语言样本](docs/06-迭代/v1.16.0-迭代验收.md) · [462 项浏览器检查、160 个辅助功能状态](docs/test-report/2026-12-19_19-31_local-workflows_frontend_report.md) |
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

v1.16.0 在 Linux Chromium 的本地页面中验证。还需在实际 MV3 环境核对图标唤起、跨页交接、更新与休眠恢复、系统剪贴板、输入法、读屏器、跨平台快捷键和 Chrome 114。macOS Chrome for Testing 的实装记录属于 v1.15.0。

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
