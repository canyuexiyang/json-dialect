import type { JVal } from '../core/ir.js';
import {
  formatPath, pathNodeAt, pathNodeChildCount, pathNodeChildren, pathNodeSegments, pathsWithKey,
  rootPathNode, valueKindOf, valueTextOf, type PathNode, type PathSegment,
} from '../core/path.js';
import { queryDocument } from '../core/query.js';
import { pointerFor } from '../core/pointer.js';
import { queryExamples, recursiveQuery } from '../core/queryExamples.js';
import { copyStructureValue, openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton, type ToolDialog } from './dialogs.js';
import { showRecordExport } from './recordExport.js';
import { showRecordTable } from './table.js';
import { showRedaction } from './redaction.js';
import { openBatch } from './batch.js';
import { embeddedSource, MAX_STRING_LAYERS, readEmbeddedJson } from './stringExplorer.js';
import { nodeLabel, nodePreview, previewPath, previewText, TYPE_LABEL } from './nodeText.js';
import './explorer.css';

export type StructureDialog = ToolDialog;
export interface StructureGuide {
  query: string;
  tool?: 'table' | 'inspect' | 'extract';
}

export interface StructureSource {
  label: string;
  ir: JVal;
  previous: boolean;
  notice?: string;
  current(): boolean;
  replace?(text: string, kind?: 'document'): void;
  /** 批次中的节点可追溯到整条记录，根数组则没有对应原文。 */
  recordLabel?(node: PathNode): string | undefined;
  initialPath?: readonly PathSegment[];
  selection: string;
  nodeText(node: JVal, limit?: number): string;
  reveal(node: PathNode): boolean;
  revealRange?(from: number, to: number): boolean;
  outerOnly?: boolean;
  focusOrigin(node: PathNode): void;
}

