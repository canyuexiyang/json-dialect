/**
 * 单一 DOM 模板（v1.3 起）
 *
 * 三形态共用一份模板，形态差异只由 class 与「放大按钮 / 更多菜单」承担。
 *
 * v1.8.0 / 视觉基线：DSH「中性精修」
 *   - 旧 class / id 全部保留（测试、真机脚本与控制器契约依赖它们）；
 *   - 新增的是表现层节点（品牌块、tab 图标、模式 chip、更多菜单、空态引导），
 *     不改变任何业务语义；
 *   - 所有新增节点都通过 qOpt 读取，老测试挂载的精简 DOM 仍可运行。
 *
 * 承载形态：侧边栏 / 独立标签页
 */
import type { DomRefs } from './controller.js';
import { VISIBLE_ESCAPE_STYLES, ESCAPE_LABEL } from '../core/escapeText.js';

export type SurfaceKind = 'panel' | 'tab';

/* ---- 内联图标（16 viewBox / 1.5 细线 / currentColor，不引第三方） -------- */
const ICON = {
  braces:
    '<path d="M6 2.5h-.8c-.9 0-1.4.6-1.4 1.5v2c0 .8-.5 1.3-1.3 1.5.8.2 1.3.7 1.3 1.5v2c0 .9.5 1.5 1.4 1.5H6"/><path d="M10 2.5h.8c.9 0 1.4.6 1.4 1.5v2c0 .8.5 1.3 1.3 1.5-.8.2-1.3.7-1.3 1.5v2c0 .9-.5 1.5-1.4 1.5H10"/>',
  format: '<path d="M3 5h10"/><path d="M3 8h7"/><path d="M3 11h9"/>',
  escape: '<path d="M6 4.5 2.5 8 6 11.5"/><path d="M10 4.5 13.5 8 10 11.5"/>',
  convert:
    '<path d="M2.5 5.5h10"/><path d="m10 3 2.5 2.5L10 8"/><path d="M13.5 10.5h-10"/><path d="M6 8 3.5 10.5 6 13"/>',
  expand:
    '<path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 8.5 7.5"/><path d="M6.5 13.5h-4v-4"/><path d="M2.5 13.5l5-5"/>',
  cmd: '<rect x="2.5" y="3.5" width="11" height="9" rx="1.4"/><path d="M5 6.5h5"/><path d="M5 9h3"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/>',
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.2v3.2"/><path d="M8 5.3h.01"/>',
  copy: '<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.2"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  /* DSH 官方 ic_ds_download_outline_16：实心托盘 + 向下箭头，不使用线性倒三角 */
  download:
    '<path d="M15.3695 11.411L15.1234 12.8866C14.8869 14.3042 13.6603 15.3436 12.223 15.3436H3.77673C2.33958 15.3434 1.1128 14.3042 0.876343 12.8866L0.630249 11.411L2.05408 11.1747L2.29919 12.6493C2.41973 13.3713 3.04475 13.9001 3.77673 13.9003H12.223C12.9551 13.9002 13.58 13.3713 13.7006 12.6493L13.9457 11.1747L15.3695 11.411ZM8.72205 8.994C8.77717 8.93934 8.83792 8.88106 8.90271 8.81627L12.4828 5.23424L13.5043 6.25572L9.92224 9.8358C9.6395 10.1185 9.38763 10.3732 9.15857 10.5575C8.91892 10.7503 8.63953 10.9224 8.2865 10.9784C8.09711 11.0083 7.90363 11.0083 7.71423 10.9784C7.36106 10.9224 7.0809 10.7503 6.84119 10.5575C6.61215 10.3732 6.36022 10.1185 6.07751 9.8358L2.49646 6.25572L3.51697 5.23424L7.09705 8.81627C7.16219 8.88142 7.22331 8.94006 7.27869 8.99498V1.3065H8.72205V8.994Z"/>',
  alert: '<path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3"/><path d="M8 11.4h.01"/>',
  shield:
    '<path d="M8 2.5 13 4.5v3.4c0 2.7-2 4.7-5 5.6-3-.9-5-2.9-5-5.6V4.5z"/><path d="M6 8l1.5 1.5L10.5 6"/>',
};

