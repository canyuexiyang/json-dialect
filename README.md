# JSON Dialect

一个**纯本地**的 Chrome 扩展（MV3），读取 Python 字面量、标准 JSON、Java 转义字符串和 `Map.toString()`，并输出 Python 字面量、标准 JSON 或 Java 转义字符串。

设计取向是「**格式翻译器**」而不是「JSON 校验器」——目标是把眼前这段文本变成能被目标语言直接吃掉的形态，**容错优先，能救就救**。

> **零网络 · 零埋点。** 全部转换在浏览器本地完成。独立标签页使用浏览器页面会话存储恢复刷新前的编辑状态。
> manifest 仅声明 `["storage", "sidePanel"]` 两项权限，**无任何 host 权限**。
>
> **当前版本 v1.11.0**（2026-12-07）—— 对齐对比与真正最小化：按内容对齐的行级 diff、下一/上一差异与统一视图、独立「最小化」输出、超限截断提示。见 [GitHub Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.11.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) · PRD v1.17（FR-Z / AC-200～205）。最低 Chrome 版本仍为 114。
> **最低 Chrome 版本 114**（`sidePanel` 于 114 引入；`sidePanel.close()` 需 141+，代码已有能力检测与 `window.close()` 兜底）。

---

## 快速开始

### 作为用户（加载已构建产物）

