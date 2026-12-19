/**
 * CodeMirror 6 封装（Spike S-2 验证对象）
 *
 * 关键约束（评审 D-4）：
 *  - 关闭高亮不得重建编辑器 —— 用 Compartment 动态卸载，保住光标/undo/滚动状态
 *  - 输出区只读（FR-F9）
 *
 * v1.5 / D15：放弃 `basicSetup`，改用**白名单扩展**。
 * basicSetup 附带的 autocompletion（无 completion source，纯死重量）、
 * foldGutter（用户不知道的「意外功能」且从未造型）、rectangularSelection /
 * crosshairCursor / highlightSelectionMatches 一概不需要。
 * 新增任何扩展前先问一句「这台仪器上用户用得到吗」。
 *
 * v1.6 / E4：**恢复编辑器内查找** —— 白名单移除 searchKeymap 后只剩浏览器原生
 * Ctrl+F，而 CM6 是虚拟滚动，浏览器查找命中率很差（看不见的 DOM 根本不存在）。
 * 现用 CM6 Panel API 提供中文原文查找。正则仅在可终止的本地线程中执行。
 * 保留 searchKeymap 中的行号定位和多选命令。
 *
 * v1.7 / FR-T：**启用结构化节点折叠** —— v1.5 / D15 白名单不装折叠的定论是
 * 「用户不知道的意外功能且从未造型」；v1.6.0 交付后大文档浏览成为实测痛点，
 * 本次为它正式造型（折叠槽走铭牌视觉、占位符用 [+] 文本）后引入。
 * 与 E4 恢复 search 完全同构的**有意反转**，PRD v1.10 / §6 FR-T 已并入正文。
 * 折叠能力挂在 langExt() 语言管线上：json / python 档启用，无高亮档（转义
 * tab 纯文本）自然无折叠点 —— 无结构不折叠，与 FR-P8 同一原则。
 */

import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  gutter,
  GutterMarker,
  Decoration,
} from '@codemirror/view';
import {
  EditorState,
  Annotation,
  Compartment,
  StateEffect,
  StateField,
  RangeSet,
  RangeSetBuilder,
  type Extension,
} from '@codemirror/state';
import {
  indentOnInput,
  bracketMatching,
  syntaxHighlighting,
  HighlightStyle,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldEffect,
  unfoldEffect,
  foldable,
  foldedRanges,
} from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, invertedEffects, isolateHistory } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { controlMarks } from './controlMarks.js';
import { closeFind, findExtension, moveFind, openFind } from './findPanel.js';
import { originalInsertions } from './findState.js';
import { editorCoordinates, patchSource, restoreNewlines, snapshot, type EditorCoordinates, type EditorSource } from './editorSource.js';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { tags } from '@lezer/highlight';

/**
 * v1.8：DSH 代码着色。
 *
 * 颜色全部走 CSS 变量，因此切换 body.theme-dark 时不需要 reconfigure；
 * 这替代了原来的 oneDark —— 后者会把编辑器底色接管成 #282c34，并且
 * 深色语法色和 v1.8 的令牌层不是一套。
 */
const dshHighlight = HighlightStyle.define([
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--j-code-key)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--j-code-string)' },
  { tag: tags.number, color: 'var(--j-code-number)' },
  { tag: [tags.bool, tags.null, tags.keyword], color: 'var(--j-code-keyword)' },
  { tag: tags.comment, color: 'var(--j-code-comment)', fontStyle: 'italic' },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: 'var(--j-code-punct)' },
  { tag: tags.invalid, color: 'var(--danger)' },
]);

/**
 * 编辑器语言。
 * `java` 为 Java 转义字符串输出（FR-A18）—— 它是一整行字符串常量，
 * 套 JSON/Python 语法高亮都会误导，故映射为「无高亮」。
 */
export type EditorLang = 'json' | 'python' | 'java';

/**
 * v1.7 / FR-T1：折叠能力随语言管线分流。
 * json / python 档装 codeFolding + foldGutter（占位符 [+]，FR-T7）；
 * 无高亮档（java 转义串）不装 —— 无结构不折叠，与 FR-P8 同一原则。
 * foldGutter() 自带 codeFolding()（默认 ⋯ 占位符），这里显式传
 * codeFolding({ placeholderText: '[+]' }) 覆盖默认（FR-T7 决策）。
 */