function ico(name: keyof typeof ICON, cls = 'ico'): string {
  return `<svg class="${cls}" viewBox="0 0 16 16" aria-hidden="true">${ICON[name]}</svg>`;
}

/** 共用骨架。放大按钮只在 panel 形态出现（tab 形态已在整页，无需再放大）。 */
const TEMPLATE = `
<div class="topbar">
  <div class="brand">
    <span class="brand__badge" aria-hidden="true">${ico('braces')}</span>
    <div class="brand__text">
      <h1 class="brand__mark" id="appTitle">JSON Dialect</h1>
      <span class="brand__sub">JSON · PYTHON · JAVA · MAP</span>
    </div>
  </div>

  <nav class="tabbar" role="tablist" aria-label="功能">
    <button class="tab tab--on" id="tabFormat" role="tab" type="button" data-tab="format" aria-selected="true" aria-controls="paneIn paneOut">
      ${ico('format', 'ico tab__ico')}<span class="tab__label">格式化</span>
    </button>
    <button class="tab" id="tabEscape" role="tab" type="button" data-tab="escape" aria-selected="false" aria-controls="paneIn paneOut">
      ${ico('escape', 'ico tab__ico')}<span class="tab__label">转义</span>
    </button>
    <button class="tab" id="tabConvert" role="tab" type="button" data-tab="convert" aria-selected="false" aria-controls="paneIn paneOut">
      ${ico('convert', 'ico tab__ico')}<span class="tab__label">转换</span>
    </button>
  </nav>

  <span class="topbar__spacer"></span>
  <span class="local-pill"><i aria-hidden="true"></i>本地处理</span>
  <button id="btnCommands" class="btn btn--ghost btn--icon" type="button" aria-label="命令与快捷键" title="命令与快捷键（Alt+K）">${ico('cmd')}</button>
  __LAYOUT__
  __ENLARGE__
</div>

__WIDTH_HINT__

<!-- ① 判定条：来源 ▸ 目标（FR-B9/B10 / FR-A17） -->
<header class="detectbar">
  <span class="detectbar__label" id="fmtLabel">
    <span class="detectbar__led" aria-hidden="true"></span>
    <span class="detectbar__text">标准 JSON</span>
  </span>
  <span class="badge" id="lockBadge" hidden>手动锁定</span>
  <!-- v1.5 / D1：格式化 tab 下 Map 来源无对应目标，回退 Python 输出 ——
       这个只读标签把语言变化明示出来，兑现「绝不静默改格式」 -->
  <span class="badge badge--kind" id="sameTargetLabel" hidden title="Map.toString() 不作为输出目标（有损），已按 Python 字面量输出">→ Python 字面量</span>

  <select id="fmtSelect" aria-label="来源格式" data-empty-label="自动识别">
    <option value="json">标准 JSON</option>
    <option value="python">Python 字面量</option>
    <option value="java">Java 转义字符串</option>
    <option value="map">Map.toString()</option>
  </select>

  <button id="resetAuto" class="btn btn--ghost btn--xs" hidden>重置为自动</button>

  <span class="detectbar__arrow" aria-hidden="true">
    <svg class="ico" viewBox="0 0 18 12" aria-hidden="true">
      <path d="M1 6h14" />
      <path d="M11.5 2.5 15.5 6l-4 3.5" />
    </svg>
  </span>

  <select id="targetSelect" aria-label="目标格式">
    <option value="auto">自动</option>
    <option value="json">标准 JSON</option>
    <option value="python">Python 字面量</option>
    <option value="java">Java 转义字符串</option>
  </select>

  <!-- v1.8：格式化 tab 的输出方言提示；Map 回退时显示 → Python 字面量 -->
  <span class="target-hint" id="targetHint" hidden>输出 · 标准 JSON</span>

  <!-- v1.5 / D3：转义风格；JSON 与 Java 的字符串转义表逐字符等价，合并为一个选项 -->
  <select id="escapeStyleSelect" aria-label="转义风格" hidden>
    ${VISIBLE_ESCAPE_STYLES.map(style => '<option value="' + style + '">' + ESCAPE_LABEL[style] + '</option>').join('')}
  </select>

  <!-- FR-I5：方向是显式的二选一，常驻可见 -->
  <div id="escapeDirSeg" class="seg" role="group" aria-label="转义方向" hidden>
    <button class="seg__btn" id="escapeDirDecode" type="button" data-dir="decode" aria-pressed="false">去除转义</button>
    <button class="seg__btn seg__btn--on" id="escapeDirEncode" type="button" data-dir="encode" aria-pressed="true">增加转义</button>
  </div>

  <label class="wrapq" id="wrapQuotesWrap" hidden>
    <input type="checkbox" id="wrapQuotes" />
    <span>包裹外层引号</span>
  </label>

  <label class="wrapq" hidden><input id="stripQuotes" type="checkbox" checked>去除外层引号</label>
  <label class="wrapq" hidden><input id="strictJson" type="checkbox">严格 JSON 解码</label>
  <span class="detectbar__spacer"></span>
  <span class="badge badge--plain auto-badge" id="autoBadge">自动识别</span>
</header>

<!-- ①b 路径条（v1.4 / FR-P9）：只在格式化 / 转换 tab 出现 -->
<div id="pathBar" class="pathbar" hidden tabindex="0" role="group" aria-label="当前元素路径，回车复制">
  <span class="pathbar__label">路径</span>
  <code class="pathbar__path pathbar__path--empty" id="pathText" role="status" aria-live="polite">点选 JSON 中的键或值</code>
  <span class="badge badge--kind" id="pathKind" hidden></span>
  <button id="pathCopy" class="btn btn--ghost btn--xs pathbar__copy" type="button" disabled>复制路径</button>
</div>

<!-- ①c 路径导航行（v1.10 / FR-Y1～Y3）：仅在选中有效节点时出现，独占一行不挤占路径文本 -->
<div id="pathNav" class="pathnav" role="group" aria-label="结构导航">
  <span class="pathnav__label">导航</span>
  <button id="pathParent" class="btn btn--ghost btn--xs pathbar__nav" type="button" title="前往父节点" aria-label="前往父节点" disabled>↑ 父</button>
  <button id="pathPrev" class="btn btn--ghost btn--xs pathbar__nav" type="button" title="上一个同级" aria-label="上一个同级" disabled>← 上一个</button>
  <button id="pathNext" class="btn btn--ghost btn--xs pathbar__nav" type="button" title="下一个同级" aria-label="下一个同级" disabled>下一个 →</button>
  <button id="pathFindKey" class="btn btn--ghost btn--xs pathbar__nav" type="button" title="查找下一处相同键" aria-label="查找下一处相同键" disabled>同名</button>
  <button id="pathCopyValue" class="btn btn--ghost btn--xs pathbar__nav" type="button" title="复制当前值" aria-label="复制当前值" disabled>复制值</button>
</div>

<div class="workspace-panes">
<!-- ② 输入区（可编辑） -->
<section class="pane pane--in" id="paneIn" role="tabpanel" aria-label="输入">
  <div class="pane__head">
    <span class="pane__title" id="inputTitle">输入</span>
    <span class="pane__kicker">EDIT</span>
    <span class="stats" id="statsIn">行 1 · 字符 0</span>
    <button id="btnOpenFile" class="btn btn--ghost btn--xs pane__open" type="button" title="打开本地文件，选择多份可批量处理" aria-label="打开本地文件">打开文件</button>
    <input id="fileInput" type="file" multiple hidden aria-hidden="true" />
    <button id="btnClear" class="btn btn--ghost btn--xs pane__clear" type="button" title="清空输入" aria-label="清空输入">清空</button>
  </div>
  <div id="editorIn" class="editor"></div>
  <!-- v1.5 / D12：空态一键示例 —— 点击直接灌进输入区（示例属界面文案，不落盘） -->
  <div id="emptyHints" class="emptyhints" hidden>
    <span class="emptyhints__badge" aria-hidden="true">${ico('braces')}</span>
    <span class="emptyhints__title">粘贴内容，自动识别方言</span>
    <span class="emptyhints__text">也可以拖入本地文件，或选择示例试用</span>
    <div class="emptyhints__btns">
      <button class="btn btn--sm" type="button" data-example="json" title="载入 JSON 示例">JSON</button>
      <button class="btn btn--sm" type="button" data-example="python" title="载入 Python 字面量示例">Python</button>
      <button class="btn btn--sm" type="button" data-example="java" title="载入 Java 转义字符串示例">Java</button>
      <button class="btn btn--sm" type="button" data-example="map" title="载入 Map.toString() 示例">Map</button>
      <button class="btn btn--sm" type="button" data-action="steps">试试多步转义</button>
      <button class="btn btn--sm" type="button" data-example="library">示例库…</button>
    </div>
    <span class="emptyhints__kbd"><kbd class="kbd">Ctrl / ⌘ V</kbd> 直接粘贴 · 内容不离开本机</span>
  </div>
  <div id="fixbar" class="fixbar" hidden></div>
</section>

<!-- ③ 分隔条（FR-F8） -->
<div id="splitter" class="splitter" role="separator" aria-orientation="horizontal" tabindex="0"
     aria-label="拖动调整输入与输出的高度，方向键微调"></div>

<!-- ④ 输出区（只读） -->
<section class="pane pane--out" id="paneOut" role="tabpanel" aria-label="输出">
  <div class="pane__head">
    <span class="pane__title" id="outputTitle">输出</span>
    <span class="pane__kicker">READ ONLY</span>
    <span class="stats" id="statsOut">行 1 · 字符 0</span>
    <span class="badge badge--stale" id="staleBadge" hidden>已过期</span>
    <button id="btnFocusOut" class="btn btn--ghost btn--xs" type="button" title="聚焦输出区（Alt+O）" hidden>聚焦输出</button>
    <button class="btn btn--ghost btn--xs" id="btnReuse" data-action="reuse" type="button" disabled title="替换当前输入，可撤销">结果转输入</button>
  </div>
  <div id="editorOut" class="editor editor--out"></div>
  <div id="emptyOut" class="empty-out" hidden>转换结果会实时出现在这里</div>
  <div id="typePanel" class="typepanel" hidden></div>
</section>

</div>
<!-- ⑤ 底部操作栏（FR-F5） -->
<footer class="toolbar">
  <span class="status">
    <span class="status__led" id="statusLed" aria-hidden="true"></span>
    <span id="statusMsg" class="statusmsg" aria-live="polite" role="status"></span>
  </span>
  <span class="status__meta" id="statusMeta">容错 · 美化 · 2 空格</span>
  <button class="status__modes" id="modeChip" type="button" aria-expanded="false" title="切换解析档位 / 缩进">容错 · 美化</button>
  <div class="toolbar__actions">
    <button id="btnConvert" class="btn">转换</button>
    <button id="btnFormat" class="btn btn--ghost mode-btn" data-short="容错">档位：容错</button>
    <button id="btnCompact" class="btn btn--ghost mode-btn" data-short="美化">缩进：美化</button>
    <button id="btnMinify" class="btn btn--ghost mode-btn" type="button" title="真正最小化 JSON 输出（去除逗号/冒号后空格）" aria-pressed="false" hidden>最小化</button>
    <button id="btnSnippet" class="btn btn--ghost" title="把当前输入存为片段（仅本次会话内存）">存为片段</button>
    <button id="btnExplorer" class="btn btn--ghost" data-action="explore" type="button">结构查询</button>
    <button id="btnSteps" class="btn btn--ghost" data-action="steps" type="button" hidden>多步转义</button>
    <button id="btnBatch" class="btn btn--ghost" data-action="batch" type="button">批量处理</button>
    <button id="btnRedact" class="btn btn--ghost" data-action="redact" type="button">脱敏预览</button>
    <button id="btnIndependent" class="btn btn--ghost" data-action="independent" type="button">双文本对比</button>
    <button id="btnCharacters" class="btn btn--ghost" data-action="characters" type="button">字符检查</button>
    <button id="btnExamples" class="btn btn--ghost" data-action="examples" type="button">示例库</button>
    <button id="btnSaveInput" class="btn btn--ghost" data-action="saveInput" type="button">下载输入原文</button>
    <button id="btnCompare" class="btn btn--ghost" title="并排对比输入与输出">对比</button>
    <span class="toolbar__sep" aria-hidden="true"></span>
    <button id="btnErrorDetail" class="btn btn--ghost btn--xs" type="button" title="查看完整错误" aria-label="查看完整错误" hidden>错误详情</button>
    <button id="btnCopy" class="btn btn--primary">
      ${ico('copy')}
      <span class="btn__label" id="copyLabel">复制</span>
    </button>
    <button id="btnDownload" class="btn" title="下载 .json" aria-label="下载 .json">
      ${ico('download', 'ico ico--fill')}
      <span class="btn__label" id="downloadLabel">下载 .json</span>
    </button>
    __MORE__
  </div>
  <div id="moreMenu" class="menu more-menu" role="menu" hidden></div>
</footer>
`;

