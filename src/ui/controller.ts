/**
 * 弹窗与放大页共用的应用控制器
 *
 * 关键约束：
 *  - AC-39：复制/下载内容必须取自 IR 序列化结果（state.output），绝不取编辑器 DOM
 *  - FR-G1：输入变更 200ms 防抖
 *  - FR-G2/G3/G4：三档性能降级
 *  - FR-D4/D5：修正提示条可展开，逐条列出「行号 + 片段 + 动作」
 *  - FR-D7：失败态保留旧输出但置灰 + 禁用复制/下载
 *  - FR-D10：失败且未锁定格式时，给出一键切换建议
 */

import { computeStats, type ConvertResult, type ValueSlot } from '../core/index.js';
import { unwrapString } from '../core/stringSource.js';
import { processText, type TextRequest, type TextResult } from '../core/process.js';
import { startProcessJob } from './processJob.js';
import { openEscapeFlow } from './escapeFlow.js';
import { FORMAT_LABEL, type OutputLang, type SourceFormat, type TargetFormat } from '../core/types.js';
import {
  type EscapeResult,
  ALL_ESCAPE_STYLES,
  ESCAPE_LABEL,
  ESCAPE_DIR_LABEL,
  oppositeDir,
  type EscapeStyle,
  type EscapeDir,
} from '../core/escapeText.js';
import { suggestFormats, type FormatSuggestion } from '../core/suggestFormat.js';
import {
  locate, pathIrFor, supportsPath, parentPath, siblingPath, findNextKey,
  pathHitFor, pathNodeHit, pathsWithKey, resolveSegments, sourceCoordinates, valueTextOf, type PathHit, type PathSegment,
} from '../core/path.js';
import type { Text } from '@codemirror/state';
import type { JVal } from '../core/types.js';
import { COMPARE_OVER_LIMIT, MAX_COMPARE_CHARS } from '../core/diff.js';
import { openIndependentCompare, openQuickCompare, type CompareDialog } from './compare.js';
import { createEditor, type EditorHandle } from './editor.js';
import { copyText } from './clipboard.js';
import { copyStructureValue, openStructureCopy } from './copyDialog.js';
import {
  showStructureExplorer, type StructureDialog, type StructureSource, type StructureGuide,
} from './explorer.js';
import { decodedSource } from './stringExplorer.js';
import { downloadText, downloadLabel } from './download.js';
import { readLocalText } from './localText.js';
import { showCharacterCheck, type CharacterSource } from './characterCheck.js';
import { openInputFiles } from './inputFiles.js';
import type { RefreshSnapshot } from './stateValidation.js';
import { loadPrefs, savePrefs, writeSession, discardSession, waitForReceiver, type WorkspaceState } from './sessionState.js';
import { closeSidePanel } from './sidePanel.js';
import { createTypePanel, isOverrideType, type OverrideType } from './typeWidgets.js';
import { decorateSelect, bindHiddenClose, closeOpenSelect, type SelectHandle } from './select.js';
import { activeMenuTrigger, setupMoreMenu } from './moreMenu.js';
import { ActionRegistry, regionOf, type ActionRegion } from './actions.js';
import { openBatch } from './batch.js';
import { showBatchExplorer } from './batchExplorer.js';
import { showRedaction, type RedactionSource } from './redaction.js';
import { openExamples } from './examples.js';
import { quickExamples } from './sampleData.js';
import { Snippets } from './snippets.js';
import { containDialogFocus, createDialog, type ToolDialog } from './dialogs.js';
import { bindFixbar, renderFixbar, showReview } from './review.js';
import { openCommandHelp } from './commandHelp.js';

export interface DomRefs {
  fmtLabel: HTMLElement;
  lockBadge: HTMLElement;
  /** v1.5 / D1：格式化 tab 下 Map 来源回退 Python 的明示标签 */
  sameTargetLabel?: HTMLElement;
  fmtSelect: HTMLSelectElement;
  resetAuto: HTMLButtonElement;
  enlarge?: HTMLButtonElement;
  /** 应用根节点（v1.2：通道导轨随 tab 换色） */
  root?: HTMLElement;
  /** 状态灯（v1.2） */
  statusLed?: HTMLElement;
  /** v1.8：宽屏状态行的模式说明（容错 · 美化 · 2 空格） */
  statusMeta?: HTMLElement;
  /** v1.8：侧边栏状态行的模式 chip（点开更多菜单） */
  modeChip?: HTMLButtonElement;
  /** v1.8：格式化 tab 的「输出 · 标准 JSON」提示 */
  targetHint?: HTMLElement;
  /** v1.8.1：手动锁定来源后隐藏「自动识别」徽章，避免两个状态并存 */
  autoBadge?: HTMLElement;
  /** v1.8：下载按钮内的文字节点（保留图标，不再被 textContent 清掉） */
  downloadLabel?: HTMLElement;
  /** v1.8：复制按钮内的文字节点（保留图标） */
  copyLabel?: HTMLElement;
  /** tab 条（FR-L1）：可选 —— 老测试挂载的无 tab DOM 也能跑 */
  tabFormat?: HTMLButtonElement;
  tabEscape?: HTMLButtonElement;
  tabConvert?: HTMLButtonElement;
  /** 目标格式选择器（FR-A17 / O-6） */
  targetSelect?: HTMLSelectElement;
  /** 转义风格选择器（FR-I2）—— 只在转义 tab 显示 */
  escapeStyleSelect?: HTMLSelectElement;
  /** 转义方向二选一（FR-I5）—— 只在转义 tab 显示，常驻可见 */
  escapeDirSeg?: HTMLElement;
  escapeDirDecode?: HTMLButtonElement;
  escapeDirEncode?: HTMLButtonElement;
  /** v1.5 / D3：encode 时给结果包裹外层引号（转义 tab） */
  wrapQuotesWrap?: HTMLElement;
  wrapQuotes?: HTMLInputElement;
  editorIn: HTMLElement;
  editorOut: HTMLElement;
  /** v1.8：输出区的空态说明（仅空输入时显示） */
  emptyOut?: HTMLElement;
  /** v1.5 / D12：空态一键示例 */
  emptyHints?: HTMLElement;
  /** v1.5 / D26：清空输入 */
  btnClear?: HTMLButtonElement;
  /** v1.9 / X-6：可见的本地文件选择入口 */
  btnOpenFile?: HTMLButtonElement;
  fileInput?: HTMLInputElement;
  /** v1.9 / X-4：命令与快捷键帮助入口 */
  btnCommands?: HTMLButtonElement;
  /** v1.9 / X-8：宽屏左右分栏切换（独立页） */
  btnWide?: HTMLButtonElement;
  /** v1.9 / X-5：完整错误详情入口 */
  btnErrorDetail?: HTMLButtonElement;
  /** v1.9 / X-8：宽屏输出区聚焦 */
  btnFocusOut?: HTMLButtonElement;
  /** v1.5 / D26：存为片段（仅内存） */
  btnSnippet?: HTMLButtonElement;
  /** v1.5 / D26：并排对比输入与输出 */
  btnCompare?: HTMLButtonElement;
  /** v1.5 / D11：tabpanel 语义容器 */
  paneIn?: HTMLElement;
  paneOut?: HTMLElement;
  statsIn: HTMLElement;
  statsOut: HTMLElement;
  staleBadge: HTMLElement;
  fixbar: HTMLElement;
  typePanel: HTMLElement;
  statusMsg: HTMLElement;
  btnConvert: HTMLButtonElement;
  btnFormat: HTMLButtonElement;
  btnCompact: HTMLButtonElement;
  btnMinify?: HTMLButtonElement;
  btnCopy: HTMLButtonElement;
  btnDownload: HTMLButtonElement;
  /** 宽度引导条（v1.3.1）：只在侧边栏形态出现，可关闭 */
  widthHint?: HTMLElement;
  widthHintClose?: HTMLButtonElement;
  splitter?: HTMLElement;
  /** v1.4 路径条：全部可选 —— 老测试挂的精简 DOM 里没有这些节点 */
  pathBar?: HTMLElement;
  pathNav?: HTMLElement;
  pathText?: HTMLElement;
  pathKind?: HTMLElement;
  pathCopy?: HTMLButtonElement;
  pathParent?: HTMLButtonElement;
  pathPrev?: HTMLButtonElement;
  pathNext?: HTMLButtonElement;
  pathFindKey?: HTMLButtonElement;
  pathCopyValue?: HTMLButtonElement;
}

/** 性能三档阈值（FR-G2/G3/G4）
 *  v1.5 / D19：T2 从 500k 提到 1M。实测（vite-node）1M 字符 convert 仅
 *  169–215ms，真正的瓶颈在 CM6 setDoc + 渲染而非内核；500k 关实时转换过于保守。 */
const T1 = 100_000;
const T2 = 1_000_000;

/** splitter 拖拽/键盘微调的上下限比例 */
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
/** 键盘单次微调步长 */
const SPLIT_STEP = 0.05;
/**
 * 单个 pane 的最小高度兜底（px）。
 * `.pane` 是 flex:1 1 0，可以被压到 0 —— 一旦输入区被压没，
 * 用户连撤销都够不到，且窄侧边栏下高度紧张时最容易触发。
 */
const PANE_MIN_PX = 72;

/** 三个功能 tab（FR-L1：顺序固定 ① 格式化 · ② 转义 · ③ 转换） */
export type TabId = 'format' | 'escape' | 'convert';

type PathPane = 'in' | 'out';
type PathDocument = {
  pane: PathPane;
  doc: Text;
  source: string;
  text: string;
  ir: JVal;
  offset: number;
  coordinates: ReturnType<typeof sourceCoordinates>;
};
type PathSelection = { document: PathDocument; hit: PathHit };

/** 承载形态（v1.3）：侧边栏 / 独立标签页 */
export type SurfaceKind = 'panel' | 'tab';

const TAB_ORDER: TabId[] = ['format', 'escape', 'convert'];

const TAB_TEXT: Record<TabId, string> = {
  format: '格式化',
  escape: '转义',
  convert: '转换',
};

/** 放大页从 session 继承的会话态（AC-33 / FR-F6） */
export interface InheritedState {
  minify?: boolean;
  wideLayout?: boolean;
  stripQuotes?: boolean;
  strictJson?: boolean;
  workspaces?: Record<string, WorkspaceState>;
  strippedPrefix?: string;
  source?: string;
  locked?: boolean;
  compact?: boolean;
  overrides?: Array<[string, string]>;
  /** O-9：tab / target / strict 需一并继承，否则放大后回到默认 tab */
  tab?: string;
  target?: string;
  strict?: boolean;
  escapeStyle?: string;
  escapeDir?: string;
  /** v1.5 / D3：包裹外层引号开关一并继承 */
  wrapQuotes?: boolean;
}

/** v1.4：路径条徽标文案。键与值同一条路径，靠这个徽标区分「我正在看的是哪个」 */
const KIND_LABEL: Record<string, string> = {
  string: '字符串',
  number: '数字',
  boolean: '布尔',
  null: 'null',
  array: '数组',
  object: '对象',
};

const PATH_PLACEHOLDER = '点选输入或输出中的键或值';

/** v1.8：内联提示图标（16 viewBox / currentColor，不引第三方） */
const SUGGEST_ICON =
  '<svg class="ico suggest__icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3"/><path d="M8 11.4h.01"/></svg>';

export class AppController {
  private in!: EditorHandle;
  private out!: EditorHandle;
  private state: ConvertResult | null = null;
  private resultVersion = -1;
  /** 仅重排期间仍可继续选择类型，下一次操作复用同一份原始结构。 */
  private renderingDocument?: ConvertResult;
  private locked: SourceFormat | null = null;
  private compact = false;
  /** v1.11 / FR-Z3：真正最小化 JSON 输出（独立于「压缩」） */
  private minify = false;
  private timer: number | undefined;
  private cancelJob?: () => void;
  private enlarging = false;
  private suppressInput = false;
  private fileReadId = 0;
  private stripQuotes = true;
  private strictJson = false;
  private prefsRevision = 0;
  private sourceTouched = false;
  /** v1.5.1 / N05：非空输入时 Esc 的二次确认时间戳（0 = 未处于待确认态） */
  private escArmedAt = 0;
  private splitRatio = 0.5;
  private workspaces: Partial<Record<TabId, { editor?: EditorHandle['view']['state']; input: string; locked: SourceFormat | null; overrides: Array<[string, OverrideType]>; strippedPrefix: string; lastGoodOutput: string; lastGoodLang: OutputLang }>> = {};
  private lastGoodOutput = '';
  private lastGoodLang: OutputLang = 'json';
  private panel = createTypePanel();
  private dark = false;
  /** FR-L2：默认「格式化」（格式化是 v1.1 真实主路径） */
  private tab: TabId = 'format';
  /** FR-A17：目标格式，默认 auto（行为与 v1.0 一致） */
  private target: TargetFormat | 'auto' = 'auto';
  /** FR-K1：格式化 tab 默认严格档 */
  private strict = true;
  /** 转义 tab 状态 */
  private escapeStyle: EscapeStyle = 'json';
  private escapeDir: EscapeDir = 'encode';
  /** FR-D13：已由用户点击确认剥离的日志前缀（下次输入变化即失效） */
  private strippedPrefix = '';
  /** 转义 tab 的输出（纯文本通道，不走 ConvertResult） */
  private escapeOutput = '';
  private escapeRange?: EscapeResult['range'];
  /** v1.2：可造型下拉的装饰句柄（保留以便销毁/降级） */
  private selects: SelectHandle[] = [];
  /** v1.2：入场动画只跑一次，动画结束后摘掉 class，避免影响后续交互 */
  private booted = false;
  /** v1.3.1：宽度引导条已被用户关掉（存进 prefs，属界面偏好，不违反 FR-H4） */
  private hintWidthDismissed = false;
  /** v1.4：光标最后落在哪个编辑器 —— 路径条跟随它，而不是同时显示两个 */
  private activePane: PathPane = 'in';
  private pathSelection: PathSelection | null = null;
  private inputPathDocument: PathDocument | null = null;
  private structureExplorer: StructureDialog | null = null;
  /** v1.4：路径条当前展示的完整文本（供溢出重新裁剪） */
  private pathShown = '';
  /** v1.4：路径文本的中段省略锚点；空串表示这不是一条路径（占位/原因） */
  private pathHead = '$';
  /** v1.4：输出区二次解析缓存 —— 文本或语言变了才重解析（AC-102） */
  private outPathCache: { doc: Text; lang: OutputLang; document: PathDocument | null; oversized: boolean } | null = null;
  /** v1.4：复制按钮「已复制」的还原定时器 */
  private pathCopyTimer: number | undefined;
  /** v1.5 / D3：转义 tab encode 是否包裹外层引号 */
  private wrapQuotes = false;
  /** v1.5 / D19：输入超过 T2 时置位 —— 「转换」按钮恢复本名，「仍要转换」条出现 */
  private oversize = false;
  /** v1.5 / D7：resize 的 rAF 节流句柄 */
  private resizeRaf = 0;
  /** v1.5 / D26：输入片段（纯内存，绝不落盘，刷新即失；上限 8 条防挤爆） */
  /** v1.6 / N16：片段带来源 tab —— 跨 tab 复用纯文本会让人误以为丢了结构 */
  private snippets = new Snippets(TAB_TEXT, bar => this.mountBar(bar), (item, insert) => {
    if (insert) {
      const view = this.in.view;
      view.dispatch(view.state.replaceSelection(item.text));
      this.requestAutoRun();
    } else this.setInput(item.text);
    this.in.view.focus();
    const note = item.tab === this.tab ? '' : '（来源通道不同）';
    this.feedback(`已${insert ? '插入' : '载入'}${TAB_TEXT[item.tab]}的 ${item.name}${note}，可撤销`);
  }, message => this.feedback(message));
  /** 连续复制从最近一次成功重新计时。 */
  private copyFeedbackTimer?: number;
  /** v1.9 / X-1：输入版本号，每次输入变化递增；迟到交接用它保护新编辑 */
  private inputVersion = 0;
  /** v1.9 / X-1：交接保护基线版本号 */
  private handoffBaseVersion = 0;
  /** v1.9 / X-2：自动处理任务 id，显式任务与切页时用于取消迟到任务 */
  private autoRunSeq = 0;
  /** v1.9 / X-4：统一动作注册表 */
  private actions = new ActionRegistry();
  /** v1.9 / X-4：命令帮助浮层句柄 */
  private helpEl: ToolDialog | null = null;
  /** v1.9 / X-5：完整错误详情浮层 */
  private errorEl: ToolDialog | null = null;
  /** v1.9 / X-5：最近一次完整错误文案 */
  private lastErrorText = '';
  /** v1.9 / X-8：宽屏左右分栏（仅独立页） */
  private wideLayout = false;

  constructor(
    private dom: DomRefs,
    /** 承载形态：侧边栏 / 独立标签页。v1.2 的 `isPage` 是死代码（零读取点），已删除。 */
    private opts: { surface?: SurfaceKind; workspaceChanged?(): void } = {},
  ) {}