function foldExtensions(): Extension[] {
  return [
    codeFolding({ placeholderText: '[+]' }),
    foldGutter({
      openText: '▾',
      closedText: '▸',
      domEventHandlers: {
        /** FR-T3：Alt+Click 手风琴 —— 折该节点 + 全部同级（CM6 默认不带，需自实现） */
        click: (view, line, event) =>
          (event as MouseEvent).altKey && toggleSiblingFolds(view, line.from, line.to),
      },
    }),
  ];
}

/**
 * FR-T3：与 CodeMirror 普通点击一致，优先识别该行已有的折叠区间。
 * 用同一批同级区间折叠和展开，点击组内任一节点都操作整组。
 */
function toggleSiblingFolds(view: EditorView, lineFrom: number, lineTo: number): boolean {
  const state = view.state;
  const folded = foldedRanges(state).iter(lineFrom);
  const closed = folded.value && folded.from <= lineTo ? { from: folded.from, to: folded.to } : null;
  const target = closed ?? foldable(state, lineFrom, lineTo);
  if (!target) return false;
  const effect = closed ? unfoldEffect : foldEffect;
  const siblings = collectSiblings(state, target);
  view.dispatch({ effects: siblings.map((range) => effect.of(range)) });
  return true;
}

/** 从最外层逐级进入包含目标的区间，返回与目标同一层的节点。 */
function collectSiblings(state: EditorState, target: { from: number; to: number }): Array<{ from: number; to: number }> {
  let siblings = collectTopRanges(state, 0, state.doc.length);
  let parent = siblings.find((range) => range.from < target.from && range.to > target.to);
  while (parent) {
    siblings = collectTopRanges(state, parent.from + 1, parent.to);
    parent = siblings.find((range) => range.from < target.from && range.to > target.to);
  }
  return siblings.some((range) => range.from === target.from && range.to === target.to)
    ? siblings
    : [target];
}

/** 收集 [from, to) 内互不嵌套的顶层可折叠区间（foldAll 同款扫描法） */
function collectTopRanges(state: EditorState, from: number, to: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let pos = from;
  while (pos < to) {
    const line = state.doc.lineAt(pos);
    const lineTo = Math.min(line.to, to);
    const range = foldable(state, Math.max(line.from, from), lineTo);
    if (range && range.to <= to) {
      out.push(range);
      pos = range.to + 1;
    } else {
      pos = line.to + 1;
    }
  }
  return out;
}

// 超长单行没有可折叠的跨行区间。禁用语法分析，避免每次键入都扫描整个字符串或标识符。
// 按 UTF-16 长度保守判断，超过 20 万码元必然超过 10 万码点的着色阈值。
const LONG_LINE_UNITS = 200_000;

function skipParser(doc: { lines: number; length: number }): boolean {
  return doc.lines === 1 && doc.length > LONG_LINE_UNITS;
}

/**
 * Chrome 对多行 insertText 可能逐行改写 contenteditable，再让 CM 从 DOM 还原编辑。
 * 大段插入直接形成一次可单独撤销的事务。超长单行上的单字符输入也可跳过整行反推。
 * 仅接受明确的原生插入，DOM、事件范围与编辑器选区必须一致。组合输入、自动更正、
 * 原生粘贴和多选仍分别走原有处理，确保输入法和剪贴板语义不变。
 */
function insertDirectly(event: InputEvent, view: EditorView): boolean {
  const { state } = view;
  const text = event.data;
  if (!text || event.inputType !== 'insertText' || !event.cancelable || event.defaultPrevented ||
      event.isComposing || view.compositionStarted || state.readOnly || !view.hasFocus ||
      state.selection.ranges.length !== 1 || !event.isTrusted || event.dataTransfer || !event.getTargetRanges) return false;
  const { from, to } = state.selection.main;
  const bulk = text.length >= 2048;
  if (!bulk && (!skipParser(state.doc) || from !== to || text.length > 2 || !/^[^\r\n]$/u.test(text))) return false;
  const ranges = event.getTargetRanges();
  const native = view.contentDOM.ownerDocument.getSelection();
  if (ranges.length > 1 || native?.rangeCount !== 1) return false;
  const { startContainer, startOffset, endContainer, endOffset } = native.getRangeAt(0);
  if (ranges.length && (ranges[0].startContainer !== startContainer || ranges[0].startOffset !== startOffset ||
      ranges[0].endContainer !== endContainer || ranges[0].endOffset !== endOffset)) return false;
  if (!view.contentDOM.contains(startContainer) || !view.contentDOM.contains(endContainer)) return false;
  try {
    if (view.posAtDOM(startContainer, startOffset) !== from || view.posAtDOM(endContainer, endOffset) !== to) return false;
  } catch { return false; }
  const insert = () => state.update(state.replaceSelection(text), {
    // 大段文字保留末行缩进。input.type 会触发 CM 自动修正行尾的右括号。
    userEvent: bulk ? 'input' : 'input.type', scrollIntoView: true,
    annotations: bulk ? [isolateHistory.of('full'), originalInsertions.of([{ from, to, insert: text }])] : [],
  });
  if (!state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, insert))) {
    view.dispatch(insert());
  }
  return true;
}