const ROW_HEIGHT = 32;
const OVERSCAN = 5;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function showStructureExplorer(
  sources: readonly StructureSource[],
  initialSource: number,
  trigger?: HTMLElement,
  guide?: StructureGuide,
): StructureDialog {
  const dialog = createDialog('structure-explorer', '结构浏览', trigger);
  const header = element('header', 'structure-explorer__header');
  const batch = sources.length === 1 && !!sources[0].recordLabel;
  const heading = element('h2', '', batch ? sources[0].label : '结构浏览');
  const sourceSelect = element('select', 'structure-explorer__field');
  sourceSelect.setAttribute('aria-label', '结构文档');
  sources.forEach(({ label }, index) => {
    const option = element('option', '', label);
    option.value = String(index);
    sourceSelect.append(option);
  });
  sourceSelect.value = String(initialSource);
  sourceSelect.hidden = batch;
  const close = makeButton('关闭', 'btn btn--ghost structure-explorer__close');
  close.addEventListener('click', dialog.close);
  const table = makeButton('表格', 'btn structure-explorer__table');
  const extract = makeButton('提取', 'btn structure-explorer__extract');
  extract.append(element('span', '', '结果'));
  extract.title = '预览、复制和下载全部匹配项';
  extract.hidden = true;
  header.append(heading, sourceSelect, table, extract, close);
  const layerBar = element('div', 'structure-explorer__layer');
  const outer = makeButton('返回外层', 'btn structure-explorer__outer');
  outer.title = '返回外层，恢复上一次查询和定位（Esc）';
  const location = element('span');
  const reuseLayer = makeButton('本层替换输入', 'btn structure-explorer__reuse');
  reuseLayer.title = '用本层 JSON 全文替换当前工作区输入。重置来源锁定和类型调整，可撤销恢复原文。';
  layerBar.append(outer, location, reuseLayer);
  layerBar.hidden = true;

  const form = element('form', 'structure-explorer__query');
  const queryLabel = element('label', 'structure-explorer__label', '路径');
  const input = element('input', 'structure-explorer__field');
  input.id = 'structure-query';
  input.type = 'search';
  input.placeholder = '$..id 或 /data/0';
  input.setAttribute('aria-label', 'JSONPath 或 JSON Pointer');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-describedby', 'structure-query-status');
  queryLabel.htmlFor = input.id;
  const submit = makeButton('查询', 'btn btn--primary');
  submit.type = 'submit';
  const help = makeButton('示例');
  help.setAttribute('aria-expanded', 'false');
  help.setAttribute('aria-controls', 'query-examples');
  const examples = element('div', 'structure-explorer__examples');
  examples.id = 'query-examples';
  examples.hidden = true;
  form.append(queryLabel, input, submit, help);
  const status = element('p', 'structure-explorer__status');
  status.id = 'structure-query-status';
  status.setAttribute('role', 'status');

  const grid = element('div', 'structure-explorer__grid');
  const browser = element('section', 'structure-explorer__browse');
  browser.setAttribute('aria-label', '结构导航');
  const treeTools = element('div', 'structure-explorer__toolbar');
  const expand = makeButton('展开全部');
  const collapse = makeButton('折叠全部');
  const depthLabel = element('label', 'structure-explorer__depth', '展开至');
  const depth = element('input', 'structure-explorer__field');
  depth.type = 'number';
  depth.min = '0';
  depth.step = '1';
  depth.value = '1';
  depth.setAttribute('aria-label', '展开层级');
  depthLabel.append(depth);
  const applyDepth = makeButton('应用');
  treeTools.append(expand, collapse, depthLabel, applyDepth);

  const resultTools = element('div', 'structure-explorer__toolbar');
  const back = makeButton('返回结构树');
  const previous = makeButton('上一项');
  const next = makeButton('下一项');
  const positionLabel = element('span', 'structure-explorer__position');
  positionLabel.setAttribute('aria-live', 'polite');
  resultTools.append(back, previous, next, positionLabel);

  const viewport = element('div', 'structure-explorer__viewport');
  viewport.tabIndex = 0;
  const canvas = element('div', 'structure-explorer__canvas');
  canvas.setAttribute('role', 'presentation');
  viewport.append(canvas);
  browser.append(treeTools, resultTools, viewport);

  const detail = element('section', 'structure-explorer__detail');
  detail.setAttribute('aria-label', '节点详情');
  const crumbs = element('nav', 'structure-explorer__crumbs');
  crumbs.setAttribute('aria-label', '路径面包屑');
  const fields = element('dl', 'structure-explorer__fields');
  const value = element('pre', 'structure-explorer__value');
  value.setAttribute('role', 'region');
  value.setAttribute('aria-label', '原文预览');
  value.tabIndex = 0;
  const buttons = element('div', 'structure-explorer__toolbar structure-explorer__actions');
  const goTo = makeButton('定位原文', 'btn btn--primary');
  const inspect = makeButton('查看内层 JSON', 'btn structure-explorer__inspect');
  inspect.title = '将字符串内容按严格 JSON 读取一层，不自动修改原文';
  const copyValue = makeButton('复制值');
  const copyPath = makeButton('复制路径');
  const copyPointer = makeButton('复制指针');
  copyPointer.classList.add('structure-explorer__pointer');
  const copyNode = makeButton('复制节点');
  const copySelection = makeButton('复制选区');
  copySelection.title = '复制打开结构浏览时的编辑器选区';
  const matching = makeButton('查看同名字段');
  const redact = makeButton('脱敏预览', 'btn btn--ghost structure-explorer__redact');
  const primary = element('div', 'structure-explorer__toolbar structure-explorer__primary');
  primary.append(goTo, inspect, copyValue);
  buttons.append(copyPath, copyPointer, copyNode, copySelection, matching, redact);
  detail.append(crumbs, primary, fields, value, buttons);
  grid.append(browser, detail);
  dialog.el.append(header, layerBar, form, examples, status, grid);

  let source = sources[initialSource];
  let root = rootPathNode(source.ir);
  let expandedDepth = 1;
  let expansion = new Map<PathNode, boolean>();
  let results: readonly PathNode[] | null = null;
  let rows: readonly PathNode[] = [];
  let selection = initialNode();
  let selectedIndex = -1;
  let queryTimer: number | undefined;
  let revision = 0;
  let pointer = pointerFor(selection);
  let parsing: (() => void) | undefined;
  const layers: ReturnType<typeof captureLayer>[] = [];

  function initialNode(): PathNode {
    return (source.initialPath && pathNodeAt(source.ir, source.initialPath)) || root;
  }

  function isExpanded(node: PathNode): boolean {
    return expansion.get(node) ?? node.depth < expandedDepth;
  }

  function openAncestors(node: PathNode): void {
    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) expansion.set(ancestor, true);
  }

  function renderWindow(): void {
    const rowTop = Math.floor(viewport.scrollTop / ROW_HEIGHT);
    const count = Math.ceil((viewport.clientHeight || ROW_HEIGHT * 10) / ROW_HEIGHT);
    const start = Math.max(0, rowTop - OVERSCAN);
    const end = Math.min(rows.length, rowTop + count + OVERSCAN + 1);
    const visible = document.createDocumentFragment();
    for (let index = start; index < end; index++) visible.append(renderRow(rows[index], index));
    // 保留滚出视口的活动行，供 aria-activedescendant 引用。
    if (selectedIndex >= 0 && (selectedIndex < start || selectedIndex >= end)) {
      visible.append(renderRow(rows[selectedIndex], selectedIndex));
    }
    canvas.style.blockSize = `${rows.length * ROW_HEIGHT}px`;
    canvas.replaceChildren(visible);
  }

  function renderRow(node: PathNode, index: number): HTMLElement {
    const row = element('div', 'structure-explorer__row');
    row.id = `structure-row-${index}`;
    row.dataset.index = String(index);
    row.style.insetBlockStart = `${index * ROW_HEIGHT}px`;
    row.setAttribute('role', results ? 'option' : 'treeitem');
    row.setAttribute('aria-selected', String(index === selectedIndex));
    const name = element('span', 'structure-explorer__name', results ? previewPath(node) : nodeLabel(node));
    const occurrence = node.segment?.kind === 'key' ? node.segment.occurrence : undefined;
    if (occurrence) {
      name.append(element('span', 'structure-explorer__occurrence', ` #${occurrence + 1}`));
    }
    if (!results) {
      row.style.setProperty('--indent', String(Math.min(16, node.depth)));
      row.setAttribute('aria-level', String(node.depth + 1));
      row.setAttribute('aria-posinset', String(node.index + 1));
      row.setAttribute('aria-setsize', String(node.parent ? pathNodeChildCount(node.parent) : 1));
      const caret = element('span', 'structure-explorer__caret');
      caret.setAttribute('aria-hidden', 'true');
      if (pathNodeChildCount(node)) {
        row.setAttribute('aria-expanded', String(isExpanded(node)));
        caret.dataset.toggle = '';
        caret.textContent = isExpanded(node) ? '▾' : '▸';
      }
      row.append(caret);
    } else {
      row.setAttribute('aria-posinset', String(index + 1));
      row.setAttribute('aria-setsize', String(rows.length));
    }
    row.append(name, element('span', 'structure-explorer__preview', nodePreview(node)));
    return row;
  }

  function renderDetails(): void {
    detail.hidden = selectedIndex < 0;
    if (detail.hidden) return;
    const lineage: PathNode[] = [];
    for (let node: PathNode | null = selection; node; node = node.parent) lineage.push(node);
    crumbs.replaceChildren(...lineage.reverse().map((node) => {
      const crumb = makeButton(nodeLabel(node), 'btn btn--ghost structure-explorer__crumb');
      crumb.title = previewPath(node);
      if (node === selection) crumb.setAttribute('aria-current', 'location');
      crumb.addEventListener('click', () => {
        input.value = '';
        input.removeAttribute('aria-invalid');
        status.textContent = '';
        chooseTreeNode(node, true);
        viewport.focus();
      });
      return crumb;
    }));
    crumbs.scrollLeft = crumbs.scrollWidth;
    const segment = selection.segment;
    const occurrences = segment?.kind === 'key' ? pathsWithKey(source.ir, segment.key).length : 0;
    const path = previewPath(selection);
    pointer = pointerFor(selection);
    copyPointer.disabled = !pointer.ok;
    copyPointer.title = pointer.ok ? '复制 JSON Pointer，根节点和控制字符使用 URI 片段' : pointer.reason;
    const metadata = [
      ['字段', nodeLabel(selection)],
      ['类型', TYPE_LABEL[valueKindOf(selection.node)]],
      ['路径', path],
      ['指针', pointer.ok ? previewText(pointer.copyText, 600) : pointer.reason],
    ];
    const origin = source.recordLabel?.(selection);
    if (origin) metadata.push(['来源', origin]);
    if (occurrences) metadata.push(['同名', `${occurrences} 处`]);
    fields.replaceChildren(...metadata.flatMap(([term, definition]) => [
      element('dt', '', term),
      element('dd', '', definition),
    ]));
    const previewLimit = 1800;
    const preview = source.nodeText(selection.node, previewLimit);
    value.textContent = preview + (selection.node.span.end - selection.node.span.start > previewLimit ? '\n…' : '');
    matching.disabled = occurrences < 2;
    goTo.disabled = !!source.recordLabel && !origin;
    goTo.textContent = source.recordLabel ? '返回记录' : source.outerOnly ? '定位外层' : '定位原文';
    goTo.title = source.recordLabel ? origin ?? '请先选择一条成功记录或其字段。' : source.outerOnly ? '无法精确还原转义位置，只能定位到包含本层的原始字符串。' : '';
    inspect.hidden = selection.node.k !== 'str' || source.previous;
    copySelection.hidden = !!layers.length || !!source.recordLabel;
    copySelection.disabled = !source.selection;
    redact.disabled = source.previous || !source.current();
    redact.textContent = results ? '脱敏匹配项' : selection.parent ? '按路径脱敏' : '脱敏预览';
    redact.title = '将当前路径加入脱敏规则，同一路径下的同名字段会一起处理';
  }

  /** 查询结果可以来自不同层级。树视图则取所选节点所在的最近一层对象数组。 */
  function tableArray(): PathNode | undefined {
    if (results && results.length !== 1) return;
    for (let node: PathNode | null = selection; node; node = node.parent) {
      if (node.node.k === 'arr' && node.node.items[0]?.k === 'obj') return node;
      if (results) return;
    }
  }

  function renderSelection(scroll: boolean, reveal: boolean): void {
    stopParsing();
    const array = tableArray();
    table.hidden = !array && results?.[0]?.node.k !== 'obj';
    table.disabled = source.previous || !source.current();
    table.title = array ? '查看数组 ' + previewPath(array) : '以表格查看全部匹配的对象';
    extract.hidden = results === null;
    extract.disabled = !results?.length || source.previous || !source.current();
    extract.title = source.previous
      ? '上次结果仅供查看，请先处理当前输入'
      : '预览、复制和下载全部匹配项';
    treeTools.hidden = results !== null;
    resultTools.hidden = results === null;
    viewport.setAttribute('role', results ? 'listbox' : 'tree');
    const pointerMode = input.value.startsWith('/') || input.value.startsWith('#');
    viewport.setAttribute('aria-label', !results ? '文档结构树' : pointerMode ? 'JSON Pointer 匹配项' : 'JSONPath 匹配项');
    if (selectedIndex >= 0) {
      viewport.setAttribute('aria-activedescendant', `structure-row-${selectedIndex}`);
      if (scroll) {
        const top = selectedIndex * ROW_HEIGHT;
        const height = viewport.clientHeight || ROW_HEIGHT * 10;
        if (top < viewport.scrollTop) viewport.scrollTop = top;
        else if (top + ROW_HEIGHT > viewport.scrollTop + height) viewport.scrollTop = top + ROW_HEIGHT - height;
      }
      if (reveal && !source.reveal(selection)) status.textContent = '文档已变更，请重新打开结构浏览';
    } else viewport.removeAttribute('aria-activedescendant');
    previous.disabled = selectedIndex <= 0;
    next.disabled = selectedIndex < 0 || selectedIndex >= rows.length - 1;
    positionLabel.textContent = selectedIndex < 0 ? '0 项' : `${selectedIndex + 1} / ${rows.length}`;
    renderWindow();
    renderDetails();
  }

  function setIndex(index: number, reveal = true): void {
    if (index < 0 || index >= rows.length) return;
    if (!source.previous && selectedIndex !== index) status.textContent = '';
    if (selectedIndex !== index) detail.scrollTop = 0;
    selection = rows[index];
    selectedIndex = index;
    renderSelection(true, reveal);
  }

  function rebuildTree(reveal = false): void {
    const visible: PathNode[] = [];
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      visible.push(node);
      if (!isExpanded(node)) continue;
      const children = pathNodeChildren(node);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
    while (selection.parent && !visible.includes(selection)) selection = selection.parent;
    results = null;
    rows = visible;
    selectedIndex = rows.indexOf(selection);
    renderSelection(true, reveal);
  }

  function chooseTreeNode(node: PathNode, reveal = false): void {
    selection = node;
    openAncestors(node);
    rebuildTree(reveal);
  }

  function setDepth(limit: number): void {
    expansion.clear();
    expandedDepth = limit;
    rebuildTree();
  }

  function closeExamples(): void {
    help.setAttribute('aria-expanded', 'false');
    examples.hidden = true;
  }

  function captureLayer(text: string) {
    return {
      text, source, root, expansion, expandedDepth, depth: depth.value, selection, selectedIndex,
      results, rows, query: input.value, scroll: viewport.scrollTop, detail: detail.scrollTop,
    };
  }

  function stopParsing(): void {
    if (!parsing) return;
    parsing();
    parsing = undefined;
    inspect.textContent = '查看内层 JSON';
    status.textContent = '';
  }

  function syncLayer(): void {
    revision++;
    closeExamples();
    window.clearTimeout(queryTimer);
    queryTimer = undefined;
    grid.inert = false;
    grid.removeAttribute('aria-busy');
    input.removeAttribute('aria-invalid');
    status.textContent = '';
    layerBar.hidden = !layers.length;
    sourceSelect.hidden = batch || !!layers.length;
    location.textContent = source.label;
    location.title = source.label + '。路径从本层的 $ 开始。';
    reuseLayer.hidden = !source.replace || (source.ir.k !== 'arr' && source.ir.k !== 'obj');
    reuseLayer.disabled = source.previous || !source.current();
  }

  function returnToOuter(): void {
    const saved = layers.pop();
    if (!saved) return;
    stopParsing();
    ({ source, root, expansion, expandedDepth, selection, selectedIndex, results, rows } = saved);
    depth.value = saved.depth;
    input.value = saved.query;
    syncLayer();
    renderSelection(false, true);
    viewport.scrollTop = saved.scroll;
    detail.scrollTop = saved.detail;
    renderWindow();
    inspect.focus({ preventScroll: true });
  }

  outer.addEventListener('click', returnToOuter);
  inspect.addEventListener('click', () => {
    if (parsing) { stopParsing(); status.textContent = '已停止读取字符串。'; return; }
    const node = selection;
    if (queryTimer !== undefined || selectedIndex < 0 || node.node.k !== 'str' || source.previous) return;
    if (!source.current()) { status.textContent = '文档已变更，请重新打开结构浏览'; return; }
    if (layers.length >= MAX_STRING_LAYERS) {
      status.textContent = '已查看 ' + MAX_STRING_LAYERS + ' 层，请复制值后单独处理。';
      return;
    }
    const text = node.node.value;
    const token = ++revision;
    parsing = readEmbeddedJson(text, result => {
      parsing = undefined;
      inspect.textContent = '查看内层 JSON';
      if (!dialog.el.open || token !== revision || selection !== node) return;
      if (!source.current()) { status.textContent = '文档已变更，请重新打开结构浏览'; return; }
      if (!result.ok) { status.textContent = result.message; return; }
      layers.push(captureLayer(text));
      source = embeddedSource(source, node, text, result.ir, layers.length);
      root = rootPathNode(source.ir);
      expansion = new Map();
      expandedDepth = 1;
      depth.value = '1';
      input.value = '';
      syncLayer();
      chooseTreeNode(root, true);
      detail.scrollTop = 0;
      input.focus();
    });
    if (parsing) {
      inspect.textContent = '停止读取';
      status.textContent = '正在读取本层 JSON…';
    }
  });
  reuseLayer.addEventListener('click', () => {
    const current = layers.at(-1);
    if (!current || source.previous || reuseLayer.hidden || !source.current()) return;
    dialog.close();
    source.replace?.(current.text, 'document');
  });

  function applyQuery(): void {
    closeExamples();
    revision++;
    grid.inert = false;
    grid.removeAttribute('aria-busy');
    window.clearTimeout(queryTimer);
    queryTimer = undefined;
    input.removeAttribute('aria-invalid');
    status.textContent = '';
    if (!input.value.trim()) {
      chooseTreeNode(selection);
      return;
    }
    try {
      results = queryDocument(source.ir, input.value);
      if (!results.length) status.textContent = '没有匹配项，请检查键名或下标';
      else if (source.previous) status.textContent = '上次结果仅供查看，请先处理当前输入再提取';
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      input.setAttribute('aria-invalid', 'true');
      status.textContent = error.message;
      results = [];
    }
    rows = results;
    viewport.scrollTop = 0;
    selectedIndex = rows.length > 0 ? 0 : -1;
    if (selectedIndex >= 0) {
      const retained = rows.indexOf(selection);
      selection = rows[retained < 0 ? 0 : retained];
      selectedIndex = retained < 0 ? 0 : retained;
    }
    renderSelection(true, true);
  }

  function toggle(node: PathNode): void {
    expansion.set(node, !isExpanded(node));
    rebuildTree();
  }

  function locateSelected(): void {
    if (selectedIndex < 0 || goTo.disabled) return;
    if (!source.reveal(selection)) {
      status.textContent = '文档已变更，请重新打开结构浏览';
      return;
    }
    dialog.close();
    source.focusOrigin(selection);
  }

  async function copy(text: string, label: string, trigger: HTMLButtonElement): Promise<void> {
    if (queryTimer !== undefined || selectedIndex < 0) return;
    if (!source.current()) {
      status.textContent = '文档已变更，请重新打开结构浏览';
      return;
    }
    const token = revision;
    const node = selection;
    const result = await copyStructureValue(text);
    if (!dialog.el.open || token !== revision || node !== selection || !source.current()) return;
    status.textContent = result.ok ? `已复制${label}` : result.message;
    if (!result.ok && result.method === 'manual' && text) openStructureCopy(text, `手动复制${label}`, trigger);
  }

  grid.addEventListener('click', event => {
    if (queryTimer === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  sourceSelect.addEventListener('change', () => {
    if (layers.length) return;
    stopParsing();
    source = sources[Number(sourceSelect.value)];
    detail.scrollTop = 0;
    root = rootPathNode(source.ir);
    selection = initialNode();
    expansion.clear();
    expandedDepth = 1;
    depth.value = '1';
    viewport.scrollTop = 0;
    applyQuery();
  });
  input.addEventListener('input', () => {
    stopParsing();
    closeExamples();
    revision++;
    window.clearTimeout(queryTimer);
    input.removeAttribute('aria-invalid');
    status.textContent = '';
    if (!input.value) { applyQuery(); return; }
    // 防抖期间旧命中不可继续操作，包括复制、定位与批量提取。
    extract.disabled = table.disabled = true;
    grid.inert = true;
    grid.setAttribute('aria-busy', 'true');
    queryTimer = window.setTimeout(applyQuery, 180);
  });
  help.addEventListener('click', () => {
    if (!examples.hidden) { closeExamples(); return; }
    if (queryTimer !== undefined) applyQuery();
    help.setAttribute('aria-expanded', 'true');
    examples.hidden = false;
    const guide = element('p', '', 'JSONPath 用 $ 表示根，[*] 选择各项，[-1] 取末项，.. 查找同名键。JSON Pointer 以 / 或 # 开头，~0 表示 ~，~1 表示 /。');
    examples.replaceChildren(guide);
    for (const { label, expression } of queryExamples(selection)) {
      const sample = makeButton(label, 'btn btn--ghost btn--sm');
      sample.append(element('code', '', expression));
      sample.title = expression;
      sample.addEventListener('click', () => { input.value = expression; applyQuery(); input.focus(); });
      examples.appendChild(sample);
    }
  });
  dialog.el.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && (!examples.hidden || parsing || layers.length)) {
      event.preventDefault();
      event.stopPropagation();
      if (!examples.hidden) { closeExamples(); help.focus(); }
      else if (parsing) stopParsing();
      else returnToOuter();
    }
  }, true);
  // 批次已在对话框内，提取结果只可复制或下载，避免递归打开批次或覆盖主编辑器。
  function reuseActions(current: () => boolean) {
    const replace = source.replace;
    if (!replace) return {};
    return {
      replace(text: string) {
        if (!current()) return;
        dialog.close();
        replace(text);
      },
      batch(text: string) { if (current()) openBatch(text, { label: '提取结果', current }); },
    };
  }

  table.addEventListener('click', () => {
    if (queryTimer !== undefined || table.hidden || source.previous || selectedIndex < 0) return;
    const array = tableArray();
    const records = array ? pathNodeChildren(array) : results;
    if (!records?.length) return;
    const token = revision;
    const selected = selection;
    const current = () => dialog.el.open && revision === token && selection === selected && source.current();
    if (!current()) { status.textContent = '文档已变更，请重新打开结构浏览'; return; }
    showRecordTable({
      records,
      outerOnly: source.outerOnly,
      recordLabel: source.recordLabel,
      label: source.label + ' · ' + (array ? previewPath(array) : previewText(input.value)),
      notice: source.notice,
      nodeText: source.nodeText,
      current,
      ...reuseActions(current),
      inspect: (node, locate) => {
        if (!current()) return;
        if (locate) {
          if (source.reveal(node)) { dialog.close(); source.focusOrigin(node); }
          return;
        }
        input.value = '';
        selection = node;
        applyQuery();
        source.reveal(node);
        viewport.focus();
      },
    }, table);
  });
  extract.addEventListener('click', () => {
    if (queryTimer !== undefined || source.previous || !results?.length) return;
    const token = revision;
    const records = results;
    const current = () => dialog.el.open && revision === token && results === records && source.current();
    if (!current()) { status.textContent = '文档已变更，请重新打开结构浏览'; return; }
    showRecordExport({
      title: '提取匹配项',
      label: source.label + ' · ' + previewText(input.value),
      notice: source.notice,
      fileStem: 'matches',
      records,
      current,
      ...reuseActions(current),
    }, extract);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    applyQuery();
  });
  expand.addEventListener('click', () => setDepth(Infinity));
  collapse.addEventListener('click', () => setDepth(0));
  const applyLevel = () => {
    if (!Number.isSafeInteger(depth.valueAsNumber) || depth.valueAsNumber < 0) {
      status.textContent = '请输入大于或等于 0 的整数层级';
      return;
    }
    status.textContent = '';
    setDepth(depth.valueAsNumber);
  };
  applyDepth.addEventListener('click', applyLevel);
  depth.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    applyLevel();
  });
  back.addEventListener('click', () => {
    input.value = '';
    applyQuery();
    viewport.focus();
  });
  previous.addEventListener('click', () => setIndex(selectedIndex - 1));
  next.addEventListener('click', () => setIndex(selectedIndex + 1));
  goTo.addEventListener('click', locateSelected);
  copyValue.addEventListener('click', () => void copy(valueTextOf(selection.node), '值', copyValue));
  copyPath.addEventListener('click', () => void copy(formatPath(pathNodeSegments(selection)), '路径', copyPath));
  copyPointer.addEventListener('click', () => {
    if (pointer.ok) void copy(pointer.copyText, 'JSON Pointer', copyPointer);
  });
  copyNode.addEventListener('click', () => void copy(source.nodeText(selection.node), '节点', copyNode));
  copySelection.addEventListener('click', () => void copy(source.selection, '选区', copySelection));
  redact.addEventListener('click', () => {
    if (queryTimer !== undefined || source.previous || selectedIndex < 0 || !source.current()) return;
    const token = revision;
    const selected = selection;
    const path = results ? input.value : !selected.parent ? ''
      : pointer.ok ? pointer.copyText : formatPath(pathNodeSegments(selected));
    const current = () => dialog.el.open && token === revision && selected === selection && source.current();
    showRedaction([{ label: source.label, ir: source.ir, notice: source.notice, current }], 0, redact, path);
  });
  matching.addEventListener('click', () => {
    const segment = selection.segment;
    if (segment?.kind !== 'key') return;
    input.value = recursiveQuery(segment.key);
    applyQuery();
    viewport.focus();
  });
  viewport.addEventListener('click', (event) => {
    if (!(event.target instanceof HTMLElement)) return;
    const row = event.target.closest<HTMLElement>('.structure-explorer__row');
    if (!row) return;
    const index = Number(row.dataset.index);
    if (event.target.hasAttribute('data-toggle')) toggle(rows[index]);
    else setIndex(index);
    viewport.focus();
  });
  viewport.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || selectedIndex < 0) return;
    switch (event.key) {
      case 'ArrowUp': setIndex(selectedIndex - 1); break;
      case 'ArrowDown': setIndex(selectedIndex + 1); break;
      case 'Home': setIndex(0); break;
      case 'End': setIndex(rows.length - 1); break;
      case 'ArrowLeft':
        if (results) return;
        if (pathNodeChildCount(selection) && isExpanded(selection)) toggle(selection);
        else if (selection.parent) setIndex(rows.indexOf(selection.parent));
        break;
      case 'ArrowRight':
        if (results || !pathNodeChildCount(selection)) return;
        if (!isExpanded(selection)) toggle(selection);
        else setIndex(selectedIndex + 1);
        break;
      case ' ':
        if (results || !pathNodeChildCount(selection)) return;
        toggle(selection);
        break;
      case 'Enter': locateSelected(); break;
      default: return;
    }
    event.preventDefault();
  });
  viewport.addEventListener('scroll', renderWindow);
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(renderWindow) : null;
  resize?.observe(viewport);
  dialog.el.addEventListener('close', () => {
    stopParsing();
    window.clearTimeout(queryTimer);
    resize?.disconnect();
  }, { once: true });

  chooseTreeNode(selection);
  dialog.show(source.recordLabel ? input : viewport);
  renderSelection(true, false);
  if (guide) {
    input.value = guide.query;
    applyQuery();
    if (guide.tool) {
      const button = { table, inspect, extract }[guide.tool];
      if (!button.hidden) button.click();
    } else {
      input.focus();
    }
  }
  return dialog;
}