/** 独立页宽屏左右分栏切换（tab 形态专属；侧边栏保持上下分区） */
const LAYOUT_BLOCK = `
<button id="btnWide" class="btn btn--ghost btn--xs" type="button" aria-pressed="false"
        title="切换左右并排 / 上下分区" aria-label="切换左右并排布局">左右并排</button>`;

const ENLARGE_BLOCK = `
<div class="topbar__tool">
  <button id="enlarge" class="btn btn--ghost enlarge" title="在标签页中打开（可用整屏宽度）" aria-label="在标签页中打开">
    ${ico('expand')}
    <span class="enlarge__label">标签页</span>
  </button>
</div>`;

const MORE_BLOCK = `
<button id="moreActions" class="btn btn--ghost btn--icon more-trigger" type="button" aria-expanded="false" aria-label="更多操作" title="更多操作">
  ${ico('more')}
</button>`;

/**
 * 宽度引导条（v1.3.1）：只在侧边栏形态渲染。
 *
 * Chrome 侧边栏宽度**没有 API** —— 默认约 360px、最小硬底约 320px，
 * 只能用户手动拖边缘，扩展既不能设置也不能让它随窗口自适应。
 * 「默认占 1/3」做不到，那就把限制说清楚，并给出一键升级到整屏的出口。
 */