1. 从 [Releases](https://github.com/canyuexiyang/json-dialect/releases) 下载最新的 `json-dialect-dist-vX.Y.Z.zip` 并解压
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

| 门禁项 | 内容 | 当前结果 |
|---|---|---|
| `typecheck` | `tsc --noEmit`，严格模式 | 0 错误 |
| `check:notices` | `THIRD-PARTY-NOTICES.md` 与生产依赖树逐项一致（18 个组件） | 通过 |
| `test` | Vitest 全量（26 个文件，含转换、编辑器交互和性能回归） | v1.11.0 基线 **467 通过** |
| `build` | Vite 构建 + manifest 拷入产物（含侧边栏/worker 存在性断言） | 通过 |
| `verify:python` | 当前引擎运行 67 个 convert 样本 + 16 个转义样本，用目标语言解释器 / 独立 Python 实现反解并与黄金样本比对 | **83 项全部通过** |
| `check:privacy` | 隐私与权限静态审查 | 通过 |

单跑某一类：`npm run test:unit` / `test:prop` / `test:ac` / `bench`。

**`npm run verify:ui`（改 UI 必跑）** 使用 Puppeteer 驱动 Chrome，覆盖 CM6 样式、三档宽度和浮层、编辑器查找、深色主题、空态、过期输出统计、`Tab` 焦点链、macOS Option 键位和 `Esc` 二次确认。

先运行 `npm run build`，再另开终端运行 `python3 -m http.server 8794 --bind 127.0.0.1 --directory dist`。脚本默认访问 `http://127.0.0.1:8794`，并把截图保存到 `.tmp/verify-ui/`。

脚本需要 `puppeteer-core` 22.x 和 Chrome。可用 `npm install --no-save --package-lock=false puppeteer-core@22` 在项目内安装，也可设置 `JSON_DIALECT_PUPPETEER_MODULE` 指向已有模块入口。非默认 macOS 安装路径用 `JSON_DIALECT_CHROME` 指定，测试 URL 和截图目录可通过 `JSON_DIALECT_UI_URL`、`JSON_DIALECT_UI_SHOTS` 覆盖。此脚本使用模拟的扩展 API，覆盖真实 Chrome 页面内的交互。

> `build` 于 v1.3 纳入 `verify:all`。此前产物审查可以被绕过 ——
> `check:privacy` 检查的是**上一次构建留下的陈旧 `dist/`**。

---

## 它能做什么

### 三个 tab

| tab | 用途 | 档位 |
|---|---|---|
| **格式化** | 同语言进出：粘进来什么语言，出去还是什么语言 | 严格 / 容错（默认严格）、美化 / 压缩 |
| **转义** | 纯文本通道（**不经过 IR**）：JSON / Java（同表合并）/ URL / Base64 三种风格，可选「包裹外层引号」 | **去除转义 / 增加转义** 二选一 |
| **转换** | 跨语言互转：4 种来源 × 3 种目标（Map 不作目标）；类型调整对所有来源开放 | 容错优先、美化 / 压缩 |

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


### 快捷键（v1.6 修订）

| 键 | 作用 |
|---|---|
| `Alt+1` / `Alt+2` / `Alt+3` | 直达 格式化 / 转义 / 转换 tab |
| `Alt+T` | 在标签页中打开（侧边栏形态） |
| `Alt+C` | 复制输出 |
| `Alt+S` | 下载 |
| `Alt+A` | 全选输出并聚焦（CM6 的 `Ctrl+A` 只作用于当前编辑器） |
| `Alt+K` | 命令与快捷键帮助（按当前区域过滤；v1.9 新增） |
| `Esc` | 先关闭对比浮层或已打开的菜单。焦点在编辑器外时可关闭侧边栏 |
| `Tab` / `Shift+Tab` | 正常切换焦点（v1.5.1 起不再被编辑器缩进拦截；缩进用 `Ctrl/Cmd+[` / `]`） |
| `Ctrl/Cmd+F` | **编辑器内查找**（v1.6 起恢复 CM6 搜索面板；浏览器原生查找对虚拟滚动命中率差）。**macOS 上 `Cmd+F` 被浏览器查找占用，请用 `Ctrl+F`**（编辑器已显式补 `Control-f` 键位） |
| `Ctrl/Cmd+Shift+[` / `]` | **折叠 / 展开光标处节点**（v1.7 起；macOS 上为 `Cmd+Alt+[` / `]`） |
| `Ctrl+Alt+[` / `]` | **折叠全部 / 展开全部**（v1.7 起；仅 json / python 语言档生效，转义 tab 无结构不可折叠） |

> **v1.5.1 变更**：`Ctrl/Cmd+Shift+C`（DevTools Inspect）、`Ctrl/Cmd+Shift+A`（标签页搜索）是 **Chrome 保留键**，网页收不到 keydown，故主键位改为 `Alt+C/S/A`；旧组合仍作兼容保留。所有 `Alt` 组合按物理键位判定，**macOS 上 `Option+1/2/3/T` 也可用**（原先 `Option` 会改写 `e.key` 为 `¡/™/£/†`，导致全部失效）。
>
> **v1.6 变更**：恢复 `Ctrl/Cmd+F` 的编辑器内查找（`search()` + `searchKeymap`，搜索面板已令牌化），**有意反转 v1.5「回落浏览器原生查找」的决策**；`Tab` / `Shift+Tab` 仍保持正常焦点切换，缩进用 `Ctrl/Cmd+[` / `]`。
>
> **v1.7 变更**：新增**节点折叠**（`foldGutter` + `foldKeymap`，占位符 `[+]` 文本；`Alt+Click` 折叠箭头为手风琴模式——同时折叠全部同级节点），**有意反转 v1.5 白名单「不装 foldGutter」的决策**（同 v1.6 恢复 search 的模式：这次为它正式造型了）。折叠仅 json / python 语言档可用；折叠状态零记忆，重转换后自然重置。
>
> **已修复（v1.7.2）**：切 tab 后首次 `Ctrl/Cmd+F` 打不开搜索面板。真机探针确认根因是**焦点留在 tab 按钮上**（点击 tab 与 `Alt+1/2/3` 都如此）——CM6 的 `searchKeymap` 只监听编辑器内部，按键落到了浏览器原生查找，并非 panelPlugin 缺陷。现由控制器全局键位兜底：焦点不在任一编辑器内时接管 `Ctrl/Cmd+F`，聚焦输入区并打开查找面板；真机新增 `E5` 断言。macOS 上 `Cmd+F` 仍被浏览器查找占用，请用 `Ctrl+F`。
>
> **任一功能页有输入时，按 `Esc` 关闭侧边栏需要两次独立按键**。首次提示输入将丢失，3 秒内再按一次才关闭。所有功能页均为空时一次即可关闭。
>
> 浏览器级快捷键（如 Chrome 自身的 `Ctrl/Cmd+Shift+C`）无法被网页 `preventDefault` 拦截，若某个组合不生效，请以本表的主键位为准。

v1.5 还新增：空态一键示例、一键清空、拖文件入输入区（≤20MB）、内存片段（不落盘）、输入/输出并排对比。v1.9 补齐**可见「打开文件」按钮**（在输入区标题栏，规则同拖拽）、**错误详情按钮**（窄栏完整错误可键盘打开）与**独立页「左右并排」布局开关**。

### 界面（v1.8.0 DSH「中性精修」重构）

视觉方向从「工业仪表面板」改为 **DSH 中性精修**：白/近黑主面、0.5px 发丝线、
反色主按钮、蓝色只给焦点/选中；侧边栏 320–400px 下不再靠换行硬塞按钮。

![侧边栏 · 格式化 · 浅色](docs/03-研发/v1.8-panel-format-light.png)

![侧边栏 · 报错 · 深色](docs/03-研发/v1.8-panel-error-dark.png)

![标签页 · 转换 · 深色](docs/03-研发/v1.8-tab-convert-dark.png)

- **一个视图一个主按钮**：复制是唯一的反色主按钮；蓝色只给焦点环、选中行、命中 token 与代码关键字。
- **侧边栏两行底栏**：第一行状态 + 模式 chip，第二行 `转换 / 复制 / 下载（图标）/ 更多`；
  「档位 / 缩进 / 存为片段 / 对比」进更多菜单，当前档位始终在 chip 可见。
- **判定条**：识别点 + 来源/目标下拉 + `输出 · …` 提示 + 自动识别；转义 tab 隐藏来源/目标/路径条。
- **双区**：输入白、输出浅灰 + `READ ONLY`；CM6 行号/活动行/选区/折叠/搜索面板全部令牌化，
  语法高亮改用 CSS 变量 `HighlightStyle`，不再由 `oneDark` 接管。
- **状态**：修正条、严格档建议条、过期输出、空态输入/输出、类型面板、对比浮层各有专门语言。
- **对比浮层**：1080×676 居中对话框，双栏行号 + 10% 琥珀 diff，Esc/遮罩/关闭三退路。

字体改为**系统字体优先**：macOS 使用 SF Pro / SF Mono，中文走 PingFang SC；
`Archivo` + `Plex Mono` 仍作为本地 woff2 兜底（约 55KB），**零网络**约束不变。
完整规则见 [`docs/03-研发/v1.8-UI设计规范.md`](docs/03-研发/v1.8-UI设计规范.md)。

**响应式**：`.app` 宽度 100%，侧边栏与标签页共用一套模板；320 / 360 / 500px 三档实测
无横向滚动、无控件被裁。320px 下品牌副标、tab 图标、`本地处理`、`自动识别` 隐藏，
错误状态文字省略，菜单完整落在卡片内。

> **关于侧边栏宽度（真机实测确认，不是 bug）**：Chrome 侧边栏的宽度**没有 API**。
> `chrome.sidePanel` 的 `PanelOptions` 只有 `enabled` / `path` / `tabId`，
> 没有 `width`；宽度由浏览器 UI 层控制，默认约 360px、最小硬底约 320px，
> **只能用户手动拖动边缘调整**，扩展既不能设置宽度，也不能让它随窗口按比例自适应。
> 所以「默认占据窗口 1/3」做不到 —— 首次打开侧边栏会提示这一点（v1.8 起为中性 info 条），
> 需要更大空间就点右上角「标签页」：**侧边栏会自动关闭**，不会同时存在两个实例。

### 转义 tab（v1.1.1 重设计）

```
┌─────────────────────────────────────────────┐
│  格式化   转义   转换                        │  ← tab 条
├─────────────────────────────────────────────┤
│ [JSON 字符串 ▾]  [去除转义│增加转义]         │  ← 风格 + 方向（常驻可见）
├─────────────────────────────────────────────┤
│  输入 / 输出                                 │
├─────────────────────────────────────────────┤
│ 已自动去除外层引号    [反向：去除转义][复制] │  ← 状态 + 操作
└─────────────────────────────────────────────┘
```

- 方向是**一等操作**，显式二选一，默认「增加转义」，选择会记住
- 底部按钮写「反向：xxx」，明确说出点完会变成哪个方向
- **外层引号自动剥离**：从代码里复制的 `"{\"a\":1}"` → 去除转义 → `{"a":1}`（并提示已剥壳）
  —— 安全判据是扫描确认中间同种引号都被转义，所以 `a" + "b` 不会被误剥

### 其他关键行为

- **精度不丢失**：大整数、`1.0`、`1e5` 原样输出，全程不经过 `Number()`（避免 `12345678901234567890` 被压成 `...567000`）
- **容错修复可见**：单引号补全、尾随逗号、`True/False/None`、注释剥离、未闭合括号……每次修复都在「修正记录」里逐条列出**行列位置与改动前后**
- **报错定位**：解析失败时精确到行列，并在编辑器行号槽标记错误行
- **尾部残留 / 多值一律报错**：`{"a":1} garbage` 或 JSON Lines 不再被静默吞掉谎报「已修复」
- **日志前缀一键剥离**：`2024-01-01 12:00:00 INFO {"a":1}` 会识别为日志并提供「剥离前缀重试」
- **重复键检测**：输出前提示重复键及出现次数
- **标签页形态**：侧边栏空间不足时点「标签页」用整屏宽度；跨页会话用 `storage.session` 传递，读后即清。
  点完**侧边栏会自动关闭**（`chrome.sidePanel.close({windowId})`，Chrome 141+；旧版回退 `window.close()`），
  避免屏幕上同时挂着两个扩展实例
- **类型微调**：转换后对个别值可指定类型（如 `1` 视为字符串 `"1"`）

---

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

三层解析**塌缩为一次 tokenize + strict/lenient 开关**——不做多轮文本重写（那会引入修复顺序依赖与行列漂移）。四个 parser 共享同一份 Token 流，所以全格式回退几乎零成本。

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
  ├─ fixLog.ts            修正记录（源自 token.marks）
  ├─ errors.ts            带行列的错误类型 + 超时控制
  └─ index.ts             convert() 统一入口
src/ui/                   界面层
  ├─ shell.ts             **单一 DOM 模板**（panel / tab 两形态共用，v1.3）
  ├─ panel.ts             侧边栏入口（v1.3 主入口）
  ├─ app.ts               独立标签页入口（继承 session）
  ├─ background.ts        MV3 service worker（仅注册面板行为）
  └─ editor / controller / clipboard / download …
tests/                    unit · prop · golden · acceptance · bench + setup
tools/                    copy-manifest.mjs · check-privacy.mjs · emit_outputs.mjs · 样本生成/校验脚本
samples/                  67 组 convert 样本（.in.txt + .out.json/.py/.java）+ 16 条转义样本（escape/），manifest.json 索引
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
| 存储分工 | 界面偏好 → `storage.local`；跨页会话 → `storage.session`（读后即清） |
| 字符计数 | 按 Unicode 码点 `[...text].length`，不用 `.length` |
| 高亮开关 | 用 CodeMirror 6 `Compartment` 动态卸载，**不重建编辑器**（保光标与 undo 栈） |
| 初始化顺序 | 编辑器创建**必须先于任何 `await`**；所有 `chrome.*` Promise 一律套超时兜底 |
| 偏好优先级 | 默认值先落同步段，异步读到的历史偏好**覆盖**它（顺序反了默认值会被架空） |

「初始化顺序」与「偏好优先级」两条是真机 P0 缺陷换来的：企业托管 Chrome 下 `chrome.storage` 的 Promise 可能既不 resolve 也不 reject，若 `await` 排在 `createEditor()` 前，界面骨架照常渲染但输入区完全点不动。详见 `docs/05-缺陷/`。

---

## 隐私与安全

本项目把「不联网」当作可验证的硬约束，而不是一句口号：

- manifest 权限白名单**只有 `storage` 与 `sidePanel`**，无 `host_permissions`，无 `tabs` / `activeTab` / `scripting` / `cookies` / `webRequest`
  - `sidePanel` 是**非host 权限**。Chrome 官方明示侧边栏无需 host 权限即可展示 UI，
    它不授予任何读取页面数据的能力
- 侧边栏的工作区随文档保留。`chrome.storage.local` 只写界面偏好，`chrome.storage.session` 用于侧边栏至标签页的一次性交接，读后尝试清除。
- 独立标签页使用浏览器的 `sessionStorage` 保存当前输入和工作区状态，以支持刷新恢复。该存储按浏览器页面会话管理。详见 [MDN sessionStorage 文档](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)。
- `npm run check:privacy` 静态审查源码与产物：无 `fetch` / `XMLHttpRequest` / `sendBeacon`、无外部 CDN 引用、无 `chrome.tabs.create`
- 构建时关闭 Vite 的 modulepreload polyfill（其内部含 `fetch`），确保产物里不存在任何网络代码路径

**AC-37（真机零网络请求）已于 v1.2.0 实测结清**：真机加载产物后观测到外部请求 0 个、
`fetch` / `XMLHttpRequest` 调用 0 次（字体走本地 woff2，不触网）。

---

## 文档索引

全过程文档已按需求全流程阶段归档在 `docs/`（详见 `docs/README.md`）：

| 目录 | 内容 |
|---|---|
| `docs/01-需求/` | `需求规格.md`（要什么）、`PRD.md` **v1.17**（做成什么样算对，§8 含 AC-01~205，唯一正本；v1.5.1 见 §6 FR-R / §8.13，v1.6.0 见 §6 FR-S / §8.14，v1.7.0 见 §6 FR-T / §8.15，v1.7.1 见 §6 FR-U / §8.16，v1.7.2 见 §6 FR-U9 / §8.17，v1.8.0 见 §6 FR-V / §8.18，v1.8.1 见 §6 FR-W / §8.19，v1.9.0 见 §6 FR-X / §8.20，v1.10.0 见 §6 FR-Y / §8.21，v1.11.0 见 §6 FR-Z / §8.22） |
| `docs/02-评审/` | `技术评审报告.md` v1.0（代码怎么写：架构、IR、目录分层、任务拆分） |
| `docs/03-研发/` | `研发任务清单.md`、`spike-记录.md`、各版交付/发布说明；**现行：`v1.11.0-交付说明.md`** + **`v1.8-UI设计规范.md`**（版本存档：v1.1 ~ v1.10.0）；**`v1.5.1-v1.6.0-迭代交付总览.md`**（两版合并台账：N/E 清单逐条去向、门禁/产物/commit/tag 对照）；各版变更条目已并入 PRD v1.17 正文与本文档版本表 |
| `docs/04-验收/` | `PRD-8-验收标准.md`（v1.0 基线 AC-01~52，历史存档；现行 **AC-01~205** 见 PRD §8）、`验收结论报告.md`、**`v1.8.x-验收清单.md`**（P0/回归/视觉/门禁/产物/文档逐项勾选），[v1.8.3 实际扩展验收](docs/04-验收/v1.8.3-实际扩展验收.md) |
| `docs/05-缺陷/` | `缺陷7-UI初始化被storage阻塞.md`（真机 P0；v1.5.1 在放大页入口发现同类复发 N11）、`2026-11-30-v1.8.1-输入面板缺陷修复.md`（空态 P0 + 8 项）、`2026-11-30-v1.8.2-下载图标基础样式修复.md`（`.ico` 基类 + 官方图标） |
| `docs/06-迭代/` | `v1.1-迭代提案.md`、`v1.1-需求变更清单.md` v4、`PRD-v1.3` / `PRD-v1.5` / `PRD-v1.6-变更条目.md`（均已合并存档）、`v1.3-承载形态调研与优化建议.md` 与 `v1.3-研发方案与改动清单.md`（已实施存档）、**`2026-11-02-项目全面梳理与优化建议.md`**（v1.5.0 全量采纳 + 2026-11-10 四象限复核，落地 v1.5.1 / v1.6.0，决策依据存档）、**`v1.8.x-视觉与修复系列总览.md`**（v1.8.0–v1.8.3 系列台账） |

---

## v1.3.1 审查缺陷修复（2026-10-20）

已修复非法数字输出、Python 字符串转义、严格语法边界、类型覆盖与目标格式、过期结果导出、完整处理预算、会话交接及工作区状态等问题。三个功能 tab 按 FR-L4 分别保留输入、来源锁定和类型覆盖。独立标签页的刷新恢复范围见上文隐私说明。

验证：287 个测试通过；54 个**当前引擎输出**通过目标语言解析及黄金样本语义比对；构建与隐私静态检查通过。类型、顺序和值均参与黄金样本比较，不改写期望文件。

详见 [缺陷修复记录](docs/05-缺陷/2026-10-19-审查缺陷修复记录.md) 与 [前端验证报告](docs/test-report/2026-10-19_12-16_audit-fixes_frontend_report.md)。`dist/` 与 package/manifest 已同步为 v1.3.1。安装包与校验文件见 [Release v1.3.1](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.3.1)，发布详情见 [v1.3.1 发布说明](docs/03-研发/v1.3.1-发布说明.md)。

---

## 版本与当前状态

> v1.8.0 至 v1.8.3 的系列台账见 [`v1.8.x 总览`](docs/06-迭代/v1.8.x-视觉与修复系列总览.md)，逐项校验见 [`v1.8.x 验收清单`](docs/04-验收/v1.8.x-验收清单.md)。

| 版本 | 日期 | 要点 | 门禁 |
|---|---|---|---|
| **v1.11.0** | **2026-12-07** | **对齐对比与真正最小化**：按内容对齐的行级 diff、下一/上一差异与统一视图、独立「最小化」输出、超限截断提示；PRD 升 v1.17（FR-Z1～Z5 / AC-200～205） | **467 测试 / 83 项交叉 / 浏览器 110/110**；见[交付说明](docs/03-研发/v1.11.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.11.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.10.0** | **2026-12-07** | **结构定位与本地数据流**：路径父子/同级/同名键导航与复制值（独立导航行）、可见文件导入、会话片段命名过滤、方言边界与日志候选正确性修复；PRD 升 v1.16（FR-Y1～Y9 / AC-188～199） | **451 测试 / 83 项交叉 / 浏览器 107/107**；见[交付说明](docs/03-研发/v1.10.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.10.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.9.0** | **2026-12-07** | **一致性与可发现性**：统一动作注册表与 `Alt+K` 区域命令帮助、迟到交接版本保护、自动重算入口收口、完整错误详情与可见文件入口、独立页宽屏左右分栏；PRD 升 v1.15（FR-X1～X10 / AC-172～187） | **442 测试 / 83 项交叉 / 浏览器 106/106**；见[交付说明](docs/03-研发/v1.9.0-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.9.0) · [整体迭代计划](docs/06-迭代/v1.9-v1.11-整体版本迭代任务.md) |
| **v1.8.3** | **2026-12-04** | 修复 Alt 同级折叠和展开，保留大文本折叠与高亮提示，修复转义输出折叠槽残留、格式化输出提示、压缩文案及对比焦点 | **426 测试 / 83 项交叉 / 浏览器 101/101**，另完成实际扩展验收。[交付说明](docs/03-研发/v1.8.3-交付说明.md) · [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.3) |
| **v1.8.2** | **2026-11-30** | **下载图标与 `.ico` 基础样式修复**：v1.8.0 漏掉 `.ico` 的 `fill:none + stroke:currentColor`，所有线性图标被默认 fill 填成实心；恢复基类，下载改用 DSH 官方实心图标 `ic_ds_download_outline_16`（托盘 + 下箭头）。PRD 不变（纯视觉） | **418 测试 / 83 项交叉 + 真机 101/101**；交付说明 `docs/03-研发/v1.8.2-交付说明.md`；缺陷记录 `docs/05-缺陷/2026-11-30-v1.8.2-下载图标基础样式修复.md`；tag `v1.8.2` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.2) |
| **v1.8.1** | **2026-11-30** | **空态输入 P0 修复**：恢复 `.emptyhints` 的 `pointer-events:none`（v1.8.0 重写丢失，导致三 tab 空态无法点击/键入/粘贴/拖文件）；补空输入全局粘贴、首次点击收起提示；修复窄视口对比浮层（单栏）、转义空态文案、风格 chip、锁定「自动识别」徽章、状态 title、宽度引导文案；PRD 升 v1.14（FR-W1～W6 / AC-167～171） | **417 测试 / 83 项交叉 + 真机 100/100**；缺陷记录 `docs/05-缺陷/2026-11-30-v1.8.1-输入面板缺陷修复.md`；交付说明 `docs/03-研发/v1.8.1-交付说明.md`；tag `v1.8.1` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.1) |
| **v1.8.0** | **2026-11-27** | **DSH「中性精修」视觉重构**：单一令牌层 + 0.5px 发丝线 + 反色主按钮；侧边栏模式 chip + 更多菜单；CM6 语法高亮改 CSS 变量 `HighlightStyle`（移除 `oneDark`）；空态/报错/类型面板/对比浮层令牌化；PRD 升 v1.13（FR-V1～V5 / AC-164～166）；新增视觉规范 `v1.8-UI设计规范.md`、9 张真机截图 | **416 测试 / 83 项交叉 + 真机 95/95**（产物 515.63 kB / gzip 171.75 kB）；交付说明 `docs/03-研发/v1.8.0-交付说明.md`；tag `v1.8.0` / [Release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.8.0) |
| **v1.7.2** | **2026-11-17** | **维护批次**：`@codemirror/*` 补丁升级（view 6.43.15 / state 6.7.6 / language 6.13.1 / autocomplete 6.20.4）；修复切 tab 后首次 `Ctrl+F` 失效（根因是焦点留在 tab 按钮，全局键位兜底接管）；新增 `THIRD-PARTY-NOTICES.md` 与 `check:notices` 门禁；PRD 升 v1.12（FR-U9 / AC-163） | **412 测试 / 83 项交叉 + 真机 94/94**（产物 509.92 kB / gzip 170.31 kB）；交付说明 `docs/03-研发/v1.7.2-交付说明.md`；本次仅提交推送，未打 tag / 未发布 Release |
| v1.0.0 | 2026-09-21 | M0~M3 四个里程碑、28 个子任务全部完成 | 141 测试 / 40 样本，AC 51/52 |
| v1.1.0 | 2026-09-22 | 三 tab 重构、目标格式解耦（4×3）、Java 转义输出、日志前缀、尾部残留报错 | 187 测试 / 54 样本 |
| v1.1.1 | 2026-09-22 | 转义方向可见化 + 外层引号自动剥离；格式化/转换 tab 零改动 | 197 测试 / 54 样本 |
| v1.2.0 | 2026-09-23 | UI 全量重构（工业仪表面板）+ 自绘下拉 + 字体本地内嵌；业务逻辑零改动 | 197 测试 / 54 样本 |
| **v1.3.0** | **2026-10-08** | **承载形态重构：popup →侧边栏 + 独立标签页**；布局响应化（320px 可用）；新增 service worker；单模板替代两份重复 HTML；死代码剔除；splitter 加固；发布前按真机反馈修「侧边栏不关」并加宽度引导条 | **232 测试 / 54 样本**（commit `695bb65` / tag `v1.3.0`） |
| **v1.3.1** | **2026-10-20** | **审查缺陷修复 D01–D17**：解析与转义、公共类型覆盖、独立工作区、会话交接、错误恢复、大文本与键盘操作；发布门禁改为校验当前输出 | **287 测试 / 54 当前样本输出** |
| **v1.4.0** | **2026-10-26** | **格式化 tab 元素路径定位**（FR-P1～P11 / AC-89～104） | **341 测试 / 54 样本**（commit `b52bb26` / tag `v1.4.0`） |
| **v1.5.0** | **2026-11-03** | **全面优化**：梳理报告 D1～D27 全量落地（Map 回退明示、CM6 白名单扩展+全量令牌化 543→473KB、主题跟随系统、容错一键出口、转换 tab 压缩/美化与类型面板、路径开放到转换 tab、空态示例、清空/拖文件/内存片段/对比、全局快捷键、T2 提至 1M、Java 目标与转义链路进交叉校验）；`verify:ui` 升级为改 UI 必跑第二门禁 | **362 测试 / 67+16 样本 + 真机 60 项**（commit `e7c81d1` / tag `v1.5.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.5.0)） |
| **v1.5.1** | **2026-11-10** | **缺陷修复版**：N11 放大页入口 await 顺序、N01 超大文本闸门统一、N02/N03 macOS 键位与浏览器保留键、N04 `Tab` 焦点链、N05 `Esc` 二次确认、N06 类型覆盖丢数据；顺手修 N07/N09/N15/N19/N20/N21，补 18 项回归；PRD 升 v1.8（FR-R1～R10 / AC-126～137）；新增 `minimum_chrome_version: 114` | **380 测试 / 83 项交叉 + 真机 66/66**（产物 474.10 kB / gzip 159.94 kB）；交付说明 `docs/03-研发/v1.5.1-交付说明.md`；commit `26748b7` + `1b54f1d` / tag `v1.5.1` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.5.1) |
| **v1.6.0** | **2026-11-10** | **体验与性能批次**：N08 类型面板真降级（搜索/分页/指纹不重建）、N10 严格档修正可见、N13 深色令牌单写 + CM6 底色令牌化、N14 320px 兜底与菜单边界、N16 跨 tab 状态收口、N17 下拉资源释放、E4 恢复编辑器内查找、N12 对比上限、N18 路径口径说明；PRD 升 v1.9（FR-S1～S9 / AC-138～147） | **392 测试 / 83 项交叉 + 真机 75/75**（产物 501.19 kB / gzip 169.05 kB）；交付说明 `docs/03-研发/v1.6.0-交付说明.md`；commit `7ee46d7` + `806aa25` / tag `v1.6.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.6.0)；两版合并台账 `docs/03-研发/v1.5.1-v1.6.0-迭代交付总览.md` |
| **v1.7.1** | **2026-11-17** | **缺陷修复批次**：放大页刷新快照持续同步（D23 修正）、继承转义 tab 语言档一致（AC-150 补全）、判定条 LED 保留；错误态输出高亮用 `lastGoodLang`、T2 路径闸门前移、偏好未变不重复转换；清理死代码与重复定义，修复 3 条假绿测试并补 3 项回归（407→410）；gen_samples 防覆盖、隐私门禁产物侧扫网络 API、依赖去重、PRD 折叠键位与全文档口径纠错；PRD 升 v1.11（FR-U1～U8 / AC-157～162） | **410 测试 / 83 项交叉 + 真机 91/91**；交付说明 `docs/03-研发/v1.7.1-交付说明.md`；tag `v1.7.1` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.7.1)（id `448291440`） |
| **v1.7.0** | **2026-11-13** | **编辑器节点折叠批次**：FR-T 输入/输出区结构化折叠（折叠槽箭头走铭牌令牌、`[+]` 文本占位符、`Alt+Click` 手风琴折全部同级、`foldKeymap` 快捷键、折叠态零记忆零落盘）、转义 tab 纯文本无折叠点（AC-150）、切 tab 输入区语言档切换；**有意反转 v1.5 白名单「不装 foldGutter」决策**（同 v1.6 恢复 search 模式）；排查并记录切 tab 后首次 `Ctrl+F` 需敲键激活的已知限制；PRD 升 v1.10（FR-T1～T8 / AC-148～156） | **407 测试 / 83 项交叉 + 真机 91/91**（产物 508.28 kB / gzip 171.32 kB）；交付说明 `docs/03-研发/v1.7.0-交付说明.md`；tag `v1.7.0` / [release](https://github.com/canyuexiyang/json-dialect/releases/tag/v1.7.0)（id `444066970`） |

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

### 已知遗留（均为人工事项，无法自动化）

| # | 事项 | 说明 |
|---|---|---|
| 1 | **跨标签页存活（AC-82）** | **本次需求的根本目标**。切到 B 标签页再切回 A，确认输入内容与 tab 状态完好 |
| 2 | 扩展更新后 worker 是否仍生效 | MV3 worker 约 30s 回收；重载扩展后确认 `setPanelBehavior` 仍生效。**若点图标没反应**，查 `chrome://extensions` 的「检查视图：service worker」 |
| 3 | 侧边栏三档宽度的观感与中文混排 | 人工目测 |
| 4 | Spike S-2 真机 CSP 确认 | CodeMirror 6 在 MV3 CSP 下的实机表现；jsdom 不执行 CSP，属纯盲区 |
| 5 | 深色模式观感目测（v1.5 新增） | `oneDark` 与令牌样式的叠加观感；**computed style 已由 v1.6 `verify:ui` 四条深色断言覆盖**，剩下的只是主观观感 |

> ✅ **AC-81（点图标展开侧边栏）已真机确认**：v1.3.0 产物实测可展开。

> AC-37（真机零网络）已随 v1.2.0 结清并在 v1.3.0 **复验通过**（引入 sidePanel 与 service worker 后仍为零外部请求）。
>
> **删popup 的副作用**：主发现路径从「点图标即用」变成「点图标展开侧边栏」。
> 对不了解侧边栏的用户发现成本上升，README 与商店描述已强化入口说明。

---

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

构建产物包含的第三方组件均为 MIT，完整清单、版本与版权声明见
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)（由 `npm run notices` 生成，
`npm run check:notices` 门禁校验其与生产依赖树一致）。