  /**
   * @param initialInput 初始输入（放大页由 session 继承）
   * @param inherited    从 session 继承的会话态：来源判定 / 显示模式 / 类型覆盖（AC-33）
   */
  /**
   * 初始化。
   *
   * 【关键约束：编辑器必须先于任何 await 创建】
   * 曾出过线上问题：`loadPrefs()` 排在 `createEditor()` 之前，一旦
   * chrome.storage 的 Promise 不 settle（企业策略禁用 storage / 权限未就绪 /
   * 扩展上下文失效），await 永不返回，init 整体卡死 —— 表现为
   * 「静态布局渲染出来了，但 CodeMirror 没挂载，输入区点不动、粘不进」。
   * 界面骨架是纯 HTML，所以看起来"像加载了"，误导性极强。
   *
   * 因此这里严格分两段：
   *   ① 同步段：建编辑器、绑事件、渲染首屏（绝不 await）
   *   ② 异步段：偏好读取迟到后再补齐，且自带超时兜底
   */
  async init(initialInput = '', inherited?: InheritedState): Promise<void> {
    this.dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    if (this.dark) document.body.classList.add('theme-dark');

    // v1.5 / D4：监听系统深浅色切换，运行时跟随（原先只读一次，切主题要重载扩展）。
    // jsdom 的 matchMedia stub 可能没有 addEventListener —— 必须能力检测。
    try {
      const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
      if (mq && typeof (mq as MediaQueryList & { addEventListener?: unknown }).addEventListener === 'function') {
        mq.addEventListener('change', (e) => this.applyTheme(e.matches));
      }
    } catch {
      /* 监听失败不影响任何功能，只是不跟随 */
    }

    // ── ① 同步段：先把交互就绪，任何 await 都不得出现在这之前 ──────────────
    this.applyInherited(inherited);

    this.in = createEditor(this.dom.editorIn, {
      doc: initialInput,
      lang: 'python',
      dark: this.dark,
      onChange: () => {
        if (this.suppressInput) return;
        this.inputPathDocument = null;
        this.inputVersion++;
        this.schedule();
      },
      onCursor: (offset) => this.onCursor('in', offset),
    });
    this.out = createEditor(this.dom.editorOut, {
      doc: '',
      lang: 'json',
      readOnly: true, // FR-F9
      dark: this.dark,
      onCursor: (offset) => this.onCursor('out', offset),
    });
    // v1.7 / FR-T1：继承态可能落在转义 tab，输入区必须立刻切到无高亮档，
    // 否则从放大页接过来的「转义」页会残留 Python 高亮与折叠 gutter（违反 AC-150）。
    this.in.setLang(this.tab === 'escape' ? 'java' : 'python');

    // v1.2：把原生 select 升级为可造型下拉。
    // 仍在同步段内 —— 它只操作 DOM，无 await；且失败必须静默降级，
    // 绝不因此中断初始化（界面可用性 > 视觉一致性）。
    this.decorateSelects();

    this.bindEvents();
    this.bindGlobalKeys();
    // v1.8：侧边栏把档位 / 缩进 / 片段 / 对比移进「更多」菜单。
    // 必须在 bindEvents 之后（监听已绑定），renderTabs 之前（首屏标签正确）。
    setupMoreMenu();
    this.endBoot();
    this.applyWideLayout(inherited?.wideLayout ?? false);
    this.renderTabs();
    this.clearPath(); // v1.4：格式化 tab 首屏先给占位，避免空白条
    // v1.9 / X-4：动作表注册后，键盘 / 按钮 / 命令浮层共用同一份定义
    this.registerActions();

    // v1.5.1 / N01：首屏继承来的大文本也必须过闸门，统一走 setInput
    if (initialInput) {
      this.requestAutoRun();
    }
    else this.renderEmpty();

    // v1.9 / X-1：记录交接保护基线。此后用户一旦编辑（版本递增），
    // 迟到的 chrome.storage.session 交接就不会覆盖新输入。
    this.handoffBaseVersion = this.inputVersion;

    // ── ② 异步段：偏好迟到不影响可用性 ──────────────────────────────────
    // 无继承值时才读 prefs；读取带 1.5s 超时，超时即放弃，绝不阻塞交互。
    void this.applyPrefsWhenReady(inherited);
  }

  /**
   * 应用跨页继承态（AC-33 / O-9）。
   *
   * v1.5.1 / N11：从 init() 的同步段抽出，使「放大页交接迟到」也能复用同一套逻辑。
   * 这里只写字段与 DOM，绝不 await —— 保证编辑器创建永远排在第一个 await 之前。
   */
  private applyInherited(inherited?: InheritedState): void {
    // 先用继承值/默认值，prefs 到位后再补（见 init ②）
    if (inherited?.compact !== undefined) this.compact = inherited.compact;
    this.minify = inherited?.minify ?? this.minify;
    this.stripQuotes = inherited?.stripQuotes ?? this.stripQuotes;
    this.strictJson = inherited?.strictJson ?? this.strictJson;

    // O-9：tab / target / strict / 转义风格一并继承，否则放大后回到默认 tab
    if (inherited?.tab && isTabId(inherited.tab)) this.tab = inherited.tab;
    if (inherited?.target && isTargetOpt(inherited.target)) this.target = inherited.target;
    if (inherited?.strict !== undefined) this.strict = inherited.strict;
    if (inherited?.escapeStyle && isEscapeStyle(inherited.escapeStyle)) {
      this.escapeStyle = inherited.escapeStyle;
    }
    if (inherited?.escapeDir === 'encode' || inherited?.escapeDir === 'decode') {
      this.escapeDir = inherited.escapeDir;
    }
    if (inherited?.wrapQuotes !== undefined) {
      this.wrapQuotes = inherited.wrapQuotes;
      if (this.dom.wrapQuotes) this.dom.wrapQuotes.checked = this.wrapQuotes;
    }

    // AC-33：来源判定与类型覆盖必须一并继承，否则放大页只是「文本一样但结果不同」
    if (inherited?.locked && inherited.source && isSourceFormat(inherited.source)) {
      this.setLocked(inherited.source);
    }
    if (inherited?.overrides?.length) {
      for (const [path, t] of inherited.overrides) {
        if (isOverrideType(t)) this.panel.setOverride(path, t);
      }
    }

    if (inherited?.strippedPrefix) this.strippedPrefix = inherited.strippedPrefix;
    for (const [id, workspace] of Object.entries(inherited?.workspaces ?? {})) {
      if (!isTabId(id) || id === this.tab) continue;
      this.workspaces[id] = {
        input: workspace.input,
        locked: workspace.locked && workspace.source && isSourceFormat(workspace.source) ? workspace.source : null,
        overrides: (workspace.overrides ?? []).filter((entry): entry is [string, OverrideType] => isOverrideType(entry[1])),
        strippedPrefix: workspace.strippedPrefix ?? '', lastGoodOutput: '', lastGoodLang: 'json',
      };
    }
  }

  /**
   * v1.5.1 / N11：放大页入口的跨页交接迟到时补齐。
   *
   * app.ts 现在先同步建 DOM + 编辑器，再异步 consumeSession()；
   * 交接态到位后走这里重放，界面在此期间始终可用。
   * 递增输入版本，迟到的历史偏好不能覆盖刚继承的工作区内容与处理选项。
   */
  inheritFromSession(input: string, inherited: InheritedState): boolean {
    if (!this.canInherit()) {
      this.setStatus('已忽略迟到的会话交接，保留当前输入');
      return false;
    }
    this.workspaces = {};
    this.panel.clear();
    this.setLocked(null);
    this.strippedPrefix = '';
    this.applyInherited(inherited);
    this.in.activate(input);
    this.inputVersion++;
    if (inherited.wideLayout !== undefined) {
      this.prefsRevision++;
      this.applyWideLayout(inherited.wideLayout);
    }
    this.in.setLang(this.tab === 'escape' ? 'java' : 'python');
    this.lastGoodOutput = '';
    this.renderTabs();
    this.requestAutoRun();
    return true;
  }

  /** 在异步恢复、交接或再次刷新之前检查，刚输入的数据优先。 */
  canInherit(): boolean {
    return this.inputVersion === this.handoffBaseVersion && this.prefsRevision === 0 && !this.sourceTouched;
  }

  /**
   * v1.9 / X-4：注册统一动作表。
   * 键盘 / 按钮 / 命令浮层共用这里的定义，帮助面板据此按区域生成。
   */
  private registerActions(): void {
    const register = (id: string, label: string, keys: string, run: () => void,
      enabled?: () => boolean, region: ActionRegion = 'global') => {
      this.actions.register({ id, label, keys, run, enabled, region });
    };
    const hasOutput = () => !!this.output;
    const hasInput = () => !!this.input;
    register('findIn', '查找与替换输入', 'Ctrl/Cmd+F', () => this.in.openSearch(), undefined, 'input');
    register('findOut', '查找输出', 'Ctrl/Cmd+F', () => this.out.openSearch(), undefined, 'output');
    register('copy', '复制输出', 'Alt+C', () => void this.handleCopy(), hasOutput);
    register('download', '下载结果', 'Alt+S', () => this.dom.btnDownload.click(), hasOutput);
    register('selectAll', '全选输出并聚焦', 'Alt+A', () => this.selectAllOutput(), hasOutput, 'output');
    register('clear', '清空输入', '', () => this.setInput(''), hasInput, 'input');
    register('openFile', '打开本地文件', '', () => this.dom.fileInput?.click(), undefined, 'input');
    register('saveInput', '下载输入原文（选择工作区）', '', () => {
      openInputFiles(() => this.snapshotState(), activeMenuTrigger(this.dom.root));
    }, undefined, 'input');
    register('snippet', '存为会话片段', '', () => this.snippets.save(this.input, this.tab), hasInput, 'input');
    register('examples', '打开示例库', '', () => this.showExamples(), undefined, 'input');
    register('characters', '字符检查与换行统计', '', () => this.openCharacterCheck());
    register('review', '逐项检查修正、重复键与转换冲突', '', () => this.openReview(),
      () => !!this.state && !!(this.state.fixes.length || this.state.duplicates) && !this.dom.fixbar.hidden, 'input');
    register('explore', '结构浏览与 JSONPath / JSON Pointer 查询', 'Alt+J', () => this.openStructureExplorer(), () => this.tab !== 'escape');
    register('redact', '脱敏预览与分享 JSON', '', () => this.openRedaction(), () => this.tab !== 'escape');
    register('batch', '批量处理 NDJSON 与日志', '', () => this.openInputBatch());
    register('steps', '多步转义与连续编解码', '', () => this.openSteps(), () => this.tab === 'escape');
    register('independent', '双文本与结构对比', '', () => this.openIndependentCompare(activeMenuTrigger(this.dom.root)));
    register('compare', '对比输入和输出', '', () => this.openCompare(), hasOutput);
    register('minify', '最小化 JSON 输出', '', () => this.toggleMinify(), () => this.canMinify());
    register('typeBatch', '批量调整字段类型', '', () => this.panel.openBatch(),
      () => this.tab !== 'escape' && !this.dom.typePanel.hidden, 'output');
    register('commands', '命令与快捷键', 'Alt+K', () => this.openCommands());
    register('run', '立即处理当前输入', 'Ctrl/Cmd+Enter', () => this.run(this.input), hasInput);
    register('focusIn', '聚焦输入区', 'Alt+I', () => this.in.view.focus(), undefined, 'input');
    register('focusOut', '聚焦输出区', 'Alt+O', () => this.out.view.focus(), undefined, 'output');
    register('copyPath', '复制当前路径', 'Alt+P', () => void this.copyPath(), () => !!this.currentPathSelection());
    register('copyValue', '复制当前节点值', 'Alt+V', () => void this.copyPathValue(), () => !!this.currentPathSelection());
    register('format', '严格 / 容错', '', () => this.toggleStrict(), () => this.tab === 'format');
    register('compact', '美化 / 压缩', 'Alt+M', () => this.toggleCompact(), () => this.tab !== 'escape');
    register('error', '跳至错误位置', 'Alt+E', () => this.jumpToError(), () => !!(this.state?.error || this.escapeRange));
    register('reuse', '结果转为输入', '', () => this.transferResult(this.tab), hasOutput, 'output');
    register('selection', '复制选区', '', () => {
      const handle = this.activePane === 'out' ? this.out : this.in;
      const selected = handle.getSelectedText();
      const seq = this.autoRunSeq;
      void copyText(selected).then(result => {
        if (seq === this.autoRunSeq && handle.getSelectedText() === selected) this.feedback(result.message);
      });
    }, () => (this.activePane === 'out' ? this.out : this.in).view.state.selection.ranges.some(range => !range.empty));
    for (const [index, tab] of TAB_ORDER.entries()) {
      register('tab-' + tab, '切换到' + TAB_TEXT[tab], 'Alt+' + (index + 1), () => {
        this.switchTab(tab);
        const btn = tab === 'format' ? this.dom.tabFormat : tab === 'escape' ? this.dom.tabEscape : this.dom.tabConvert;
        btn?.focus();
      });
      register('send-' + tab, '将结果送到' + TAB_TEXT[tab], '', () => this.transferResult(tab),
        () => this.tab !== tab && hasOutput(), 'output');
    }
    if (this.opts.surface === 'panel') {
      register('enlarge', '在标签页打开', 'Alt+T', () => void this.handleEnlarge(), () => !this.enlarging);
    } else {
      register('layout', '切换左右 / 上下布局', 'Alt+W', () => this.toggleWideLayout(), () => window.innerWidth >= 900);
    }
  }

  private showExamples(): void {
    const tab = this.tab;
    const version = this.inputVersion;
    const canLoad = () => this.tab === tab && version === this.inputVersion && !this.input.length;
    openExamples(tab, canLoad, (example, guided) => {
      const { input, action } = example;
      if (action?.kind === 'batch') {
        openBatch(input, { label: '示例数据', mode: action.mode, explore: showBatchExplorer });
        return;
      }
      if (action?.kind === 'compare') {
        this.openIndependentCompare(undefined, { left: input, right: action.right });
        return;
      }
      if (action?.kind === 'steps') {
        if (this.tab === 'escape') this.openSteps(true);
        return;
      }
      if (!canLoad()) return;
      if (example.escape) this.setEscape(...example.escape);
      this.activePane = 'in';
      this.panel.clear();
      this.setLocked(example.source ?? null);
      this.setInput(input);
      this.in.view.focus();
      if (!guided) return;
      switch (action?.kind) {
        case 'structure': this.openStructureExplorer(action); break;
        case 'review': this.openReview(); break;
        case 'redact': this.openRedaction(); break;
        case 'typeBatch': this.panel.openBatch(); break;
      }
    }, activeMenuTrigger(this.dom.root));
  }

  private openSteps(sample = false): void {
    const version = this.inputVersion;
    const current = () => this.tab === 'escape' && this.inputVersion === version;
    openEscapeFlow({
      text: sample ? '' : this.input, current,
      initial: {
        style: this.escapeStyle, dir: this.escapeDir,
        options: { stripQuotes: this.stripQuotes, wrapQuotes: this.wrapQuotes, strictJson: this.strictJson },
      },
      sendToFormat: text => { if (current()) this.transferResult('format', text); },
    }, activeMenuTrigger(this.dom.root));
  }

  private transferResult(tab: TabId, result = this.output): void {
    if (!result) return;
    if (this.tab !== tab) this.switchTab(tab);
    this.panel.clear();
    this.setLocked(null);
    this.setInput(result);
    this.in.view.focus();
    this.feedback('已将结果送到' + TAB_TEXT[tab] + '，可撤销恢复输入');
  }

  private jumpToError(): void {
    if (this.tab === 'escape' && this.escapeRange) {
      const positions = this.in.coordinates();
      const { start, end } = this.escapeRange;
      this.activePane = 'in';
      this.in.selectRange(positions.toEditor(start), positions.toEditor(end));
      return;
    }
    const error = this.state?.error;
    if (!error) return;
    if (error.overridePath !== undefined && this.state) {
      const slot = this.state.values.find(value => value.path === error.overridePath);
      if (slot) { this.selectTypeValue(this.state, slot); return; }
    }
    const view = this.in.view;
    const number = this.in.coordinates().toEditorLine(error.line);
    const line = view.state.doc.line(Math.max(1, Math.min(number, view.state.doc.lines)));
    const at = Math.min(line.to, line.from + Math.max(0, error.col));
    this.activePane = 'in';
    this.in.selectRange(at, Math.min(line.to, at + (error.width ?? 0)));
  }

  private openCommands(): void {
    if (this.helpEl?.el.open) { this.helpEl.close(); return; }
    this.escArmedAt = 0;
    const dialog = this.helpEl = openCommandHelp(this.actions, document.activeElement);
    dialog.el.addEventListener('close', () => {
      if (this.helpEl === dialog) this.helpEl = null;
    }, { once: true });
  }

  get actionRegion(): ActionRegion {
    return regionOf(document.activeElement);
  }