const WIDTH_HINT_BLOCK = `
<div id="widthHint" class="widthhint" hidden>
  <span class="widthhint__icon" aria-hidden="true">${ico('info')}</span>
  <span class="widthhint__text">拖动边缘调宽，点右上角展开图标打开标签页。</span>
  <button id="widthHintClose" class="widthhint__close" type="button">知道了</button>
</div>`;

/**
 * 挂载骨架并返回 DOM 引用。
 *
 * 必须在任何 await 之前调用 —— 编辑器创建要抢在 storage 之前（坑 9）。
 */
export function mountShell(surface: SurfaceKind): DomRefs {
  const root = document.getElementById('app');
  if (!root) throw new Error('缺少 DOM 节点: #app');

  const appClass = surface === 'panel' ? 'app app--panel' : 'app app--large';
  root.className = `${appClass} is-booting`;
  root.dataset.channel = 'format';
  root.innerHTML = TEMPLATE.replace('__ENLARGE__', surface === 'panel' ? ENLARGE_BLOCK : '')
    .replace('__WIDTH_HINT__', surface === 'panel' ? WIDTH_HINT_BLOCK : '')
    .replace('__LAYOUT__', surface === 'tab' ? LAYOUT_BLOCK : LAYOUT_BLOCK.replace('type="button"', 'type="button" hidden'))
    .replace('__MORE__', MORE_BLOCK);

  const q = <T extends HTMLElement>(id: string): T => {
    const el = root.querySelector(`#${id}`);
    if (!el) throw new Error(`缺少 DOM 节点: #${id}`);
    return el as T;
  };
  const qOpt = <T extends HTMLElement>(id: string): T | undefined =>
    (root.querySelector(`#${id}`) as T | null) ?? undefined;

  return {
    root,
    fmtLabel: q('fmtLabel'),
    lockBadge: q('lockBadge'),
    sameTargetLabel: qOpt('sameTargetLabel'),
    fmtSelect: q<HTMLSelectElement>('fmtSelect'),
    resetAuto: q<HTMLButtonElement>('resetAuto'),
    tabFormat: q<HTMLButtonElement>('tabFormat'),
    tabEscape: q<HTMLButtonElement>('tabEscape'),
    tabConvert: q<HTMLButtonElement>('tabConvert'),
    targetSelect: q<HTMLSelectElement>('targetSelect'),
    escapeStyleSelect: q<HTMLSelectElement>('escapeStyleSelect'),
    escapeDirSeg: q('escapeDirSeg'),
    escapeDirDecode: q<HTMLButtonElement>('escapeDirDecode'),
    escapeDirEncode: q<HTMLButtonElement>('escapeDirEncode'),
    wrapQuotesWrap: qOpt('wrapQuotesWrap'),
    wrapQuotes: qOpt<HTMLInputElement>('wrapQuotes'),
    enlarge: qOpt<HTMLButtonElement>('enlarge'),
    widthHint: qOpt('widthHint'),
    widthHintClose: qOpt<HTMLButtonElement>('widthHintClose'),
    editorIn: q('editorIn'),
    editorOut: q('editorOut'),
    emptyOut: qOpt('emptyOut'),
    emptyHints: qOpt('emptyHints'),
    btnClear: qOpt<HTMLButtonElement>('btnClear'),
    btnOpenFile: qOpt<HTMLButtonElement>('btnOpenFile'),
    fileInput: qOpt<HTMLInputElement>('fileInput'),
    btnCommands: qOpt<HTMLButtonElement>('btnCommands'),
    btnWide: qOpt<HTMLButtonElement>('btnWide'),
    btnErrorDetail: qOpt<HTMLButtonElement>('btnErrorDetail'),
    btnFocusOut: qOpt<HTMLButtonElement>('btnFocusOut'),
    btnSnippet: qOpt<HTMLButtonElement>('btnSnippet'),
    btnCompare: qOpt<HTMLButtonElement>('btnCompare'),
    paneIn: qOpt('paneIn'),
    paneOut: qOpt('paneOut'),
    pathBar: qOpt('pathBar'),
    pathNav: qOpt('pathNav'),
    pathText: qOpt('pathText'),
    pathKind: qOpt('pathKind'),
    pathCopy: qOpt<HTMLButtonElement>('pathCopy'),
    pathParent: qOpt<HTMLButtonElement>('pathParent'),
    pathPrev: qOpt<HTMLButtonElement>('pathPrev'),
    pathNext: qOpt<HTMLButtonElement>('pathNext'),
    pathFindKey: qOpt<HTMLButtonElement>('pathFindKey'),
    pathCopyValue: qOpt<HTMLButtonElement>('pathCopyValue'),
    statsIn: q('statsIn'),
    statsOut: q('statsOut'),
    staleBadge: q('staleBadge'),
    fixbar: q('fixbar'),
    typePanel: q('typePanel'),
    statusLed: q('statusLed'),
    statusMsg: q('statusMsg'),
    statusMeta: qOpt('statusMeta'),
    modeChip: qOpt<HTMLButtonElement>('modeChip'),
    targetHint: qOpt('targetHint'),
    autoBadge: qOpt('autoBadge'),
    downloadLabel: qOpt('downloadLabel'),
    copyLabel: qOpt('copyLabel'),
    btnConvert: q<HTMLButtonElement>('btnConvert'),
    btnFormat: q<HTMLButtonElement>('btnFormat'),
    btnCompact: q<HTMLButtonElement>('btnCompact'),
    btnMinify: qOpt<HTMLButtonElement>('btnMinify'),
    btnCopy: q<HTMLButtonElement>('btnCopy'),
    btnDownload: q<HTMLButtonElement>('btnDownload'),
    splitter: q('splitter'),
  };
}