function singleLongLine(text: string): boolean {
  return text.length > LONG_LINE_UNITS && !/[\r\n]/.test(text);
}

function langExt(lang: EditorLang, plain = false): Extension[] {
  // CM 在每个文本片段之间检查括号扫描上限。一整行可构成一个片段，
  // 超长单行即使停用语言解析也会扫描至行尾。保留独立的自动补括号行为。
  if (plain) return lang === 'java' ? [] : foldExtensions();
  if (lang === 'json') return [bracketMatching(), json(), ...foldExtensions()];
  if (lang === 'python') return [bracketMatching(), python(), ...foldExtensions()];
  return [bracketMatching()]; // 无高亮档：无折叠点（FR-T1）
}

/** 错误行装饰：由 StateField 管理，绝不直接操作 DOM（CM6 会重排行元素） */
const setErrorLine = StateEffect.define<number | null>();

const errorLineField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setErrorLine)) return e.value;
    // 旧装饰带有绝对偏移。替换或清空文档时同一事务失效，防止越界。
    return tr.docChanged ? null : value;
  },
});

const errorLineDeco = EditorView.decorations.compute([errorLineField], (state) => {
  const ln = state.field(errorLineField);
  if (ln == null || ln < 1 || ln > state.doc.lines) return Decoration.none;
  const line = state.doc.line(ln);
  return Decoration.set([
    Decoration.line({ class: 'cm-errorLine' }).range(line.from),
    ...(line.length > 0
      ? [Decoration.mark({ class: 'cm-errorText' }).range(line.from, line.to)]
      : []),
  ]);
});