  /**
   * v1.2：把三个原生 select 升级为「按键 + 自绘菜单」。
   *
   * 每一步都可能因 DOM 结构异常而失败，全部 try 包住：
   * 装饰只是视觉增强，失败就用回原生 select —— 绝不让 UI 卡在半升级状态。
   */
  private decorateSelects(): void {
    const jobs: Array<[HTMLSelectElement | undefined, string | undefined]> = [
      [this.dom.fmtSelect, '来源'],
      [this.dom.targetSelect, '目标'],
      [this.dom.escapeStyleSelect, '风格'],
    ];
    for (const [sel, tag] of jobs) {
      if (!sel) continue;
      // 已装饰过就跳过（重复装饰会产生两套 DOM）
      if (sel.classList.contains('sel__native')) continue;
      try {
        const h = decorateSelect(sel, tag);
        bindHiddenClose(sel, h);
        this.selects.push(h);
      } catch {
        // 静默降级：保留原生 select，功能完全不受影响
      }
    }
  }

  /**
   * v1.2：按 tab 切换「通道导轨」颜色。
   * 无 root 节点（老测试挂载的精简 DOM）时静默跳过。
   */
  private syncChannel(): void {
    this.dom.root?.setAttribute('data-channel', this.tab);
  }

  /** v1.5 / D4：运行时切换深浅色 —— body class + 两个编辑器主题 reconfigure，不重建 */
  private applyTheme(dark: boolean): void {
    if (dark === this.dark) return;
    this.dark = dark;
    document.body.classList.toggle('theme-dark', dark);
    try {
      this.in.setDark(dark);
      this.out.setDark(dark);
    } catch {
      /* reconfigure 失败不影响功能 */
    }
  }

  /**
   * 只替换判定条文案，保留 LED 状态灯子元素。
   * 老测试挂的是没有 LED 的精简 DOM，故同时兼容「没有文案 span」的情形。
   */
  private setFmtLabel(text: string): void {
    const label = this.dom.fmtLabel.querySelector<HTMLElement>('.detectbar__text');
    if (label) label.textContent = text;
    else this.dom.fmtLabel.textContent = text;
    // v1.8：小圆点表达识别态 —— 待输入灰、自动识别绿、手动锁定琥珀
    const idle = text === '待输入' || text === '';
    this.dom.fmtLabel.classList.toggle('is-idle', idle);
    this.dom.fmtLabel.classList.toggle('is-locked', !idle && this.locked !== null);
  }

  /** v1.8：模式按钮的完整文案给测试 / 读屏，短文案给 chip 视觉 */
  private setModeButton(btn: HTMLButtonElement, full: string, short: string): void {
    if (btn.textContent !== full) btn.textContent = full;
    if (btn.dataset.short !== short) btn.dataset.short = short;
    btn.title = `${full}（点击切换）`;
  }

  /** v1.8：状态行的模式说明 + 侧边栏 chip 文案 */
  private canMinify(): boolean {
    return this.tab !== 'escape' && (this.tab === 'convert'
      ? this.target === 'json' || (this.target === 'auto' && this.state?.source === 'python')
      : (this.state?.source ?? this.locked ?? 'json') === 'json');
  }

  private syncModeMeta(): void {
    const strict = this.strict ? '严格' : '容错';
    const compact = this.minify && this.canMinify() ? '最小化' : this.compact ? '压缩' : '美化';
    const layout = compact !== '美化' ? compact : `${compact} · 2 空格`;
    let meta = `${strict} · ${layout}`;
    let chip = `${strict} · ${compact}`;
    if (this.tab === 'escape') {
      const style = ESCAPE_LABEL[this.escapeStyle === 'java' ? 'json' : this.escapeStyle].replace(' 字符串', '');
      meta = `${style} · ${ESCAPE_DIR_LABEL[this.escapeDir]}`;
      chip = meta;
    } else if (this.tab === 'convert') {
      meta = layout;
      chip = compact;
    }
    if (this.dom.statusMeta) this.dom.statusMeta.textContent = meta;
    if (this.dom.modeChip) {
      this.dom.modeChip.textContent = chip;
      this.dom.modeChip.title = `${meta}（点击切换）`;
    }
  }

  /** v1.8：格式化 tab 的「输出 · …」提示；Map 回退会显示 Python */
  private syncTargetHint(): void {
    const el = this.dom.targetHint;
    if (!el) return;
    if (this.tab !== 'format' || !this.state?.output) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.textContent = `输出 · ${FORMAT_LABEL[this.state.outputLang]}`;
  }

  /** 读取界面偏好；超时或失败都按默认值继续，不影响已就绪的 UI */
  private async applyPrefsWhenReady(inherited?: InheritedState): Promise<void> {
    const revision = this.prefsRevision;
    const version = this.inputVersion;
    const prefs = await loadPrefs();
    if (revision !== this.prefsRevision) return;
    if (prefs.hintWidth !== undefined) this.hintWidthDismissed = prefs.hintWidth;
    if (typeof prefs.splitRatio === 'number' && Number.isFinite(prefs.splitRatio)) this.applySplit(prefs.splitRatio);
    this.applyWideLayout(inherited?.wideLayout ?? prefs.wideLayout ?? false);
    this.syncWidthHint();
    if (version !== this.inputVersion) return;
    // 继承时的配置优先于默认偏好。仅在空白启动时采用上次工作区。
    const options = () => [this.tab, this.target, this.strict, this.compact, this.minify,
      this.escapeStyle, this.escapeDir, this.wrapQuotes, this.stripQuotes, this.strictJson];
    const previous = options();
    const previousTab = this.tab;
    const fallbackTab = !this.input && !inherited && !this.sourceTouched ? prefs.tab : undefined;
    this.applyInherited({
      tab: fallbackTab,
      target: inherited?.target ?? prefs.target,
      strict: inherited?.strict ?? prefs.strict,
      compact: inherited?.compact ?? prefs.compact,
      minify: inherited?.minify ?? prefs.minify,
      escapeStyle: inherited?.escapeStyle ?? prefs.escapeStyle,
      escapeDir: inherited?.escapeDir ?? prefs.escapeDir,
      wrapQuotes: inherited?.wrapQuotes ?? prefs.wrapQuotes,
      stripQuotes: inherited?.stripQuotes ?? prefs.stripQuotes,
      strictJson: inherited?.strictJson ?? prefs.strictJson,
    });
    if (options().every((value, index) => value === previous[index])) return;
    if (this.tab !== previousTab) this.in.setLang(this.tab === 'escape' ? 'java' : 'python');
    this.renderTabs();
    if (this.input || this.tab !== previousTab) this.requestAutoRun();
  }