class ErrorGutterMarker extends GutterMarker {
  override toDOM(): Node {
    const el = document.createElement('span');
    el.className = 'cm-errorGutter';
    el.textContent = '●';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}
const errorMarker = new ErrorGutterMarker();

const errorGutter = gutter({
  class: 'cm-errorGutter-gutter',
  markers: (view) => {
    const ln = view.state.field(errorLineField);
    if (ln == null || ln < 1 || ln > view.state.doc.lines) return RangeSet.empty;
    const line = view.state.doc.line(ln);
    const b = new RangeSetBuilder<GutterMarker>();
    b.add(line.from, line.from, errorMarker);
    return b.finish();
  },
  initialSpacer: () => errorMarker,
});

export interface EditorHandle {
  view: EditorView;
  activate(doc: string, state?: EditorState): void;
  setDoc(text: string): void;
  getDoc(): string;
  getStats(): EditorSource['stats'];
  coordinates(): EditorCoordinates;
  getSelectedText(): string;
  selectRange(from: number, to: number, focus?: boolean): void;
  /** 动态开关语法高亮（D-4） */
  setHighlight(on: boolean): void;
  setLang(lang: EditorLang): void;
  /**
   * v1.7.2：聚焦编辑器并打开查找面板。
   *
   * 切 tab 后焦点留在 tab 按钮上，CM6 的 keymap 收不到 Ctrl+F；
   * 由控制器的全局键位兜底调用，避免「切 tab 后首次查找失效」。
   */
  openSearch(): void;
  /** v1.5 / D4：运行时切换深浅色主题（跟随系统），不重建编辑器 */
  setDark(on: boolean): void;
  /** 高亮错误行（M2-2） */
  highlightLine(line: number): void;
  clearHighlight(): void;
  destroy(): void;
}

// CM6 内部每个换行只占一个位置。仅当原文含 CR 时按行保存换行种类，
// 让原文、局部粘贴与撤销在 Base64 / 转义时仍使用原来的字节。
function lineEndings(text: string): string {
  if (!text.includes('\r')) return '';
  return text.replace(/[^\r\n]+|\r\n|\r|\n/g, part =>
    part === '\r\n' ? 'b' : part === '\r' ? 'r' : part === '\n' ? 'n' : '');
}

const restoreEndings = StateEffect.define<string>();
const fullSource = Annotation.define<string>();

export function createEditor(
  parent: HTMLElement,
  opts: {
    doc?: string;
    lang?: EditorLang;
    readOnly?: boolean;
    dark?: boolean;
    onChange?: (text: string) => void;
    /** v1.4：光标位置变化（单击 / 双击 / 拖选 / 方向键），供路径条跟随 */
    onCursor?: (offset: number) => void;
  } = {},
): EditorHandle {
  // v1.5：Compartment 移到编辑器实例局部 —— 原先是模块级共享，
  // 两个编辑器共用同一个键。虽然 Compartment 本身无状态、不会串台，
  // 但局部化后每个实例的生命周期一目了然。
  const editableCompartment = new Compartment();
  const languageCompartment = new Compartment();
  const highlightCompartment = new Compartment();
  const lang = opts.lang ?? 'json';
  const readOnly = opts.readOnly ?? false;
  const dark = opts.dark ?? false;

  let currentLang = lang;
  let highlightOn = true;

  let pasted = '';
  const endings = StateField.define<string>({
    create: () => lineEndings(opts.doc ?? ''),
    update(previous, tr) {
      for (const effect of tr.effects) if (effect.is(restoreEndings)) return effect.value;
      if (!tr.docChanged) return previous;
      const clipboard = tr.isUserEvent('input.paste') ? pasted : '';
      const edits = tr.annotation(originalInsertions);
      if (!previous && !clipboard.includes('\r') && !edits?.some(edit => edit.insert.includes('\r'))) return '';
      const doc = tr.startState.doc;
      const codes = previous || 'n'.repeat(doc.lines - 1);
      let next = '';
      let start = 0;
      let index = 0;
      tr.changes.iterChanges((from, to, _a, _b, inserted) => {
        next += codes.slice(start, doc.lineAt(from).number - 1);
        start = doc.lineAt(to).number - 1;
        const original = edits?.[index++]?.insert ?? clipboard;
        const raw = original && original.replace(/\r\n?/g, '\n') === inserted.toString()
          ? lineEndings(original) : '';
        next += raw || 'n'.repeat(inserted.lines - 1);
      }, !!edits);
      next += codes.slice(start);
      return /[rb]/.test(next) ? next : '';
    },
  });
  // 只跟随当前编辑状态，历史事务不携带整份原文。切换工作区一同恢复。
  const raw = StateField.define<EditorSource>({
    create: () => snapshot(opts.doc ?? '', readOnly),
    update(previous, tr) {
      if (!tr.docChanged) return previous;
      const full = tr.annotation(fullSource);
      if (full !== undefined) return snapshot(full, readOnly);
      const codes = tr.state.field(endings);
      return patchSource(previous, tr.startState.doc, tr.newDoc, tr.changes, tr.startState.field(endings), codes)
        ?? snapshot(restoreNewlines(tr.newDoc.toString(), codes, 0), readOnly);
    },
  });

  function clipboardText(text: string, state: EditorState): string {
    const codes = state.field(endings);
    if (!codes || !text.includes('\n')) return text;
    const ranges = state.selection.ranges.filter(range => !range.empty);
    if (!ranges.length) return text;
    // CM6 会将各个非空选区用默认换行拼接。只复原选区内部的原文换行。
    const chunks = ranges.map(range => state.sliceDoc(range.from, range.to));
    if (chunks.join(state.lineBreak) !== text) return text;
    return chunks.map((chunk, i) =>
      restoreNewlines(chunk, codes, state.doc.lineAt(ranges[i].from).number - 1)).join(state.lineBreak);
  }

  const extensions = [
    // v1.5 / D15 白名单：只装这台仪器真正用到的扩展
    lineNumbers(),
    highlightActiveLineGutter(),
    controlMarks,
    endings, raw,
    EditorView.clipboardOutputFilter.of(clipboardText),
    // v1.5.1 / N19：只读输出区不需要撤销栈。1M 文本每次 setDoc 都会往 history
    // 里塞一个巨型事务，纯浪费内存；输入区仍保留完整 undo/redo。
    ...(readOnly ? [] : [
      history(),
      invertedEffects.of(tr => {
        if (!tr.docChanged) return [];
        const before = tr.startState.field(endings);
        return before || tr.state.field(endings) ? [restoreEndings.of(before)] : [];
      }),
      EditorView.domEventHandlers({ beforeinput: insertDirectly }),
      EditorView.domEventObservers({
        paste(event) {
          pasted = event.clipboardData?.getData('text/plain') ?? '';
          queueMicrotask(() => { pasted = ''; });
        },
      }),
    ]),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    highlightCompartment.of(syntaxHighlighting(dshHighlight)),
    closeBrackets(),
    highlightActiveLine(),
    // v1.6 / E4：编辑器内查找（Ctrl/Cmd+F）。两个编辑器都能用，
    findExtension,
    EditorState.phrases.of({ 'Go to line': '跳至行', 'Go': '跳转', 'close': '关闭' }),
    // v1.5.1 / N04：刻意不装 indentWithTab —— 它会吃掉 Tab / Shift+Tab，
    // 键盘用户永远走不出编辑器。缩进仍可用 defaultKeymap 的 Mod-[ / Mod-]。
    keymap.of([
      { key: 'Mod-f', run: openFind, scope: 'editor find-panel' },
      { key: 'Control-f', run: openFind, scope: 'editor find-panel' },
      { key: 'Escape', run: closeFind, scope: 'editor find-panel' },
      ...['F3', 'Mod-g'].map(key => ({
        key, scope: 'editor find-panel', preventDefault: true,
        run: (view: EditorView) => moveFind(view, 'next'),
        shift: (view: EditorView) => moveFind(view, 'previous'),
      })),
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...(readOnly ? [] : historyKeymap),
      ...searchKeymap.filter(binding => !binding.scope?.includes('search-panel')),
      // v1.7 / FR-T4：折叠快捷键（CM6 默认：Ctrl-Shift-[ 折叠 / Ctrl-Shift-] 展开 /
      // Ctrl-Alt-[ 全折 / Ctrl-Alt-] 全展；macOS 上自动映射为 Cmd-Alt-[ 等）。
      // 与既有键位零冲突：全局 Alt+1/2/3/T/C/S/A、Ctrl+F、缩进 Mod-[/]、Tab 不拦截。
      ...foldKeymap,
    ]),
    errorLineField,
    errorLineDeco,
    errorGutter,
    EditorState.transactionExtender.of(tr => {
      if (!tr.docChanged || skipParser(tr.startState.doc) === skipParser(tr.newDoc)) return null;
      return { effects: languageCompartment.reconfigure(langExt(currentLang, skipParser(tr.newDoc))) };
    }),
    editableCompartment.of([EditorView.editable.of(!readOnly), EditorState.readOnly.of(readOnly)]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      tabindex: '0',
      'aria-label': readOnly ? '输出编辑器' : '输入编辑器',
      'aria-readonly': String(readOnly),
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && opts.onChange) {
        opts.onChange(u.state.field(raw).text);
      }
      // v1.4：光标移动即报告位置（FR-P3）。键盘方向键、点击、拖选都会触发。
      if (u.selectionSet && opts.onCursor) {
        opts.onCursor(u.state.selection.main.head);
      }
    }),
    /**
     * v1.4：**必须与 selectionSet 双挂**。
     *
     * CM6 在点击「光标已经在的位置」时不会产生 selectionSet ——
     * 只监听选择变化会漏掉「再点一次」，症状与「功能没做」一模一样。
     * mousedown 能直接拿到坐标对应的偏移，补上这个缺口。
     */
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (!opts.onCursor) return false;
        try {
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos != null) opts.onCursor(pos);
        } catch {
          // 布局尚未就绪（jsdom / 首帧）时静默跳过，绝不因此中断交互
        }
        return false; // 不阻止默认行为：选中、拖拽照常
      },
    }),
  ];

  const extensionsFor = (doc: string) => [
    extensions, languageCompartment.of(langExt(lang, singleLongLine(doc))),
  ];
  const view = new EditorView({
    state: EditorState.create({ doc: opts.doc ?? '', extensions: extensionsFor(opts.doc ?? '') }),
    parent,
  });
  view.dom.classList.toggle('cm-dark', dark);

  return {
    view,
    activate(doc, state) {
      // 恢复整个 EditorState，避免把切页记录进另一个工作区的撤销栈。
      view.setState(state ?? EditorState.create({
        doc, extensions: [extensionsFor(doc), endings.init(() => lineEndings(doc)), raw.init(() => snapshot(doc, readOnly))],
      }));
      currentLang = lang;
      highlightOn = true;
      view.dispatch({ effects: [
        languageCompartment.reconfigure(langExt(lang, skipParser(view.state.doc))),
        highlightCompartment.reconfigure(syntaxHighlighting(dshHighlight)),
      ] });
    },
    setDoc(text: string) {
      if (view.state.field(raw).text === text) return;
      // v1.7 / FR-T5：全量替换文档时折叠态自然重置（折叠区间映射到新文本即失效）。
      // CM6 foldState 是 StateField，事务按 changes 映射；整段替换时旧折叠区间
      // 收缩为零长被清理，无需显式 unfoldAll。
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        effects: [restoreEndings.of(lineEndings(text))],
        annotations: [isolateHistory.of('full'), fullSource.of(text)],
      });
    },
    getDoc() {
      return view.state.field(raw).text;
    },
    getStats() {
      return view.state.field(raw).stats;
    },
    coordinates() {
      const { state } = view;
      return editorCoordinates(state.field(raw), state.doc, state.field(endings));
    },
    getSelectedText() {
      const { state } = view;
      const chunks = state.selection.ranges.filter(r => !r.empty).map(r => state.sliceDoc(r.from, r.to));
      return clipboardText(chunks.join(state.lineBreak), state);
    },
    selectRange(from, to, focus = true) {
      const effects: StateEffect<unknown>[] = [];
      // 展开遮住选区起点的折叠，保留其他区域的折叠状态。
      foldedRanges(view.state).between(from, from, (start, end) => {
        if (start <= from && from < end) effects.push(unfoldEffect.of({ from: start, to: end }));
      });
      effects.push(EditorView.scrollIntoView(from, { y: 'center' }));
      // 以起点为光标，避免路径条在选区尾部命中右括号或分隔符。
      view.dispatch({ selection: { anchor: to, head: from }, effects });
      if (focus) view.focus();
    },
    openSearch() {
      // v1.7.2：先显式聚焦再开面板。切 tab 后焦点停在 tab 按钮时，
      // Ctrl+F 不会进入 CM6 keymap；仅 dispatch 面板而不管焦点，
      // 面板虽可能出现但输入框拿不到焦点，用户仍会以为查找没生效。
      view.focus();
      openFind(view);
    },
    setHighlight(on: boolean) {
      if (on === highlightOn) return;
      highlightOn = on;
      // 大文本停用着色，语法树继续给折叠槽提供结构。
      view.dispatch({
        effects: highlightCompartment.reconfigure(on ? syntaxHighlighting(dshHighlight) : []),
      });
    },
    setLang(next: EditorLang) {
      if (next === currentLang) return;
      currentLang = next;
      view.dispatch({
        effects: languageCompartment.reconfigure(langExt(next, skipParser(view.state.doc))),
      });
    },
    /**
     * v1.8：主题色全部由 CSS 变量驱动，切深浅色只切一个类，不重建编辑器
     * （保住 undo / 光标 / 折叠态）。原先的 oneDark theme compartment 已删除。
     */
    setDark(on: boolean): void {
      // v1.8：主题色全部由 CSS 变量驱动；这里只同步一个类，供宿主或
      // 未来的 CM 专属规则使用，不再重建主题 compartment。
      view.dom.classList.toggle('cm-dark', on);
    },
    /** 高亮错误行并滚动到视野内（M2-2） */
    highlightLine(line: number) {
      const total = view.state.doc.lines;
      if (total === 0) return;
      const ln = Math.min(Math.max(line, 1), total);
      view.dispatch({
        effects: setErrorLine.of(ln),
      });

    },
    clearHighlight() {
      view.dispatch({ effects: setErrorLine.of(null) });
    },
    destroy() {
      view.destroy();
    },
  };
}