  private bindEvents(): void {
    this.dom.fmtSelect.addEventListener('change', () => {
      const v = this.dom.fmtSelect.value as SourceFormat;
      this.sourceTouched = true;
      this.setLocked(v); // FR-B5 手动锁定
      this.requestAutoRun();
    });

    this.dom.resetAuto.addEventListener('click', () => {
      this.sourceTouched = true;
      this.setLocked(null); // FR-B7/B10
      this.requestAutoRun();
    });

    // FR-L1：tab 切换。三个 tab 不共享输入内容（FR-L4），切换即重跑
    const tabBtns: Array<[HTMLElement | undefined, TabId]> = [
      [this.dom.tabFormat, 'format'],
      [this.dom.tabEscape, 'escape'],
      [this.dom.tabConvert, 'convert'],
    ];
    for (const [btn, id] of tabBtns) {
      btn?.addEventListener('click', () => this.actions.run('tab-' + id));
      btn?.addEventListener('keydown', (e) => {
        const index = TAB_ORDER.indexOf(id);
        const next = e.key === 'ArrowRight' ? (index + 1) % 3 : e.key === 'ArrowLeft' ? (index + 2) % 3 : e.key === 'Home' ? 0 : e.key === 'End' ? 2 : -1;
        if (next < 0) return;
        e.preventDefault();
        this.actions.run('tab-' + TAB_ORDER[next]);
      });
    }

    // FR-A17：目标格式选择器（O-6：与来源选择器对称，来源 → 目标）
    this.dom.targetSelect?.addEventListener('change', () => {
      const v = this.dom.targetSelect!.value;
      if (isTargetOpt(v)) this.target = v;
      void this.persist();
      this.requestAutoRun();
    });

    // FR-I2：转义风格选择器
    this.dom.escapeStyleSelect?.addEventListener('change', () => {
      const v = this.dom.escapeStyleSelect!.value;
      if (isEscapeStyle(v)) this.escapeStyle = v;
      void this.persist();
      // v1.8.1：风格变化也要刷新状态行的模式 chip（原先只在切 tab 时刷新）
      this.syncModeMeta();
      this.requestAutoRun();
    });

    // FR-I5：方向二选一（去除转义 / 增加转义）—— 显式点击，不再靠按钮翻转
    const dirBtns: Array<[HTMLElement | undefined, EscapeDir]> = [
      [this.dom.escapeDirDecode, 'decode'],
      [this.dom.escapeDirEncode, 'encode'],
    ];
    for (const [btn, dir] of dirBtns) {
      btn?.addEventListener('click', () => this.setEscapeDir(dir));
    }

    // v1.5 / D3：包裹外层引号（仅 encode 方向有意义；勾选即重跑）
    for (const key of ['stripQuotes', 'strictJson'] as const) {
      this.dom.root?.querySelector<HTMLInputElement>('#' + key)?.addEventListener('change', e => {
        this[key] = (e.target as HTMLInputElement).checked;
        void this.persist();
        this.requestAutoRun();
      });
    }
    this.dom.wrapQuotes?.addEventListener('change', () => {
      this.wrapQuotes = this.dom.wrapQuotes!.checked;
      void this.persist();
      this.requestAutoRun();
    });

    // v1.5 / D12：空态一键示例 —— 点击直接灌进输入区（示例文案属界面内容，不落盘）
    this.dom.emptyHints?.querySelectorAll<HTMLButtonElement>('[data-example]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.example === 'library') { this.actions.run('examples'); return; }
        const ex = quickExamples[btn.dataset.example as keyof typeof quickExamples];
        if (ex && !this.input && this.tab !== 'escape') {
          this.setLocked(null);
          this.setInput(ex);
          this.in.view.focus();
        }
      });
    });

    // v1.8.1：空态提示层不得拦截编辑器。CSS 用 pointer-events:none 点穿；
    // 首次点进/聚焦输入区时收起提示，让光标立即可见（点「示例」按钮不触发这里）。
    this.dom.editorIn.addEventListener('pointerdown', () => {
      if (this.in.getDoc().trim() === '' && this.dom.emptyHints) this.dom.emptyHints.hidden = true;
    });
    this.dom.editorIn.addEventListener('focusin', () => {
      if (this.in.getDoc().trim() === '' && this.dom.emptyHints) this.dom.emptyHints.hidden = true;
    });

    // v1.8.1：面板刚打开时焦点可能不在编辑器里，直接按 Ctrl/Cmd+V 会落空。
    // 空输入且焦点不在任何可编辑控件时，把剪贴板文本交给工具；非空输入不抢，
    // 避免在用户浏览/选择时静默替换已有内容。粘贴后聚焦输入区，便于继续修改。
    document.addEventListener('paste', (e) => {
      if (!this.dom.editorIn.isConnected || e.defaultPrevented || this.compareEl || this.errorEl ||
          document.querySelector('dialog[open], #commandHelp')) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('.cm-editor, input, textarea, select, [contenteditable="true"]')) return;
      if (this.input) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      e.preventDefault();
      this.setInput(text);
      this.in.view.focus();
    });

    // v1.5 / D26：清空输入
    this.dom.btnClear?.addEventListener('click', () => this.actions.run('clear'));
    this.dom.root?.querySelectorAll<HTMLElement>('[data-action]').forEach(button => {
      button.addEventListener('click', () => this.actions.run(button.dataset.action!));
    });

    // v1.5 / D26：存为片段（纯内存；FR-H4 输入零落盘 —— 绝不进任何 storage）
    this.dom.btnSnippet?.addEventListener('click', () => this.actions.run('snippet'));
    this.dom.btnCompare?.addEventListener('click', () => this.actions.run('compare'));

    this.dom.btnConvert.addEventListener('click', () => {
      if (this.cancelJob) {
        this.invalidateResult();
        if (this.oversize) this.renderOversizeHint();
        this.setStatus('已停止处理，按 Ctrl/Cmd+Enter 重试', 'pending');
        return;
      }
      // 转义 tab 下「转换」按钮 = 反向执行一次（FR-I5：与顶部方向控件等价）
      if (this.tab === 'escape') {
        this.setEscapeDir(oppositeDir(this.escapeDir));
        return;
      }
      this.actions.run('run');
    });

    // 格式化 tab：btnFormat = 严格/容错档位（FR-K2），btnCompact = 美化/压缩（FR-K4）
    // v1.5 / D6：转换 tab 的 btnCompact 同样走 toggle —— 原先点击只会单向置 true，
    // 想从压缩切回美化没有任何入口。
    this.dom.btnFormat.addEventListener('click', () => {
      if (this.tab === 'format') {
        this.actions.run('format');
        return;
      }
      this.compact = false;
      void this.persist();
      this.refreshOutput();
    });

    this.dom.btnCompact.addEventListener('click', () => {
      if (this.tab === 'escape') return;
      this.actions.run('compact');
    });

    // v1.11 / FR-Z3：独立「最小化」开关（仅 JSON 目标生效）
    this.dom.btnMinify?.addEventListener('click', () => {
      if (this.tab === 'escape') return;
      this.actions.run('minify');
    });

    this.dom.btnCopy.addEventListener('click', () => this.actions.run('copy'));

    // v1.9 / X-6：输入区可见的本地文件入口（复用拖文件链路，纯本地读取）
    this.dom.btnOpenFile?.addEventListener('click', () => this.actions.run('openFile'));
    this.dom.fileInput?.addEventListener('change', () => {
      this.openLocalFiles(this.dom.fileInput?.files);
      if (this.dom.fileInput) this.dom.fileInput.value = '';
    });

    // v1.9 / X-4：命令与快捷键帮助
    this.dom.btnCommands?.addEventListener('click', () => this.actions.run('commands'));

    // v1.9 / X-5：完整错误详情（键盘可达）
    this.dom.btnErrorDetail?.addEventListener('click', () => this.openErrorDetail());

    // v1.9 / X-8：宽屏输出区聚焦
    this.dom.btnFocusOut?.addEventListener('click', () => this.actions.run('focusOut'));
    this.dom.btnWide?.addEventListener('click', () => this.actions.run('layout'));

    this.dom.btnDownload.addEventListener('click', () => {
      // AC-39：取自程序产物，不取 DOM
      if (this.tab === 'escape') {
        if (!this.escapeOutput) return;
        downloadText(this.escapeOutput, 'java'); // java → .txt
        return;
      }
      if (!this.output || !this.state) return;
      downloadText(this.output, this.state.outputLang);
    });

    this.dom.enlarge?.addEventListener('click', () => this.actions.run('enlarge'));

    // v1.3.1：宽度引导条「知道了」—— 关掉即写入 prefs，下次不再出现
    this.dom.widthHintClose?.addEventListener('click', () => {
      this.hintWidthDismissed = true;
      this.syncWidthHint();
      void this.persist();
    });

    this.dom.splitter?.addEventListener('pointerdown', (e) => this.startDrag(e as PointerEvent));
    this.bindSplitterKeys();

    // v1.4 路径条（FR-P6 / FR-P7）：按钮复制 + 双击路径文本复制 + 键盘复制
    this.dom.pathCopy?.addEventListener('click', () => this.actions.run('copyPath'));
    // v1.10 / Y-1～Y-3：结构导航
    this.dom.pathParent?.addEventListener('click', () => this.navigatePath('parent'));
    this.dom.pathPrev?.addEventListener('click', () => this.navigatePath('prev'));
    this.dom.pathNext?.addEventListener('click', () => this.navigatePath('next'));
    this.dom.pathFindKey?.addEventListener('click', () => this.navigatePath('findKey'));
    this.dom.pathCopyValue?.addEventListener('click', () => this.actions.run('copyValue'));
    this.dom.pathText?.addEventListener('dblclick', () => void this.copyPath());
    this.dom.pathBar?.addEventListener('keydown', (e) => {
      if (e.target !== this.dom.pathBar) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.actions.run(e.shiftKey ? 'copyValue' : 'copyPath');
      } else if (['ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        this.navigatePath(e.key === 'ArrowUp' ? 'parent' : e.key === 'ArrowLeft' ? 'prev' : 'next');
      }
    });
    this.in.view.contentDOM.addEventListener('focus', () => this.onCursor('in', this.in.view.state.selection.main.head));
    this.out.view.contentDOM.addEventListener('focus', () => this.onCursor('out', this.out.view.state.selection.main.head));
    // 侧边栏被拖动改宽时重新裁剪，否则中段省略会按旧宽度算（AC-98）
    // v1.5 / D7：resize 高频触发，用 rAF 合并到下一帧 —— 原来
    // 每次 resize 都同步 fitPath（读 scrollWidth 强制重排），拖边缘会连续 reflow。
    window.addEventListener('resize', () => {
      if (this.resizeRaf) return;
      this.resizeRaf = window.requestAnimationFrame(() => {
        this.resizeRaf = 0;
        this.applyWideLayout(this.wideLayout);
        this.fitPath();
      });
    });

    // v1.5 / D26：拖文件进输入区（扩展页内 FileReader，零网络；文件只进内存）
    this.dom.editorIn.addEventListener('dragover', (e) => e.preventDefault());
    this.dom.editorIn.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      // 在编辑器内置的文件拖放处理之前接管，保证两个入口使用同一套限额与编码校验。
      e.preventDefault();
      e.stopPropagation();
      this.openLocalFiles(e.dataTransfer.files);
    }, true);

    bindFixbar(this.dom.fixbar, () => this.actions.run('review'));
  }

  private openCharacterCheck(): void {
    const version = this.inputVersion;
    const result = this.state;
    const sources: CharacterSource[] = [];
    const add = (pane: PathPane, text: string, json: boolean) => {
      const handle = pane === 'in' ? this.in : this.out;
      const doc = handle.view.state.doc;
      const current = () => version === this.inputVersion && handle.view.state.doc === doc &&
        (pane === 'in' || this.output === text && this.state === result);
      sources.push({
        label: pane === 'in' ? '输入原文' : '当前输出', text, json, current,
        reveal: where => {
          if (!current() || where.line > doc.lines) return;
          // 目标片段从不跨换行。按行取起点可直接适配 CRLF，不需要给大文本建立第二份位置索引。
          const at = doc.line(handle.coordinates().toEditorLine(where.line)).from + where.col;
          this.activePane = pane;
          handle.selectRange(at, at + where.end - where.start);
        },
      });
    };
    add('in', this.input, this.tab !== 'escape' && version === this.resultVersion && !!result?.strictJsonInput);
    if (this.output) add('out', this.output, this.tab !== 'escape' && result?.outputLang === 'json');
    showCharacterCheck(sources, this.activePane === 'out' && sources.length > 1 ? 1 : 0, activeMenuTrigger(this.dom.root));
  }

  private openReview(): void {
    const result = this.state;
    if (!result?.ir || this.dom.fixbar.hidden) return;
    const version = this.inputVersion;
    const source = this.input;
    const current = () => this.state === result && this.inputVersion === version;
    showReview(result, source, current, (position, before) => {
      if (!current() || position.decoded) return;
      this.activePane = 'in';
      if (position.range) {
        const coordinates = this.inputPathDocument?.coordinates ?? this.in.coordinates();
        const { start, end } = position.range;
        this.in.selectRange(coordinates.toEditor(start), coordinates.toEditor(end));
      } else {
        const doc = this.in.view.state.doc;
        if (position.line < 1 || position.line > doc.lines) return;
        const line = doc.line(this.in.coordinates().toEditorLine(position.line));
        if (position.col < 0 || position.col > line.length) return;
        const from = line.from + position.col;
        // 插入点及经过转义或裁剪的片段只移动光标。仅原文匹配时才选中整个片段。
        const length = before && !before.endsWith('…') && line.text.startsWith(before, position.col)
          ? before.length : 0;
        this.in.selectRange(from, from + length);
      }
    });
  }

  // ── v1.10 结构导航（FR-Y1～Y3） ────────────────────────────────────

  private currentPathSelection(): PathSelection | null {
    const selection = this.pathSelection;
    return selection && this.pathDocumentFor(selection.document.pane) === selection.document ? selection : null;
  }

  private navigatePath(how: 'parent' | 'prev' | 'next' | 'findKey'): void {
    const selection = this.currentPathSelection();
    if (!selection || selection.hit.segments.length === 0) return;
    const { document, hit: { segments } } = selection;
    const { ir } = document;
    let target: PathSegment[] | null = null;
    switch (how) {
      case 'parent': target = parentPath(segments); break;
      case 'prev': target = siblingPath(segments, -1, ir); break;
      case 'next': target = siblingPath(segments, 1, ir); break;
      case 'findKey': {
        const last = segments[segments.length - 1];
        if (last.kind !== 'key' || pathsWithKey(ir, last.key).length < 2) return;
        target = findNextKey(ir, last.key, segments);
        break;
      }
    }
    if (!target) return;
    const hit = pathHitFor(ir, target);
    if (hit) this.selectPathHit(document, hit);
  }

  private selectPathHit(document: PathDocument, hit: PathHit, focus = true): void {
    const handle = document.pane === 'in' ? this.in : this.out;
    const { start, end } = hit.span;
    const { coordinates, offset } = document;
    handle.selectRange(coordinates.toEditor(start + offset), coordinates.toEditor(end + offset), focus);
    this.activePane = document.pane;
    this.showPath(document, hit);
  }

  private syncPathNavButtons(): void {
    const { pathParent, pathPrev, pathNext, pathFindKey, pathCopyValue } = this.dom;
    const selection = this.currentPathSelection();
    const segments = selection?.hit.segments ?? [];
    const ir = selection?.document.ir;
    const canNav = segments.length > 0;
    if (pathParent) pathParent.disabled = !canNav;
    if (pathPrev) pathPrev.disabled = !ir || !siblingPath(segments, -1, ir);
    if (pathNext) pathNext.disabled = !ir || !siblingPath(segments, 1, ir);
    if (pathCopyValue) pathCopyValue.disabled = !selection;
    if (!pathFindKey) return;
    const last = segments[segments.length - 1];
    const count = ir && last?.kind === 'key' ? pathsWithKey(ir, last.key).length : 0;
    const label = count ? `查找下一处相同键，共 ${count} 处` : '查找下一处相同键';
    pathFindKey.disabled = count < 2;
    pathFindKey.textContent = count ? `同名 (${count})` : '同名';
    pathFindKey.title = label;
    pathFindKey.setAttribute('aria-label', label);
  }

  private async copyPathValue(): Promise<void> {
    const selection = this.currentPathSelection();
    if (!selection) return;
    const node = resolveSegments(selection.document.ir, selection.hit.segments);
    if (!node) return;
    const value = valueTextOf(node);
    const result = await copyStructureValue(value);
    if (this.currentPathSelection() !== selection) return;
    if (!result.ok && result.method === 'manual' && value) openStructureCopy(value, '手动复制当前值', this.dom.pathCopyValue);
    const label = this.isPreviousOutput(selection.document.pane) ? '上次输出的值' : '当前值';
    this.setStatus(result.ok ? '已复制' + label : result.message, result.ok ? 'ready' : 'error');
  }

  private openInputBatch(initialFiles?: readonly File[]): void {
    const version = this.inputVersion;
    const tab = this.tab;
    const current = () => version === this.inputVersion && tab === this.tab;
    const trigger = activeMenuTrigger(this.dom.root);
    openBatch(this.input, {
      trigger, current, initialFiles, explore: showBatchExplorer,
      reveal: (from, to) => {
        if (!current()) return;
        const coordinates = this.in.coordinates();
        this.in.selectRange(coordinates.toEditor(from), coordinates.toEditor(to));
      },
      replace: tab === 'escape' ? undefined : text => {
        if (current()) this.useJsonInput(text);
      },
    });
  }

  private useJsonInput(text: string, kind?: 'document'): void {
    this.panel.clear();
    this.setLocked(null);
    this.activePane = 'in';
    this.strippedPrefix = '';
    this.setInput(text);
    this.in.view.focus();
    this.feedback(kind === 'document' ? '已用内层 JSON 替换输入，可撤销恢复原文' : '已替换为 JSON 数组，可撤销恢复原文');
  }

  private openRedaction(): void {
    if (this.tab === 'escape') return;
    if (this.timer !== undefined) this.requestAutoRun();
    if (this.cancelJob) { this.feedback('正在处理，完成后可预览脱敏结果'); return; }
    const state = this.state;
    if (!state?.ir || !this.output || this.isPreviousOutput('out')) {
      this.feedback('请先成功处理当前文档，再预览脱敏结果');
      return;
    }
    const seq = this.autoRunSeq;
    const current = () => this.state === state && this.autoRunSeq === seq && !!this.output;
    const notes: string[] = [];
    if (state.fixes.length || state.sourceOffset || this.strippedPrefix) notes.push('按已解析的主体生成，可能包含修正，日志前缀不会带入。');
    if (this.panel.overrides().size) notes.push('类型调整仅体现在输出区。');
    const sources: RedactionSource[] = [{
      label: state.source === 'java' ? '解码后输入' : '输入',
      ir: state.ir,
      current,
      notice: notes.join(' '),
    }];
    const output = this.pathDocumentFor('out');
    if (output) sources.push({
      label: '输出',
      ir: output.ir,
      current: () => current() && this.pathDocumentFor('out') === output,
      notice: state.keyConflict ? '转换后存在键名冲突，请在分享前核对。' : undefined,
    });
    const trigger = activeMenuTrigger(this.dom.root);
    showRedaction(sources, this.activePane === 'out' && output ? 1 : 0, trigger);
  }

  private openStructureExplorer(guide?: StructureGuide): void {
    if (this.tab === 'escape' || this.structureExplorer?.el.open) return;
    const trigger = activeMenuTrigger(this.dom.root);
    trigger?.click();
    if (this.activePane === 'in' && this.timer !== undefined) this.requestAutoRun();
    if (this.cancelJob) {
      this.feedback('正在处理，完成后可查询结构');
      return;
    }
    const sources: StructureSource[] = [];
    const seq = this.autoRunSeq;
    const path = this.currentPathSelection();
    let preferred = 0;
    for (const pane of ['in', 'out'] as const) {
      const document = this.pathDocumentFor(pane);
      if (!document) {
        const decoded = this.decodedStructure(pane, seq);
        if (decoded) {
          if (pane === this.activePane) preferred = sources.length;
          sources.push(decoded);
        }
        continue;
      }
      const handle = pane === 'in' ? this.in : this.out;
      const { from, to, head } = handle.view.state.selection.main;
      const { source, text, ir, offset, coordinates } = document;
      const initialPath = path?.document === document
        ? path.hit.segments
        : locate(ir, text, coordinates.toSource(head) - offset)?.segments;
      if (pane === this.activePane) preferred = sources.length;
      sources.push({
        label: pane === 'in' ? '输入' : this.isPreviousOutput(pane) ? '输出（上次结果）' : '输出',
        ir,
        previous: this.isPreviousOutput(pane),
        notice: pane === 'in' && this.panel.overrides().size
          ? '当前选取输入中的解析值，类型调整仅体现在输出区。'
          : pane === 'in' && this.state?.fixes.length ? '基于输入的解析结果，包含已提示的修正。' : undefined,
        current: () => this.autoRunSeq === seq && this.pathDocumentFor(pane) === document,
        replace: (text, kind) => {
          if (seq !== this.autoRunSeq || this.pathDocumentFor(pane) !== document) return;
          this.useJsonInput(text, kind);
        },
        initialPath,
        selection: source.slice(coordinates.toSource(from), coordinates.toSource(to)),
        nodeText: (node, limit = Infinity) => text.slice(node.span.start, Math.min(node.span.end, node.span.start + limit)),
        revealRange: (start, end) => {
          if (seq !== this.autoRunSeq || this.pathDocumentFor(pane) !== document) return false;
          this.activePane = pane;
          handle.selectRange(coordinates.toEditor(offset + start), coordinates.toEditor(offset + end), false);
          return true;
        },
        reveal: (node) => {
          if (this.pathDocumentFor(pane) !== document) return false;
          this.selectPathHit(document, pathNodeHit(node), false);
          return true;
        },
        focusOrigin: () => handle.view.focus(),
      });
    }
    if (!sources.length) {
      this.setStatus(this.pathUnavailableReason(this.activePane) ?? '请先处理包含结构的文档', 'error');
      return;
    }
    const explorer = showStructureExplorer(sources, preferred, trigger, guide);
    this.structureExplorer = explorer;
    explorer.el.addEventListener('close', () => {
      if (this.structureExplorer === explorer) this.structureExplorer = null;
    }, { once: true });
  }

  private decodedStructure(pane: PathPane, seq: number): StructureSource | null {
    const input = pane === 'in';
    const result = this.state;
    if (input ? result?.source !== 'java' || !result.ir || !this.output : this.lastGoodLang !== 'java') return null;
    const handle = input ? this.in : this.out;
    const doc = handle.view.state.doc;
    if (!doc.length || doc.length > T2 * 2) return null;
    const text = input ? this.input : this.lastGoodOutput;
    const offset = input ? result?.sourceOffset ?? 0 : 0;
    const previous = this.isPreviousOutput(pane);
    const current = () => seq === this.autoRunSeq && handle.view.state.doc === doc && this.state === result;
    const coordinates = handle.coordinates();
    return decodedSource(text.slice(offset), input ? result?.ir : undefined, {
      label: input ? '输入' : previous ? '上次输出' : '输出',
      previous, current,
      notice: input && result?.fixes.length ? '包含已提示的修正。' : undefined,
      selection: handle.getSelectedText(),
      replace: (value, kind) => { if (current()) this.useJsonInput(value, kind); },
      focusOrigin: () => handle.view.focus(),
    }, (start, end) => {
      if (!current()) return false;
      this.activePane = pane;
      handle.selectRange(coordinates.toEditor(start + offset), coordinates.toEditor(end + offset), false);
      return true;
    });
  }

  private openLocalFiles(files?: FileList | null): void {
    if (!files?.length) return;
    if (files.length === 1) { void this.readLocalFile(files[0]); return; }
    this.fileReadId++;
    this.openInputBatch(Array.from(files));
  }

  /** v1.9 / X-6：本地文件读取的统一实现（拖入与文件选择共用，零网络） */
  private async readLocalFile(file: File): Promise<void> {
    const id = ++this.fileReadId;
    const version = this.inputVersion;
    const current = () => version === this.inputVersion && id === this.fileReadId;
    const result = await readLocalText(file, current);
    if (!result || !current()) return;
    if (result.ok) this.setInput(result.text);
    else if (result.reason === 'size') {
      this.setStatus('文件超过 20MB，为保住输入流畅度已拒收', 'error');
    } else this.setStatus('无法读取文件，请选择 UTF-8 文本文件，原输入已保留', 'error');
  }

  /** v1.9 / X-5：打开完整错误详情浮层（窄栏不再只能悬停 title） */
  private openErrorDetail(): void {
    if (!this.lastErrorText) return;
    if (this.errorEl) { this.errorEl.dismiss(); return; }
    const dialog = this.errorEl = createDialog('errdetail', '完整错误');
    const { el } = dialog;
    el.id = 'errorDetail';
    const card = document.createElement('div');
    card.className = 'errdetail__card';
    const head = document.createElement('div');
    head.className = 'errdetail__head';
    const strong = document.createElement('strong');
    strong.textContent = '完整错误';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn--ghost btn--xs';
    close.textContent = '关闭';
    head.append(strong, close);
    const pre = document.createElement('pre');
    pre.className = 'errdetail__text';
    pre.tabIndex = 0;
    pre.textContent = this.lastErrorText;
    card.append(head, pre);
    el.appendChild(card);
    const dismiss = dialog.dismiss = () => {
      if (this.errorEl === dialog) this.errorEl = null;
      dialog.close();
    };
    close.addEventListener('click', dismiss);
    el.addEventListener('click', (e) => { if (e.target === el) dismiss(); });
    containDialogFocus(el);
    if (this.state?.error || this.escapeRange) {
      const jump = document.createElement('button');
      jump.className = 'btn btn--ghost btn--xs';
      jump.textContent = '跳至错误';
      jump.onclick = () => { dismiss(); this.actions.run('error'); };
      head.insertBefore(jump, close);
    }
    dialog.show(close);
  }

  // ── v1.4 路径定位（FR-P1～P10） ────────────────────────────────────

  /** 光标事件入口（单击 / 双击 / 拖选 / 方向键），记录所属编辑器 */
  private onCursor(pane: PathPane, offset: number): void {
    this.activePane = pane;
    this.updatePath(pane, offset);
  }

  private updatePath(pane: PathPane, offset: number): void {
    if (this.tab === 'escape') return;
    const document = this.pathDocumentFor(pane);
    if (document) {
      const hit = locate(document.ir, document.text, document.coordinates.toSource(offset) - document.offset);
      if (hit) this.showPath(document, hit);
      // 仅保留同一个窗格和文档版本内经过分隔符时的路径。
      else if (this.pathSelection?.document !== document) this.clearPath();
      return;
    }
    const reason = this.pathUnavailableReason(pane);
    if (reason) this.showPathReason(reason);
    else this.clearPath();
  }

  /** 一次处理结束后按当前焦点重算 —— 输入内容变了，偏移对应的元素也变了 */
  private refreshPathForActive(source: string): void {
    if (this.tab === 'escape') return;
    const result = this.state;
    this.inputPathDocument = null;
    if (result?.ir && result.status !== 'error' && result.status !== 'timeout' && result.source !== 'java' && source === this.input) {
      const doc = this.in.view.state.doc;
      // 解析器剥离确认的日志前缀，节点偏移从日志主体开始。
      const offset = result.sourceOffset ?? 0;
      this.inputPathDocument = {
        pane: 'in', doc, source, text: source.slice(offset), ir: result.ir, offset,
        coordinates: this.in.coordinates(),
      };
    }
    const handle = this.activePane === 'in' ? this.in : this.out;
    if (!handle) return;
    this.updatePath(this.activePane, handle.view.state.selection.main.head);
  }

  private displayOutput(text: string): void {
    this.out.setDoc(text);
    // 编辑器已经替换文档，旧路径缓存不再命中，立即释放旧输出的整棵树。
    if (this.outPathCache?.doc !== this.out.view.state.doc) this.outPathCache = null;
  }

  private pathDocumentFor(pane: PathPane): PathDocument | null {
    if (this.tab === 'escape') return null;
    if (pane === 'in') {
      const document = this.inputPathDocument;
      return document && document.doc === this.in.view.state.doc && this.state?.ir === document.ir ? document : null;
    }
    const doc = this.out.view.state.doc;
    const lang = this.lastGoodLang;
    const cache = this.outPathCache;
    if (cache?.doc === doc && cache.lang === lang) return cache.document;
    if (!supportsPath(lang) || doc.length === 0) return null;
    const text = doc.toString();
    // 先过码点数闸门，再对显示中的输出重做解析。
    const oversized = doc.length > T2 && computeStats(text).chars > T2;
    const ir = oversized ? null : pathIrFor(text, lang);
    const document: PathDocument | null = ir
      ? { pane, doc, source: text, text, ir, offset: 0, coordinates: sourceCoordinates(text) }
      : null;
    this.outPathCache = { doc, lang, document, oversized };
    return document;
  }

  private pathUnavailableReason(pane: PathPane): string | null {
    if (pane === 'in') {
      const r = this.state;
      if (!r || this.in.view.state.doc.length === 0) return null;
      if (r.status === 'error' || r.status === 'timeout') return '语法错误，无法定位路径';
      if (r.source === 'java') return '该格式不支持路径定位';
      return null;
    }
    const doc = this.out.view.state.doc;
    if (doc.length === 0) return null;
    if (!supportsPath(this.lastGoodLang)) return '该格式不支持路径定位';
    if (this.outPathCache?.doc === doc && this.outPathCache.oversized) return '文档过大，输出区不提供路径';
    return null;
  }

  private showPath(document: PathDocument, hit: PathHit): void {
    if (this.pathSelection?.document !== document || this.pathSelection.hit.path !== hit.path) this.resetPathCopyLabel();
    this.pathSelection = { document, hit };
    if (this.dom.pathBar) this.dom.pathBar.hidden = false;
    this.pathHead = '$';
    this.setPathText(hit.path, false);
    const kind = this.dom.pathKind;
    if (kind) {
      kind.hidden = false;
      const label = hit.target === 'key' ? '键' : (KIND_LABEL[hit.valueKind] ?? '');
      kind.textContent = this.isPreviousOutput(document.pane) ? label + ' · 上次输出' : label;
    }
    if (this.dom.pathCopy) this.dom.pathCopy.disabled = false;
    // v1.10：路径变化时同步导航按钮可用态
    this.syncPathNavButtons();
  }

  private isPreviousOutput(pane: PathPane): boolean {
    return pane === 'out' && !this.dom.staleBadge.hidden;
  }

  private showPathReason(reason: string): void {
    this.pathSelection = null;
    this.pathHead = '';
    if (this.dom.pathBar) this.dom.pathBar.hidden = false;
    this.setPathText(reason, true);
    if (this.dom.pathKind) this.dom.pathKind.hidden = true;
    if (this.dom.pathCopy) this.dom.pathCopy.disabled = true;
    this.syncPathNavButtons();
    // 禁用态必须把「已复制」的临时文案收回，否则会出现
    //「路径条写着报错、按钮却写着已复制」的自相矛盾画面
    this.resetPathCopyLabel();
  }

  /** 清空（切 tab / 空文档）：回到占位态，且不保留任何可复制内容（FR-P9） */
  private clearPath(): void {
    this.pathSelection = null;
    this.pathHead = '';
    if (this.dom.pathBar) this.dom.pathBar.hidden = this.tab === 'escape';
    if (this.dom.pathNav) this.dom.pathNav.hidden = this.tab === 'escape';
    this.setPathText(PATH_PLACEHOLDER, true);
    if (this.dom.pathKind) this.dom.pathKind.hidden = true;
    if (this.dom.pathCopy) this.dom.pathCopy.disabled = true;
    this.syncPathNavButtons();
    this.resetPathCopyLabel();
  }

  private resetPathCopyLabel(): void {
    if (this.pathCopyTimer) {
      window.clearTimeout(this.pathCopyTimer);
      this.pathCopyTimer = undefined;
    }
    const btn = this.dom.pathCopy;
    if (!btn) return;
    btn.textContent = '复制';
    btn.classList.remove('btn--flash');
  }

  private setPathText(text: string, empty: boolean): void {
    const el = this.dom.pathText;
    if (!el) return;
    // 只对可见尾部做布局测量，复制始终取 hit.path 全文。
    if (text.length > 4096) {
      let start = text.length - 4096;
      if (text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++;
      this.pathShown = this.pathHead + '…' + text.slice(start);
      el.title = '路径过长，点击复制可获取完整路径';
    } else {
      this.pathShown = text;
      el.title = text;
    }
    el.classList.toggle('pathbar__path--empty', empty);
    this.fitPath();
  }

  /**
   * 溢出时中段省略 `$…userName`。
   *
   * 不能用 CSS 的 text-overflow：它保留开头、砍掉结尾，而路径**尾部才是最具体的
   * 那一段字段**，砍尾等于把有用信息全砍掉。切分按 Unicode 码点（与 FR-F4 同口径）。
   *
   * v1.5 / D7：由线性递减改为**二分查找**。保留的尾部越长文本越宽（单调），
   * 可二分求「不溢出的最大保留长度」—— 原来 O(n) 次写 DOM + 读 scrollWidth
   * （每次读都强制同步重排），长路径下光标每动一次就是几十次 reflow。
   */
  private fitPath(): void {
    const el = this.dom.pathText;
    if (!el) return;
    const text = this.pathShown;
    if (!text) return;
    el.textContent = text;
    const avail = el.clientWidth;
    // 未布局（jsdom / 首帧）时保留完整文本，绝不写出半截
    if (avail === 0) return;
    if (el.scrollWidth <= avail) return;
    const chars = [...text];
    const prefix = this.pathHead ? this.pathHead + '…' : '…';
    // 二分：找最大的 keep 使 prefix + 尾部 keep 个字符仍放得下
    let lo = 1;
    let hi = chars.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      el.textContent = prefix + chars.slice(chars.length - mid).join('');
      if (el.scrollWidth <= avail) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    el.textContent = best > 0 ? prefix + chars.slice(chars.length - best).join('') : prefix;
  }

  private async copyPath(): Promise<void> {
    const selection = this.currentPathSelection();
    if (!selection) return;
    const { path } = selection.hit;
    const res = await copyText(path);
    if (this.currentPathSelection() !== selection) return;
    const btn = this.dom.pathCopy;
    if (res.ok) {
      if (this.isPreviousOutput(selection.document.pane)) this.setStatus('已复制上次输出路径');
      if (!btn) return;
      btn.textContent = '已复制';
      btn.classList.remove('btn--flash');
      void btn.offsetWidth;
      btn.classList.add('btn--flash');
      if (this.pathCopyTimer) window.clearTimeout(this.pathCopyTimer);
      this.pathCopyTimer = window.setTimeout(() => {
        this.pathCopyTimer = undefined;
        btn.textContent = '复制';
        btn.classList.remove('btn--flash');
      }, 1200);
      return;
    }
    openStructureCopy(path, '手动复制路径', btn);
    this.setStatus(res.message, 'error');
  }

  // ── v1.5 全局快捷键（D27 / K1~K3） ────────────────────────────────

  /**
   * 全局键位（均在编辑器**外**仍可用）：
   *  Alt+1/2/3 直达 tab；Alt+T 打开标签页（panel 形态）；
   *  Alt+C 复制输出、Alt+S 下载、Alt+A 全选输出并聚焦
   *  （K2：CM6 的 Ctrl+A 只全选当前编辑器，两个编辑器同页时用它直达输出）。
   *  v1.7.2：Ctrl/Cmd+F 在焦点不在编辑器内时由全局兜底打开输入区查找面板
   *  （切 tab 后焦点停在 tab 按钮上的场景；编辑器内仍走 CM6 searchKeymap）。
   *  v1.5.1：主键位从 Mod+Shift+C/S/A 改为 Alt+…，因为前三者是 Chrome 保留键；
   *  旧键位仍作兼容保留。所有 Alt 组合按 e.code 判定（macOS Option 会改写 e.key）。
   *  Esc：先关对比浮层 / 自绘菜单；焦点不在编辑器内且为侧边栏形态时关闭侧边栏
   *  （K3：编辑器内的 Esc 保留 CM6 的「简化选区」语义，绝不抢）。
   *  v1.5.1：有输入时首次 Esc 只警告，3s 内再按一次才关，避免误触丢内容。
   */
  private bindGlobalKeys(): void {
    document.addEventListener('pointerdown', () => { this.escArmedAt = 0; }, true);
    document.addEventListener('keydown', (e) => {
      if (!this.dom.editorIn.isConnected || e.defaultPrevented || e.isComposing) return;
      if (this.errorEl || document.querySelector('dialog[open], #commandHelp')) return;
      if (this.compareEl) {
        if (e.key === 'Escape') {
          this.closeCompare();
          e.preventDefault();
        }
        return;
      }
      if (e.key !== 'Escape') this.escArmedAt = 0;
      const focused = document.activeElement;
      if (focused?.closest('input, textarea, select') && !focused.closest('.cm-content')) return;
      const action = this.actions.match(e);
      if (action) {
        e.preventDefault();
        this.actions.run(action.id);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey &&
          (e.code === 'KeyF' || e.key.toLowerCase() === 'f') && !focused?.closest('.cm-editor')) {
        e.preventDefault();
        this.actions.run('findIn');
        return;
      }
      if (e.key === 'Escape') {
        if (closeOpenSelect()) return;
        const focusInCm = (document.activeElement as HTMLElement | null)?.closest?.('.cm-editor');
        if (!focusInCm && this.opts.surface === 'panel') {
          e.preventDefault();
          if (e.repeat) return;
          // 关闭面板会卸载全部工作区，包括当前没有显示的 tab。
          const now = Date.now();
          const hasInput = this.input.length || Object.entries(this.workspaces)
            .some(([id, workspace]) => id !== this.tab && workspace.input.length > 0);
          if (hasInput && now - this.escArmedAt > 3000) {
            this.escArmedAt = now;
            this.setStatus('再按一次 Esc 关闭侧边栏（工作区输入将丢失）');
            return;
          }
          this.escArmedAt = 0;
          void closeSidePanel();
        }
      }
    });
  }

  /** K2 的出口：一键全选输出区并聚焦，方便直接 Ctrl+C 手动复制 */
  private selectAllOutput(): void {
    this.out.view.dispatch({ selection: { anchor: 0, head: this.out.view.state.doc.length } });
    this.out.view.focus();
  }

  // ── v1.5 片段（D26）：纯内存，绝不落盘（FR-H4） ──────────────────

  private compareEl: CompareDialog | null = null;

  private openCompare(): void {
    this.closeCompare();
    const input = this.in.getDoc();
    const output = this.output;
    if (input.length + output.length > MAX_COMPARE_CHARS) {
      this.setStatus(COMPARE_OVER_LIMIT);
      return;
    }
    if (!output) {
      this.setStatus('没有可对比的当前结果');
      return;
    }

    const inputLang = this.tab === 'escape'
      ? (this.escapeDir === 'encode' ? '纯文本' : '转义串')
      : FORMAT_LABEL[this.state?.source ?? this.locked ?? 'json'];
    const outputLang = this.tab === 'escape'
      ? (this.escapeDir === 'encode' ? '转义串' : '纯文本')
      : FORMAT_LABEL[this.lastGoodLang];
    const compareButton = this.dom.btnCompare;
    const active = document.activeElement;
    const trigger = activeMenuTrigger(this.dom.root) ??
      (active instanceof HTMLElement && active !== document.body ? active : compareButton);
    this.escArmedAt = 0;
    this.compareEl = openQuickCompare(
      { text: input, label: '输入', language: inputLang },
      { text: output, label: '输出', language: outputLang },
      { root: this.dom.root, trigger, onClose: () => this.closeCompare() },
    );
  }

  private openIndependentCompare(trigger?: HTMLElement | null, sample?: { left: string; right: string }): void {
    this.closeCompare();
    this.escArmedAt = 0;
    const active = document.activeElement;
    const restore = active instanceof HTMLElement && active !== document.body && !active.closest('#moreMenu')
      ? active : trigger;
    this.compareEl = openIndependentCompare(sample?.left ?? this.input, sample?.right ?? this.output, {
      sample: !!sample,
      root: this.dom.root,
      trigger: restore,
      onClose: () => this.closeCompare(),
    });
  }

  private closeCompare(): boolean {
    const compare = this.compareEl;
    if (!compare) return false;
    this.compareEl = null;
    compare.close();
    return true;
  }

  /** 切换 tab（FR-L1 / FR-L4 / FR-L3） */
  switchTab(id: TabId): void {
    // v1.6 / N16：对比浮层是上一个 tab 的输入/输出快照，切 tab 必须关掉，
    // 否则用户看到的是「旧通道的两列内容」且标题还写着当前状态。
    this.closeCompare();
    if (id === this.tab) {
      // v1.2：重复点同一 tab 也要收起动画，避免残留
      this.endBoot();
      return;
    }
    if (this.timer) window.clearTimeout(this.timer);
    this.workspaces[this.tab] = {
      editor: this.in.view.state, input: this.input, locked: this.locked, overrides: [...this.panel.overrides()],
      strippedPrefix: this.strippedPrefix, lastGoodOutput: this.lastGoodOutput, lastGoodLang: this.lastGoodLang,
    };
    this.tab = id;
    const workspace = this.workspaces[id];
    // v1.7 / FR-T1：转义 tab 是纯文本通道，输入区切「无高亮」档 → 无折叠点；
    // 其余 tab 用 python 档（默认）。折叠能力随 langExt 语言管线分流，不按 tab 特判。
    this.inputVersion++;
    this.in.activate(workspace?.input ?? '', workspace?.editor);
    this.in.setLang(id === 'escape' ? 'java' : 'python');
    this.setLocked(workspace?.locked ?? null);
    this.panel.clear();
    for (const [path, type] of workspace?.overrides ?? []) this.panel.setOverride(path, type);
    this.state = null;
    this.escapeOutput = '';
    this.escapeRange = undefined;
    this.lastGoodOutput = workspace?.lastGoodOutput ?? '';
    this.lastGoodLang = workspace?.lastGoodLang ?? 'json';
    // 恢复该 tab 原输入对应的前缀确认。
    this.strippedPrefix = workspace?.strippedPrefix ?? '';
    this.clearPrefixHint();
    this.endBoot();
    this.renderTabs();
    this.syncTabControls();
    void this.persist();
    this.requestAutoRun();
    // v1.4：切 tab 会把光标重置到 0，此时算出的路径不是用户的意图 —— 回到占位（AC-97）
    this.clearPath();
  }

  /** 渲染 tab 选中态（FR-L1 顺序固定，样式只切 aria-selected + class） */
  private renderTabs(): void {
    const map: Array<[HTMLElement | undefined, TabId]> = [
      [this.dom.tabFormat, 'format'],
      [this.dom.tabEscape, 'escape'],
      [this.dom.tabConvert, 'convert'],
    ];
    for (const [btn, id] of map) {
      if (!btn) continue;
      const on = id === this.tab;
      btn.classList.toggle('tab--on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    }
    this.syncChannel();
    this.syncTabControls();
  }

  /** v1.2：入场动画播完即摘掉 class，避免它一直参与后续重排 */
  private endBoot(): void {
    if (this.booted) return;
    this.booted = true;
    const root = this.dom.root;
    if (!root) return;
    window.setTimeout(() => root.classList.remove('is-booting'), 700);
  }

  /**
   * 按 tab 切换各控件的可见性。
   * 格式化 tab 隐藏目标选择器（目标恒等于来源，FR-A19）；
   * 转义 tab 隐藏来源/目标选择器（纯文本通道，无格式概念，FR-I1）。
   */
  private syncTabControls(): void {
    const isEscape = this.tab === 'escape';
    const isFormat = this.tab === 'format';
    // 转义结果始终是纯文本，空态和解码失败也不沿用上一通道的折叠槽。
    if (isEscape) this.out.setLang('java');
    this.dom.fmtSelect.hidden = isEscape;
    this.dom.resetAuto.hidden = isEscape || this.locked === null;
    // v1.5.1 / N07：转义 tab 是纯文本通道，来源标签与「手动锁定」徽标都得收起，
    // 否则会残留上一个 tab 的格式语义（或「待输入」这种无意义文案）。
    this.dom.fmtLabel.hidden = isEscape;
    this.dom.lockBadge.hidden = isEscape || this.locked === null;
    if (this.dom.targetSelect) this.dom.targetSelect.hidden = isEscape || isFormat;
    if (this.dom.targetSelect && !isEscape && !isFormat) {
      this.dom.targetSelect.value = this.target;
    }
    if (this.dom.escapeStyleSelect) {
      this.dom.escapeStyleSelect.hidden = !isEscape;
      const alias = this.escapeStyle === 'java' && !this.dom.escapeStyleSelect.querySelector('option[value="java"]');
      this.dom.escapeStyleSelect.value = alias ? 'json' : this.escapeStyle;
    }
    // FR-I5：方向二选一常驻显示，选中态一眼可见
    if (this.dom.escapeDirSeg) this.dom.escapeDirSeg.hidden = !isEscape;
    // v1.5 / D3：包裹外层引号只在转义 tab 显示
    if (this.dom.wrapQuotesWrap) this.dom.wrapQuotesWrap.hidden = !isEscape || this.escapeDir === 'decode';
    for (const key of ['stripQuotes', 'strictJson'] as const) {
      const control = this.dom.root?.querySelector<HTMLInputElement>('#' + key);
      if (!control) continue;
      control.checked = this[key];
      control.parentElement!.hidden = !isEscape || this.escapeDir !== 'decode' ||
        (key === 'strictJson' && this.escapeStyle !== 'json' && this.escapeStyle !== 'java');
    }
    const explorer = this.dom.root?.querySelector<HTMLButtonElement>('#btnExplorer');
    if (explorer) explorer.hidden = isEscape;
    const steps = this.dom.root?.querySelector<HTMLButtonElement>('#btnSteps');
    if (steps) steps.hidden = !isEscape;
    const redact = this.dom.root?.querySelector<HTMLButtonElement>('#btnRedact');
    if (redact) redact.hidden = isEscape;
    // v1.5.1 / N15：该开关只在 encode 分支生效（escapeText.ts:278），
    // decode 时禁用并说明，别让用户勾了却看不到任何效果。
    if (this.dom.wrapQuotes) {
      const usable = isEscape && this.escapeDir === 'encode';
      this.dom.wrapQuotes.disabled = !usable;
      this.dom.wrapQuotes.title = usable ? '' : '仅「增加转义」方向可包裹外层引号';
      this.dom.wrapQuotesWrap?.classList.toggle('is-disabled', !usable);
    }
    for (const [btn, dir] of [
      [this.dom.escapeDirDecode, 'decode'],
      [this.dom.escapeDirEncode, 'encode'],
    ] as Array<[HTMLElement | undefined, EscapeDir]>) {
      if (!btn) continue;
      const on = dir === this.escapeDir;
      btn.classList.toggle('seg__btn--on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    // 转义 tab 用「反向：xxx」替代「转换」—— 文案明确说出会变成哪个方向；
    // 非转义 tab：超大文本时恢复本名「转换」（实时转换已关，它是唯一入口），
    // 其余时候叫「重新转换」（实时转换已给出结果，它只是手动重跑）。D16。
    if (this.cancelJob) {
      this.dom.btnConvert.textContent = '停止处理';
      this.dom.btnConvert.title = '停止当前任务，保留原输入';
    } else if (isEscape) {
      this.dom.btnConvert.textContent = '切换方向';
      this.dom.btnConvert.title = '切换为' + ESCAPE_DIR_LABEL[oppositeDir(this.escapeDir)] + '，继续处理原输入';
    } else {
      this.dom.btnConvert.textContent = this.oversize ? '转换' : '重新转换';
      this.dom.btnConvert.title = '立即处理当前输入（Ctrl/Cmd+Enter）';
    }
    // v1.5 / D6：档位按钮仍只在格式化 tab；「美化/压缩」开放到转换 tab
    // （转换 tab 原先只能输出 2 空格缩进，压不成一行）。
    this.dom.btnFormat.hidden = !isFormat;
    this.dom.btnCompact.hidden = isEscape;
    if (isFormat) {
      const level = this.strict ? '严格' : '容错';
      const layout = this.compact ? '压缩' : '美化';
      this.setModeButton(this.dom.btnFormat, '档位：' + level, level);
      if (this.canMinify() && this.minify) this.setModeButton(this.dom.btnCompact, '恢复美化', '美化');
      else this.setModeButton(this.dom.btnCompact, '缩进：' + layout, layout);
    } else {
      // 转换 tab：单按钮直接切换（同一按钮来回按）
      const next = this.compact || (this.canMinify() && this.minify) ? '美化' : '压缩';
      this.setModeButton(this.dom.btnCompact, next, next);
    }
    // v1.11 / FR-Z3：最小化开关（仅 JSON 输出路径生效，转义 tab 隐藏）
    if (this.dom.btnMinify) {
      this.dom.btnMinify.hidden = !this.canMinify();
      this.dom.btnMinify.setAttribute('aria-pressed', String(this.minify));
      this.dom.btnMinify.textContent = this.minify ? '已最小化' : '最小化';
    }
    // v1.5 / D26：片段 / 对比在转义 tab 也可用（对比同样有意义：原文 vs 转义结果）
    if (this.dom.btnSnippet) this.dom.btnSnippet.hidden = false;
    if (this.dom.btnCompare) this.dom.btnCompare.hidden = false;
    for (const select of this.selects) select.sync();
    const arrow = this.dom.root?.querySelector<HTMLElement>('.detectbar__arrow');
    if (arrow) arrow.hidden = isFormat || isEscape;
    // v1.5 / D25：路径条在格式化与转换 tab 出现（转义 tab 是纯文本通道）；切出即隐藏并清空
    if (this.dom.pathBar) {
      this.dom.pathBar.hidden = isEscape;
      if (isEscape) this.clearPath();
    }
    if (this.dom.pathNav) this.dom.pathNav.hidden = isEscape;
    // v1.5 / D11：tabpanel 的 labelledby 动态指向当前选中的 tab
    const activeTabId = this.tab === 'format' ? 'tabFormat' : this.tab === 'escape' ? 'tabEscape' : 'tabConvert';
    for (const pane of [this.dom.paneIn, this.dom.paneOut]) {
      const title = pane?.querySelector('.pane__title')?.id;
      pane?.setAttribute('aria-labelledby', title ? activeTabId + ' ' + title : activeTabId);
    }
    // v1.5 / D1：格式化 tab 下 Map 来源的回退标签（run 里更新文案与显隐）
    this.syncSameTargetLabel();
    // v1.8：状态行模式说明 / 格式化输出提示
    this.syncModeMeta();
    this.syncTargetHint();
  }

  /** v1.5 / D1：格式化 tab 且来源为 Map 时，明示「→ Python 字面量」 */
  private syncSameTargetLabel(): void {
    const label = this.dom.sameTargetLabel;
    if (!label) return;
    const r = this.state;
    const show =
      this.tab === 'format' &&
      !!r &&
      r.status !== 'error' &&
      r.status !== 'timeout' &&
      r.source === 'map' &&
      r.sameTargetFallback === true;
    label.hidden = !show;
  }

  /** FR-K2：格式化 tab 的严格/容错档位切换 */
  toggleStrict(): void {
    this.strict = !this.strict;
    this.syncTabControls();
    void this.persist();
    this.requestAutoRun();
  }

  /** FR-I5：切换转义方向（去除转义 ⇄ 增加转义） */
  setEscapeDir(dir: EscapeDir): void {
    if (dir === this.escapeDir) {
      this.syncTabControls();
      return;
    }
    this.escapeDir = dir;
    this.syncTabControls();
    void this.persist();
    this.requestAutoRun();
  }

  /** FR-K4 / O-12：格式化 tab 的美化/压缩切换 */
  toggleCompact(): void {
    if (this.canMinify() && this.minify) {
      this.minify = false;
      this.compact = false;
    } else this.compact = !this.compact;
    this.syncTabControls();
    void this.persist();
    this.refreshOutput();
  }

  /** v1.11 / FR-Z3：真正最小化输出开关（独立于「压缩」，仅 JSON 目标生效） */
  toggleMinify(): void {
    if (!this.canMinify()) return;
    this.minify = !this.minify;
    this.syncTabControls();
    void this.persist();
    this.refreshOutput();
  }

  /** 统一维护「手动锁定」状态与判定条标记（FR-B5/B7/B10）
   *  v1.5 / D8：不再递增 prefsRevision —— 锁定来源不是持久化偏好，
   *  不应让迟到的 prefs 补齐整个作废。 */
  private setLocked(v: SourceFormat | null): void {
    this.locked = v;
    if (v !== null) this.dom.fmtSelect.value = v;
    this.dom.lockBadge.hidden = v === null;
    this.dom.resetAuto.hidden = v === null;
    if (this.dom.autoBadge) this.dom.autoBadge.hidden = v !== null;
    if (!this.dom.fmtLabel.hidden) {
      this.dom.fmtLabel.classList.toggle('is-locked', v !== null);
      this.dom.fmtLabel.classList.remove('is-idle');
    }
  }

  private async persist(): Promise<void> {
    // v1.5 / D8：prefsRevision 只在「显式偏好变更」时递增（persist 是唯一调用点），
    // applyPrefsWhenReady 靠它识别「prefs 已过期，不要覆盖用户的新选择」。
    this.prefsRevision++;
    this.opts.workspaceChanged?.();
    await savePrefs({
      splitRatio: this.splitRatio,
      compact: this.compact,
      minify: this.minify,
      tab: this.tab,
      target: this.target,
      strict: this.strict,
      escapeDir: this.escapeDir,
      wrapQuotes: this.wrapQuotes,
      hintWidth: this.hintWidthDismissed,
      wideLayout: this.opts.surface === 'tab' ? this.wideLayout : undefined,
      escapeStyle: this.escapeStyle,
      stripQuotes: this.stripQuotes,
      strictJson: this.strictJson,
    });
  }

  private endJob(): void {
    this.renderingDocument = undefined;
    if (!this.cancelJob) return;
    this.cancelJob();
    this.cancelJob = undefined;
    this.dom.paneOut?.removeAttribute('aria-busy');
    this.syncTabControls();
  }

  private invalidateResult(keepPanel = false): void {
    this.endJob();
    this.autoRunSeq++;
    this.escArmedAt = 0;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.clearPrefixHint();
    this.clearSuggestion();
    this.clearPath();
    this.inputPathDocument = null;
    this.state = null;
    this.escapeOutput = '';
    this.escapeRange = undefined;
    if (!keepPanel) this.panel.release();
    this.dom.fixbar.hidden = true;
    this.syncTargetHint();
    this.setButtons(false);
    this.dom.staleBadge.hidden = !this.lastGoodOutput;
    this.dom.editorOut.classList.toggle('is-stale', !!this.lastGoodOutput);
  }

  private schedule(): void {
    this.strippedPrefix = '';
    this.opts.workspaceChanged?.();
    this.invalidateResult();
    const text = this.input;
    const stats = this.in.getStats() ?? computeStats(text);
    if (!text.trim()) {
      this.panel.clear();
      this.setLocked(null);
    }
    const seq = this.autoRunSeq;
    const version = this.inputVersion;
    queueMicrotask(() => {
      if (version !== this.inputVersion) return;
      this.in.setHighlight(stats.chars <= T1);
      this.out.setHighlight(stats.chars <= T1);
    });
    if (this.guardOversize(text, stats)) return;
    this.updateStats(text, this.lastGoodOutput, stats);
    this.setStatus('待处理', 'pending');
    this.timer = window.setTimeout(() => {
      if (seq === this.autoRunSeq) this.run(text, stats);
    }, stats.chars > T1 ? 300 : 200);
  }

  private requestAutoRun(): void {
    this.opts.workspaceChanged?.();
    const text = this.input;
    this.autoRunSeq++;
    this.escArmedAt = 0;
    const stats = this.in.getStats() ?? computeStats(text);
    if (this.guardOversize(text, stats)) {
      this.in.setHighlight(false);
      this.out.setHighlight(false);
      return;
    }
    this.run(text, stats);
  }

  private guardOversize(text: string, stats: ConvertResult['stats']): boolean {
    this.oversize = stats.chars > T2;
    if (this.oversize) {
      this.invalidateResult();
      this.displayOutput(this.lastGoodOutput);
      this.updateStats(text, this.lastGoodOutput, stats);
      if (this.dom.emptyHints) this.dom.emptyHints.hidden = true;
      if (this.dom.emptyOut) this.dom.emptyOut.hidden = true;
      this.renderOversizeHint();
      this.setStatus('文本过大，已关闭实时转换', 'pending');
    } else {
      this.clearOversizeHint();
    }
    this.syncTabControls();
    return this.oversize;
  }

  private renderOversizeHint(): void {
    if (document.getElementById('oversizeBox')) return; // 大文本连续输入时只建一次
    const box = document.createElement('div');
    box.className = 'suggest';
    box.id = 'oversizeBox';
    box.setAttribute('role', 'status');
    box.innerHTML = SUGGEST_ICON;
    const tip = document.createElement('span');
    tip.className = 'suggest__tip';
    tip.textContent = '文本过大，已关闭实时转换。仍要转换吗？';
    box.appendChild(tip);
    const btn = document.createElement('button');
    btn.className = 'btn btn--ghost suggest__btn';
    btn.type = 'button';
    btn.textContent = '仍要转换';
    btn.addEventListener('click', () => {
      this.clearOversizeHint();
      this.setStatus('正在转换大文本…', 'processing');
      // v1.9 / X-2：绑定触发时的工作区与输入版本；快速换页 / 新输入后放弃，
      // 避免处理另一份文档。大文本转换放下一帧，先把「正在转换」画出来。
      const seq = ++this.autoRunSeq;
      const taskTab = this.tab;
      const taskVersion = this.inputVersion;
      const taskText = this.input;
      window.setTimeout(() => {
        if (seq !== this.autoRunSeq || taskTab !== this.tab || taskVersion !== this.inputVersion) return;
        this.run(taskText);
      }, 30);
    });
    box.appendChild(btn);
    this.mountBar(box);
  }

  private clearOversizeHint(): void {
    document.getElementById('oversizeBox')?.remove();
  }

  /** 执行一次处理：按当前 tab 分派到对应链路（FR-L1 / FR-L4） */
  run(text: string, stats = computeStats(text)): void {
    this.endJob();
    this.autoRunSeq++;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.dom.emptyOut) this.dom.emptyOut.hidden = true;
    if (this.tab === 'escape' ? !text : !text.trim()) {
      this.dom.root?.classList.remove('is-lite');
      this.in.setHighlight(true);
      this.out.setHighlight(true);
      this.state = null;
      this.escapeOutput = '';
      this.escapeRange = undefined;
      this.lastGoodOutput = '';
      this.strippedPrefix = '';
      this.renderEmpty();
      return;
    }

    // v1.5 / D12：有输入就撤掉空态示例层
    if (this.dom.emptyHints) this.dom.emptyHints.hidden = true;
    this.clearOversizeHint();

    const chars = stats.chars;

    // 性能降级（FR-G3）：关闭高亮，不重建编辑器（D-4）
    const highlightOn = chars <= T1;
    this.in.setHighlight(highlightOn);
    this.out.setHighlight(highlightOn);

    // v1.2：大文本时一并关掉装饰性动效（FR-G3/G4 精神：保住输入流畅度）
    this.dom.root?.classList.toggle('is-lite', !highlightOn);

    const request: TextRequest = this.tab === 'escape' ? {
      kind: 'escape', text, style: this.escapeStyle, dir: this.escapeDir,
      options: { wrapQuotes: this.wrapQuotes, stripQuotes: this.stripQuotes, strictJson: this.strictJson },
    } : {
      kind: 'convert', text,
      options: {
        force: this.locked,
        compact: this.compact,
        minify: this.minify,
        overrides: this.panel.overrides(),
        mapOverridesOnly: this.tab === 'format',
        timeoutMs: 3000,
        target: this.tab === 'format' ? 'same' : this.target,
        strictOnly: this.tab === 'format' && this.strict,
        strippedPrefix: this.strippedPrefix || undefined,
      },
    };
    this.dispatchRequest(text, stats, request);
  }

  /** FR-C7：仅改排版或字段类型时不再判定来源、分词或解析输入。 */
  private refreshOutput(): void {
    const document = this.renderingDocument ?? this.state;
    if (this.tab === 'escape' || !document?.ir || this.resultVersion !== this.inputVersion || this.timer !== undefined) {
      this.requestAutoRun();
      return;
    }
    this.endJob();
    this.autoRunSeq++;
    this.escArmedAt = 0;
    this.dispatchRequest(this.input, document.stats, {
      kind: 'render', document, prefix: this.strippedPrefix,
      options: {
        compact: this.compact, minify: this.minify, overrides: this.panel.overrides(),
        mapOverridesOnly: this.tab === 'format', timeoutMs: 3000,
      },
    });
  }

  private dispatchRequest(text: string, stats: ConvertResult['stats'], request: TextRequest): void {
    const render = (message: TextResult) => {
      if (message.kind === 'escape') {
        this.clearPrefixHint();
        this.renderEscape(text, stats, message.result);
      } else if (message.kind === 'convert') {
        this.renderConversion(text, message.result);
      }
    };
    if (stats.chars > T1) {
      this.invalidateResult(request.kind === 'render');
      const seq = this.autoRunSeq;
      this.cancelJob = startProcessJob(request, message => {
        if (seq !== this.autoRunSeq) return;
        this.endJob();
        render(message);
      }, reason => {
        if (seq !== this.autoRunSeq) return;
        this.endJob();
        this.panel.release();
        if (this.oversize) this.renderOversizeHint();
        this.setStatus(reason, 'error');
      });
      if (this.cancelJob) {
        if (request.kind === 'render') this.renderingDocument = request.document;
        // 切换工作区等待结果时，也只能展示当前工作区自己的上次输出。
        this.out.setLang(this.tab === 'escape' ? 'java' : this.lastGoodLang);
        this.displayOutput(this.lastGoodOutput);
        this.updateStats(text, this.lastGoodOutput, stats);
        this.dom.paneOut?.setAttribute('aria-busy', 'true');
        this.syncTabControls();
        this.setStatus('正在后台处理…', 'processing');
        return;
      }
    }
    render(processText(request));
  }

  private renderConversion(text: string, result: ConvertResult): void {
    this.state = result;
    this.resultVersion = text === this.input ? this.inputVersion : -1;
    if (this.tab === 'format' && result.source !== 'map' && result.ir) this.panel.clear();
    this.in.setLang(result.source === 'map' ? 'java' : result.source);
    this.syncTabControls();
    this.updateStats(text, result.status === 'error' || result.status === 'timeout' ? this.lastGoodOutput : result.output, result.stats);
    this.syncTargetHint();

    // 更新判定条
    this.setFmtLabel(FORMAT_LABEL[result.source]);
    this.dom.fmtSelect.value = result.source;
    for (const select of this.selects) select.sync();

    // 编辑器语言随**显示中的文本**切换：错误/超时态显示的是 lastGoodOutput，
    // 必须用 lastGoodLang 高亮；成功态才用本次结果的 outputLang。
    if (result.status === 'error') {
      this.out.setLang(this.lastGoodLang);
      // FR-D6/D7：高亮出错行 + 保留上一次成功结果置灰 + 禁用复制/下载
      if (!result.ir) this.panel.release();
      this.syncSameTargetLabel(); // v1.5 / D1：失败态不显示回退标签
      if (result.ir) this.renderTypePanel(result);
      this.displayOutput(this.lastGoodOutput);
      this.dom.staleBadge.hidden = !this.lastGoodOutput;
      this.dom.editorOut.classList.add('is-stale');
      this.setButtons(false);
      const e = result.error;
      const decoded = result.source === 'java' && e?.overridePath !== undefined;
      this.setStatus(e ? (decoded ? 'Java 解码后 · ' : '') + e.message : '解析失败', 'error');
      if (e && !decoded && !result.valueIndexOmitted && e.kind !== 'output_limit' && e.kind !== 'token_limit' && e.kind !== 'fix_limit') {
        this.in.highlightLine(this.in.coordinates().toEditorLine(e.line));
      } else this.in.clearHighlight();
      renderFixbar(this.dom.fixbar, null);
      this.renderSuggestion(text, result);
      // FR-D13：疑似日志前缀 → 给一键剥离入口（只在报错时建议，绝不自动剥）
      this.renderPrefixHint(result);
      // v1.4 / AC-99：输入区失去定位能力（提示原因并禁用复制），输出区仍是上次结果，可继续定位
      this.refreshPathForActive(text);
      return;
    }

    if (result.status === 'timeout') {
      this.out.setLang(this.lastGoodLang);
      this.displayOutput(this.lastGoodOutput);
      this.dom.staleBadge.hidden = !this.lastGoodOutput;
      this.dom.editorOut.classList.toggle('is-stale', !!this.lastGoodOutput);
      this.panel.release();
      this.clearPrefixHint();
      this.clearSuggestion();
      renderFixbar(this.dom.fixbar, null);
      this.setStatus('转换超时，建议用放大页面或拆分文本', 'error');
      this.setButtons(false);
      this.refreshPathForActive(text);
      return;
    }

    // 成功路径：清除失败态（AC-23 —— 用户补齐后角标移除、按钮解禁）
    this.lastGoodOutput = result.output;
    this.lastGoodLang = result.outputLang;
    this.out.setLang(result.outputLang);
    this.displayOutput(result.output);
    this.dom.staleBadge.hidden = true;
    this.dom.editorOut.classList.remove('is-stale');
    this.in.clearHighlight();
    this.setButtons(true);

    // 修正提示条（FR-D4/D5）
    renderFixbar(this.dom.fixbar, result);

    // 回退提示（FR-B11 / AC-48）
    if (result.fallbackFrom) {
      this.setStatus(`已按 ${FORMAT_LABEL[result.source]} 格式解析`);
    } else if (result.sameTargetFallback) {
      // v1.5 / D1：格式化 tab 下 Map 来源没有对应序列化器，回退 Python 输出。
      // 这是唯一一种「输出语言 ≠ 来源语言」的静默变化 —— 必须在状态条说破。
      this.setStatus(`Map.toString() 不作输出目标（有损），已按 Python 字面量输出`);
    } else {
      this.setStatus(result.fixes.length ? `已修正 · ${FORMAT_LABEL[result.outputLang]}` : `已完成 · ${FORMAT_LABEL[result.outputLang]}`);
    }

    this.clearSuggestion();
    this.clearPrefixHint();
    this.syncSameTargetLabel();

    // 类型面板（FR-C11 / D-2）
    this.renderTypePanel(result);
    // v1.4：结果换了，光标所在的元素可能也换了
    this.refreshPathForActive(text);
  }

  /**
   * 转义 tab 链路（FR-I1～I4）
   *
   * 【与转换链路的本质区别】这是**纯字符串**通道（文本 → 文本），
   * 不经过 IR —— 绝不尝试解析输入结构。
   */
  private renderEscape(text: string, stats: ConvertResult['stats'], res: EscapeResult): void {
    this.escapeOutput = res.output;
    this.escapeRange = !res.ok && text === this.input ? res.range : undefined;

    if (!res.ok) {
      // FR-I3：失败不返回部分结果，保留旧输出置灰 + 禁用复制/下载
      this.dom.typePanel.hidden = true;
      this.displayOutput(this.lastGoodOutput);
      this.dom.staleBadge.hidden = !this.lastGoodOutput;
      this.dom.editorOut.classList.add('is-stale');
      this.setButtons(false);
      const position = this.escapeRange;
      const message = res.error ?? '转义失败';
      if (position) this.in.highlightLine(this.in.coordinates().toEditorLine(position.line));
      else this.in.clearHighlight();
      this.setStatus(position ? '第 ' + position.line + ' 行第 ' + position.col + ' 列 · ' + message : message, 'error');
      renderFixbar(this.dom.fixbar, null);
      this.clearSuggestion();
      this.updateStats(text, this.lastGoodOutput, stats);
      return;
    }

    this.lastGoodOutput = res.output;
    this.displayOutput(res.output);
    this.dom.staleBadge.hidden = true;
    this.dom.editorOut.classList.remove('is-stale');
    this.in.clearHighlight();
    this.setButtons(!!res.output);
    renderFixbar(this.dom.fixbar, null);
    // FR-I6：剥了外层引号必须说出来，让操作可追溯
    this.setStatus((res.note ?? '已完成') + (res.output ? '' : ' · 结果为空字符串'));
    this.clearSuggestion();
    this.dom.typePanel.hidden = true;
    this.updateStats(text, res.output, stats);
  }

  private selectTypeValue(result: ConvertResult, slot: ValueSlot): void {
    const source = this.input;
    const offset = result.sourceOffset ?? 0;
    let { start, end } = slot.node.span;
    if (result.source === 'java') {
      const decoded = result.stats.chars <= T2 ? unwrapString(source.slice(offset)) : null;
      if (!decoded) {
        this.feedback('无法精确定位此 Java 转义串，请在类型面板核对原值');
        return;
      }
      start = decoded.origin.at(start);
      end = decoded.origin.at(end);
    }
    const positions = this.inputPathDocument?.coordinates ?? this.in.coordinates();
    this.activePane = 'in';
    this.in.selectRange(positions.toEditor(offset + start), positions.toEditor(offset + end));
  }

  private renderTypePanel(r: ConvertResult): void {
    // v1.5 / D20：类型调整开放到转换 tab 的所有来源。
    // overrides.ts 本来就是通用实现（对任意 IR 生效），原先只有 Map 有 UI 入口；
    // 「把 1 当字符串 '1'」在跨语言转换里同样是真实需求。
    // 格式化 tab 仍保持 Map 专属（同语言规范化没有类型歧义要修）。
    const allowed =
      this.tab === 'convert' ||
      (this.tab === 'format' && r.source === 'map');
    if (!allowed) {
      this.dom.typePanel.hidden = true;
      return;
    }
    this.panel.render(this.dom.typePanel, r, () => this.refreshOutput(), {
      current: () => (this.state ?? this.renderingDocument)?.ir === r.ir && this.resultVersion === this.inputVersion,
      locate: slot => this.selectTypeValue(r, slot),
    });
  }

  /**
   * FR-D10：解析失败且未手动锁定格式时，提示可切换来源格式并提供一键入口。
   * 建议来自 detect 打分（复用同一份 Token 流），不额外扫描。
   *
   * v1.5 / D5：格式化 tab 默认就是严格档，而最常见的修复其实是「切容错档」——
   * 原先建议条只会劝用户换来源格式。现在两条建议并列给出。
   */
  private renderSuggestion(text: string, r: ConvertResult): void {
    this.clearSuggestion();
    if (r.status !== 'error') return;

    const box = document.createElement('div');
    box.className = 'suggest';
    box.id = 'suggestBox';
    box.setAttribute('role', 'status');
    box.innerHTML = SUGGEST_ICON;
    let hasAny = false;

    if ((r.error?.kind === 'multiple_values' || r.error?.kind === 'token_limit') && /[\r\n]/.test(text)) {
      const batch = document.createElement('button');
      batch.type = 'button';
      batch.className = 'btn btn--ghost suggest__btn';
      batch.textContent = '打开批量处理';
      batch.title = '按行检查 NDJSON 或日志，保留当前输入';
      batch.addEventListener('click', () => { if (this.state === r) this.actions.run('batch'); });
      box.appendChild(batch);
      this.mountBar(box);
      return;
    }
    if (r.error?.kind === 'token_limit' || r.error?.kind === 'fix_limit') return;
    const outputLimit = r.error?.kind === 'output_limit';
    if (outputLimit && (this.compact || (this.minify && this.canMinify()))) return;
    if (r.error?.kind === 'value_index_limit' || outputLimit) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn--ghost suggest__btn';
      retry.textContent = outputLimit ? '压缩后重试' : '清除类型覆盖并重试';
      retry.addEventListener('click', () => {
        if (outputLimit) this.toggleCompact();
        else {
          this.panel.clear();
          this.refreshOutput();
        }
      });
      box.appendChild(retry);
      this.mountBar(box);
      return;
    }

    // 类型覆盖或序列化失败时来源已经解析成功；切换来源会掩盖实际问题。
    if (r.ir) return;
    if (this.tab === 'format' && this.strict) {
      const tip = document.createElement('span');
      tip.className = 'suggest__tip';
      tip.textContent = '严格档下任何偏差都报错：';
      box.appendChild(tip);
      const btn = document.createElement('button');
      btn.className = 'btn btn--ghost suggest__btn';
      btn.type = 'button';
      btn.textContent = '改用容错档重试';
      btn.title = '容错档会自动修复尾随逗号 / 单引号 / 裸键名等常见偏差';
      btn.addEventListener('click', () => {
        if (this.strict) this.toggleStrict(); // toggleStrict 内部会重跑
      });
      box.appendChild(btn);
      hasAny = true;
    }

    if (!this.locked) {
      const list = suggestFormats(text, r.source, 2, r.formatScores);
      if (list.length > 0) {
        const tip = document.createElement('span');
        tip.className = 'suggest__tip';
        tip.textContent = '可尝试手动切换来源格式：';
        box.appendChild(tip);
        for (const s of list) {
          const btn = document.createElement('button');
          btn.className = 'btn btn--ghost suggest__btn';
          btn.type = 'button';
          btn.textContent = s.label;
          btn.title = s.reason;
          btn.addEventListener('click', () => {
            this.dom.fmtSelect.value = s.format;
            this.setLocked(s.format);
            this.requestAutoRun();
          });
          box.appendChild(btn);
        }
        hasAny = true;
      }
    }

    if (hasAny) this.mountBar(box);
  }

  private clearSuggestion(): void {
    document.getElementById('suggestBox')?.remove();
  }

  /**
   * 把建议条挂成「工具栏上方的独立一条」。
   *
   * v1.4 自测发现：原先挂在 `.status` 里（inline-flex 且不换行），
   * 360px 下第二个建议按钮会被裁掉右半边。这是 v1.0 起就存在的布局缺陷，
   * 只是要「报错 + 未锁定来源 + 窄侧边栏」三个条件同时成立才会显形 ——
   * 因此历次三档宽度验收都没碰到。
   */
  private mountBar(box: HTMLElement): void {
    const toolbar = this.dom.statusMsg.closest('.toolbar');
    if (toolbar?.parentElement) {
      toolbar.parentElement.insertBefore(box, toolbar);
      return;
    }
    this.dom.statusMsg.parentElement?.insertBefore(box, this.dom.statusMsg);
  }

  /**
   * FR-D13：解析失败且疑似日志前缀 → 提供「剥离日志前缀后重试」一键入口。
   *
   * 只有用户点击才真的剥离；且剥离后必须显示被剥掉了什么（FR-D14），
   * 否则剥离本身又变成另一种静默行为。
   */
  private renderPrefixHint(r: ConvertResult): void {
    this.clearPrefixHint();
    // 已经剥离过还失败 → 不再劝一次，避免死循环
    if (!r.prefixHint || this.strippedPrefix) return;

    const box = document.createElement('div');
    box.className = 'suggest';
    box.id = 'prefixHintBox';
    box.setAttribute('role', 'status'); // v1.5 / D11：读屏可感知
    box.innerHTML = SUGGEST_ICON;

    const tip = document.createElement('span');
    tip.className = 'suggest__tip';
    tip.textContent = '这段开头像是日志前缀：';
    box.appendChild(tip);

    const code = document.createElement('code');
    code.className = 'suggest__code';
    code.textContent = clipHint(r.prefixHint.prefix);
    code.title = r.prefixHint.prefix;
    box.appendChild(code);

    const btn = document.createElement('button');
    btn.className = 'btn btn--ghost suggest__btn';
    btn.type = 'button';
    btn.textContent = '剥离后重试';
    btn.addEventListener('click', () => {
      this.strippedPrefix = r.prefixHint!.prefix;
      this.requestAutoRun();
    });
    box.appendChild(btn);

    this.mountBar(box);
  }

  private clearPrefixHint(): void {
    document.getElementById('prefixHintBox')?.remove();
  }

  private setButtons(enabled: boolean): void {
    // 临时的成功反馈属于上一次输出。切换输入、风格或处理状态时立即撤回。
    if (this.copyFeedbackTimer !== undefined) {
      window.clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = undefined;
      (this.dom.copyLabel ?? this.dom.btnCopy).textContent = '复制';
      this.dom.btnCopy.classList.remove('btn--flash');
    }
    // FR-E8：无有效输出时全部禁用；失败态仅「转换」可用（FR-D7）
    this.dom.btnCopy.disabled = !enabled;
    if (this.dom.btnCompare) this.dom.btnCompare.disabled = !enabled;
    this.dom.btnDownload.disabled = !enabled;
    for (const button of Array.from(this.dom.root?.querySelectorAll<HTMLButtonElement>('[data-action="reuse"]') ?? [])) {
      button.disabled = !enabled;
    }
    this.dom.btnFormat.disabled = false;
    this.dom.btnCompact.disabled = false;
    this.dom.btnConvert.disabled = false;
    const label = this.tab === 'escape' ? '下载 .txt' : downloadLabel(this.lastGoodLang);
    // v1.8：保留下载图标 —— 只改文字节点，绝不再 btn.textContent 清空子节点
    if (this.dom.downloadLabel) this.dom.downloadLabel.textContent = label;
    else this.dom.btnDownload.textContent = label;
    this.dom.btnDownload.title = label;
    this.dom.btnDownload.setAttribute('aria-label', label);
  }

  /**
   * v1.2：状态灯 —— 让「成功 / 报错 / 待输入」不用读文字也能看见。
   * 三态：无消息=灰（待机）、有消息=绿（就绪）、error=红（故障）。
   */
  private feedback(msg: string): void {
    if (this.dom.statusMsg.dataset.phase === 'ready') {
      this.setStatus(msg);
      return;
    }
    const note = document.createElement('div');
    note.className = 'action-feedback';
    note.setAttribute('role', 'status');
    note.textContent = msg;
    this.dom.root?.querySelector('.action-feedback')?.remove();
    this.dom.root?.append(note);
    window.setTimeout(() => note.remove(), 2500);
  }

  private setStatus(msg: string, kind: 'ready' | 'error' | 'pending' | 'processing' | 'idle' = 'ready'): void {
    if (this.errorEl && (kind !== 'error' || msg !== this.lastErrorText)) {
      this.errorEl.dismiss();
    }
    this.dom.statusMsg.textContent = msg;
    this.dom.statusMsg.dataset.phase = kind;
    // 320px 下长错误会被省略号截断；title 让悬停仍能读到完整文案。
    this.dom.statusMsg.title = msg;
    this.dom.statusMsg.classList.toggle('statusmsg--error', kind === 'error');
    // v1.9 / X-5：错误态公开完整文案与键盘入口
    if (kind === 'error') this.lastErrorText = msg;
    if (this.dom.btnErrorDetail) {
      // 任何错误都给键盘可达的完整详情入口：窄栏下即使文字不长也可能被省略号截断。
      this.dom.btnErrorDetail.hidden = kind !== 'error';
      this.dom.btnErrorDetail.title = msg;
    }

    const led = this.dom.statusLed;
    if (led) {
      led.classList.toggle('status__led--error', kind === 'error');
      led.classList.toggle('status__led--ok', kind === 'ready' && !!this.output);
      // v1.9 / X-3：状态相位可被测试与读屏识别（等待 / 处理中 / 就绪 / 失败）
      led.dataset.phase = kind;
    }
  }

  private renderEmpty(): void {
    this.inputPathDocument = null;
    this.displayOutput('');
    this.in.clearHighlight();
    this.dom.staleBadge.hidden = true;
    this.dom.editorOut.classList.remove('is-stale');
    this.setButtons(false);
    this.setStatus('粘贴内容即可自动转换', 'idle');
    this.dom.fixbar.hidden = true;
    this.dom.typePanel.hidden = true;
    this.clearSuggestion();
    this.clearPrefixHint();
    this.clearOversizeHint();
    this.clearPath();
    // v1.5 / D12：空态给一键示例，并撤掉判定条上误导性的「标准 JSON」默认值
    if (this.dom.emptyHints) {
      // v1.8.1：转义是纯文本通道，提示文案不能继续写「自动识别方言」
      const title = this.dom.emptyHints.querySelector<HTMLElement>('.emptyhints__title');
      const text = this.dom.emptyHints.querySelector<HTMLElement>('.emptyhints__text');
      if (title) title.textContent = this.tab === 'escape' ? '粘贴任意文本，按当前方向处理'
        : this.locked ? '粘贴内容，已锁定来源' : '粘贴内容，自动识别方言';
      if (text) text.textContent = this.tab === 'escape'
        ? '纯文本通道，不解析结构。可连续编解码。'
        : '也可以拖入本地文件，或选择示例试用';
      this.dom.emptyHints.hidden = !!this.input;
    }
    if (this.dom.emptyOut) {
      // v1.8.1：转义 tab 的输出不是「转换结果」
      this.dom.emptyOut.textContent = this.tab === 'escape' ? '转义结果会实时出现在这里' : '转换结果会实时出现在这里';
      this.dom.emptyOut.hidden = false;
    }
    if (this.dom.targetHint) this.dom.targetHint.hidden = true;
    if (!this.locked && this.dom.fmtSelect.dataset.emptyLabel) {
      this.dom.fmtSelect.selectedIndex = -1;
      this.selects.find(handle => handle.native === this.dom.fmtSelect)?.sync();
    }
    this.setFmtLabel('待输入');
    this.syncModeMeta();
    this.updateStats(this.input, '');
  }

  private outputCounts?: { text: string; stats: ConvertResult['stats'] };

  private updateStats(inText: string, outText: string, a = computeStats(inText)): void {
    if (this.outputCounts?.text !== outText) this.outputCounts = { text: outText, stats: computeStats(outText) };
    const b = this.outputCounts.stats;
    const highlightNotice = this.tab !== 'escape' && a.chars > T1 ? ' · 已关闭高亮（文本较大）' : '';
    const inStats = `行 ${a.lines} · 字符 ${a.chars}${highlightNotice}`;
    this.dom.statsIn.textContent = inStats;
    this.dom.statsIn.title = highlightNotice ? inStats : '';
    this.dom.statsOut.textContent = `行 ${b.lines} · 字符 ${b.chars}`;
  }

  private async handleCopy(): Promise<void> {
    // AC-39 精神：一律取程序产物，绝不取编辑器 DOM
    const payload = this.output;
    if (!payload) return;
    const seq = this.autoRunSeq;
    const res = await copyText(payload);
    if (seq !== this.autoRunSeq || this.output !== payload) return;
    if (res.ok) {
      const label = this.dom.copyLabel ?? this.dom.btnCopy;
      if (this.copyFeedbackTimer !== undefined) window.clearTimeout(this.copyFeedbackTimer);
      label.textContent = '已复制';
      // v1.2：整键闪一下信号色 —— 原来只改文字，反馈太弱
      this.dom.btnCopy.classList.remove('btn--flash');
      // 强制回流以重启动画（连续复制两次时第二下也要闪）
      void this.dom.btnCopy.offsetWidth;
      this.dom.btnCopy.classList.add('btn--flash');
      this.copyFeedbackTimer = window.setTimeout(() => {
        label.textContent = '复制';
        this.dom.btnCopy.classList.remove('btn--flash');
        this.copyFeedbackTimer = undefined;
      }, 2000);
      this.setStatus(res.message);
    } else {
      // FR-E6：失败时全选输出区，引导手动复制
      this.out.view.dispatch({ selection: { anchor: 0, head: this.out.view.state.doc.length } });
      this.out.view.focus();
      this.setStatus(res.message, 'error');
    }
  }

  /** C-1 / FR-F6：window.open，不用 chrome.tabs.create（AC-49 禁令） */
  private async handleEnlarge(): Promise<void> {
    if (this.enlarging) return;
    this.enlarging = true;
    if (this.dom.enlarge) this.dom.enlarge.disabled = true;
    let sessionId: string | undefined;
    const confirmation = new AbortController();
    const version = this.autoRunSeq;
    const prefs = this.prefsRevision;
    const current = () => version === this.autoRunSeq && prefs === this.prefsRevision;
    const changed = '交接期间输入或模式已更新，侧边栏已保留';
    const workspaces: Record<string, WorkspaceState> = {};
    for (const [id, workspace] of Object.entries(this.workspaces)) {
      if (id === this.tab) continue;
      workspaces[id] = { input: workspace.input, source: workspace.locked ?? undefined, locked: !!workspace.locked, overrides: workspace.overrides, strippedPrefix: workspace.strippedPrefix };
    }
    try {
      sessionId = crypto.randomUUID();
      const written = await writeSession({
        workspaces,
        strippedPrefix: this.strippedPrefix,
        input: this.input,
        minify: this.minify,
        stripQuotes: this.stripQuotes,
        strictJson: this.strictJson,
        source: this.locked ?? this.state?.source,
        locked: this.locked !== null,
        compact: this.compact,
        overrides: [...this.panel.overrides().entries()],
        // O-9：不带这三个，放大页会跳回默认 tab
        tab: this.tab,
        target: this.target,
        strict: this.strict,
        escapeStyle: this.escapeStyle,
        escapeDir: this.escapeDir,
        wrapQuotes: this.wrapQuotes,
      }, sessionId);
      if (!written) {
        this.setStatus('会话交接失败，当前输入已保留。大文件可先下载原文。', 'error');
        return;
      }
      if (!current()) {
        await discardSession(sessionId);
        this.setStatus(changed, 'error');
        return;
      }
      const receipt = waitForReceiver(sessionId, confirmation.signal);
      const opened = window.open(chrome.runtime.getURL('app.html') + '#' + sessionId, '_blank');
      if (!opened) {
        await discardSession(sessionId);
        this.setStatus('标签页未能打开，当前输入已保留', 'error');
        return;
      }

      // v1.3.1：新开标签页后必须关掉侧边栏，否则屏幕上同时存在两个扩展实例，
      // 侧边栏那份还白占 320~360px（用户实测反馈的问题 2）。
      // tab 形态本来就是整屏，没有面板可关。
      const received = await receipt;
      if (!received || !current()) {
        await discardSession(sessionId);
        this.setStatus(received ? changed : '未收到标签页接收确认，当前输入已保留', 'error');
        return;
      }
      if (this.opts.surface === 'panel') {
        await closeSidePanel(current);
        if (!current()) this.setStatus(changed, 'error');
      }
    } catch {
      if (sessionId) await discardSession(sessionId);
      this.setStatus('标签页交接失败，当前输入已保留', 'error');
    } finally {
      confirmation.abort();
      this.enlarging = false;
      if (this.dom.enlarge) this.dom.enlarge.disabled = false;
    }
  }

  /**
   * 宽度引导条的显隐（v1.3.1）
   *
   * Chrome 侧边栏宽度**没有 API**：默认约 360px、最小硬底约 320px，
   * 只能用户手动拖边缘，扩展既不能设置也不能让它随窗口自适应。
   * 所以「默认占 1/3」做不到，能做的是把这件事说清楚 + 给出一键升级的出口。
   */
  /** v1.9 / X-8：切换独立页的左右分栏；侧边栏形态永不进入分栏 */
  private toggleWideLayout(): void {
    if (this.opts.surface !== 'tab') return;
    this.applyWideLayout(!this.wideLayout);
    void this.persist();
  }

  private applyWideLayout(on: boolean): void {
    this.wideLayout = on && this.opts.surface === 'tab';
    const wide = this.wideLayout && window.innerWidth >= 900;
    this.dom.root?.classList.toggle('is-wide', wide);
    if (this.dom.btnWide) {
      this.dom.btnWide.hidden = this.opts.surface !== 'tab' || window.innerWidth < 900;
      this.dom.btnWide.setAttribute('aria-pressed', String(wide));
      this.dom.btnWide.textContent = wide ? '上下分区' : '左右并排';
    }
    this.dom.splitter?.setAttribute('aria-orientation', wide ? 'vertical' : 'horizontal');
    this.dom.splitter?.setAttribute('aria-label', wide ? '左右键调整输入和输出的宽度' : '上下键调整输入和输出的高度');
    if (this.dom.btnFocusOut) this.dom.btnFocusOut.hidden = !wide;
    this.applySplit(this.splitRatio);
  }

  private syncWidthHint(): void {
    const hint = this.dom.widthHint;
    if (!hint) return;
    // 只在侧边栏形态提示；标签页形态已是整屏，提示是噪音
    const show = this.opts.surface === 'panel' && !this.hintWidthDismissed;
    hint.hidden = !show;
  }

  /**
   * 按比例设置输入区高度。
   *
   * 两个要点：
   *  - 用 `setProperty` 而不是 `style.flex = ...`：内联样式的优先级高于样式表，
   *    形态切换时若不显式清除就会残留（v1.2 的隐患）。
   *  - 同时写 minHeight 兜底：`.pane` 是 flex:1 1 0，窄侧边栏下高度紧张时
   *    会被压到 0，输出区随之消失。
   */
  private applySplit(ratio: number): void {
    const splitter = this.dom.splitter;
    if (!splitter) return;
    const container = splitter.parentElement;
    const inPane = container?.querySelector('.pane--in') as HTMLElement | null;
    if (!inPane) return;
    const clamped = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ratio));
    const containerH = container?.clientHeight || this.dom.root?.clientHeight || 0;
    this.splitRatio = clamped;
    container?.style.setProperty('--split-columns', `${clamped}fr 7px ${1 - clamped}fr`);
    inPane.style.setProperty('flex', String(clamped));
    const outPane = container?.querySelector<HTMLElement>('.pane--out');
    outPane?.style.setProperty('flex', String(1 - clamped));
    splitter.setAttribute('aria-valuemin', String(SPLIT_MIN * 100));
    splitter.setAttribute('aria-valuemax', String(SPLIT_MAX * 100));
    splitter.setAttribute('aria-valuenow', String(clamped * 100));
    // 容器高度未知（jsdom / 首帧）时不写死 minHeight，避免 0 高度锁死布局
    if (containerH > 0) {
      inPane.style.setProperty(
        'min-height',
        `${Math.min(PANE_MIN_PX, Math.round(containerH * clamped * 0.5))}px`,
      );
    }
  }

  private startDrag(e: PointerEvent): void {
    const splitter = this.dom.splitter;
    if (!splitter) return;
    splitter.classList.add('is-dragging');
    const container = splitter.parentElement as HTMLElement;
    const wide = this.dom.root?.classList.contains('is-wide');
    const axis = wide ? 'clientX' : 'clientY';
    const size = wide ? 'width' : 'height';
    const start = e[axis];
    const startRatio = this.splitRatio;
    const span = Array.from(container.querySelectorAll('.pane'))
      .reduce((n, pane) => n + pane.getBoundingClientRect()[size], 0) || container.getBoundingClientRect()[size];
    const move = (ev: PointerEvent) => {
      const last = span > 0 ? startRatio + (ev[axis] - start) / span : startRatio;
      this.applySplit(last);
    };
    const up = () => {
      splitter.classList.remove('is-dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      void this.persist();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /**
   * splitter 键盘可达（a11y）：ArrowUp/Down 每次微调 5%，
   * Home/End 归到两端。tabindex="0" 早就有了，但一直没绑 keydown。
   */
  private bindSplitterKeys(): void {
    const splitter = this.dom.splitter;
    if (!splitter) return;
    splitter.addEventListener('keydown', (e) => {
      const cur = this.splitRatio;
      let next: number | null = null;
      const wide = this.dom.root?.classList.contains('is-wide');
      switch (e.key) {
        case wide ? 'ArrowLeft' : 'ArrowUp':
          next = cur - SPLIT_STEP;
          break;
        case wide ? 'ArrowRight' : 'ArrowDown':
          next = cur + SPLIT_STEP;
          break;
        case 'Home':
          next = SPLIT_MIN;
          break;
        case 'End':
          next = SPLIT_MAX;
          break;
        default:
          return;
      }
      e.preventDefault();
      this.applySplit(next);
      void this.persist();
    });
  }

  /** 供放大页与外部驱动（自动化测试）写入输入内容 */
  setInput(text: string): void {
    if (!text.trim()) { this.panel.clear(); this.setLocked(null); }
    if (this.input !== text) {
      this.strippedPrefix = '';
      this.inputVersion++;
    }
    this.suppressInput = true;
    try { this.in.setDoc(text); } finally { this.suppressInput = false; }
    this.requestAutoRun();
  }

  get input(): string {
    return this.in.getDoc();
  }

  /**
   * 页面级刷新快照（D23）：导出当前会话态供 app.ts 写入 sessionStorage。
   * 只存在于页面内存，绝不写 chrome.storage.local / session。
   */
  snapshotState(): RefreshSnapshot {
    const workspaces: Record<string, WorkspaceState> = {};
    for (const [id, w] of Object.entries(this.workspaces)) {
      if (id === this.tab) continue;
      workspaces[id] = { input: w.input, source: w.locked ?? undefined, locked: !!w.locked, strippedPrefix: w.strippedPrefix };
    }
    workspaces[this.tab] = {
      input: this.input, source: this.locked ?? undefined, locked: !!this.locked, strippedPrefix: this.strippedPrefix,
    };
    return {
      workspaces, tab: this.tab, target: this.target, strict: this.strict, compact: this.compact,
      minify: this.minify, wideLayout: this.wideLayout, escapeStyle: this.escapeStyle, escapeDir: this.escapeDir,
      wrapQuotes: this.wrapQuotes, stripQuotes: this.stripQuotes, strictJson: this.strictJson,
    };
  }

  /** 可交付的当前结果，失效时为空。 */
  get output(): string {
    if (this.tab === 'escape') return this.escapeOutput;
    if (!this.state || this.state.status === 'error' || this.state.status === 'timeout') return '';
    return this.state.output;
  }

  /** 当前 tab（FR-L1） */
  get currentTab(): TabId {
    return this.tab;
  }

  /** 程序化设置目标格式（FR-A17），供测试与放大页继承驱动 */
  setTarget(t: TargetFormat | 'auto'): void {
    this.target = t;
    if (this.dom.targetSelect) this.dom.targetSelect.value = t;
    this.requestAutoRun();
  }

  /** 程序化设置转义风格与方向（FR-I2 / FR-I5），供测试驱动 */
  setEscape(style: EscapeStyle, dir?: EscapeDir): void {
    this.escapeStyle = style;
    if (dir) this.escapeDir = dir;
    if (this.dom.escapeStyleSelect) this.dom.escapeStyleSelect.value = style;
    this.syncTabControls();
    this.requestAutoRun();
  }

  /** 当前转义方向（FR-I5），供测试与放大页继承校验 */
  get currentEscapeDir(): EscapeDir {
    return this.escapeDir;
  }
}

/** 剥离提示里的前缀片段截断，避免超长日志行撑爆布局 */
function clipHint(s: string): string {
  const one = s.replace(/\n/g, '\\n');
  return one.length > 40 ? one.slice(0, 40) + '…' : one;
}

/** SessionState 里的 source 是 string，需收窄为 SourceFormat */
function isSourceFormat(v: string): v is SourceFormat {
  return v === 'json' || v === 'python' || v === 'java' || v === 'map';
}

/** 持久化值可能是任意字符串（旧版本/被篡改），必须收窄后再用 */
function isTabId(v: string): v is TabId {
  return (TAB_ORDER as string[]).includes(v);
}

function isTargetOpt(v: string): v is TargetFormat | 'auto' {
  return v === 'auto' || v === 'json' || v === 'python' || v === 'java';
}

function isEscapeStyle(v: string): v is EscapeStyle {
  return (ALL_ESCAPE_STYLES as string[]).includes(v);
}

export type { FormatSuggestion };
