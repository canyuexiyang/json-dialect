import { alignLines, COMPARE_OVER_LIMIT, MAX_COMPARE_CHARS, MAX_COMPARE_LINES, type DiffOp } from '../core/diff.js';
import { compareStructure, type StructuralChange, type StructuralOptions, type StructuralResult, type StructuralValue } from '../core/structuralDiff.js';
import { copyText } from './clipboard.js';
import { downloadText } from './download.js';
import './compare.css';

interface DialogOptions {
  root?: HTMLElement;
  trigger?: HTMLElement | null;
  onClose: () => void;
}

export interface CompareDialog {
  close(): void;
}

interface CompareText {
  text: string;
  label: string;
  language: string;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = '', text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, className = 'btn btn--ghost btn--xs', accessibleLabel?: string): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  if (accessibleLabel) node.setAttribute('aria-label', accessibleLabel);
  return node;
}

function createDialog(title: string, options: DialogOptions) {
  const overlay = element('div', 'cmp cmp--workspace');
  overlay.id = 'compareOverlay';
  const dialog = element('section', 'cmp__dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'compareTitle');

  const head = element('header', 'cmp__head');
  const heading = element('h2', 'cmp__title', title);
  heading.id = 'compareTitle';
  const subtitle = element('p', 'cmp__sub');
  subtitle.hidden = true;
  const headText = element('div', 'cmp__head-text');
  headText.append(heading, subtitle);
  const closeHead = button('×', 'btn btn--ghost btn--icon', '关闭');
  closeHead.title = '关闭对比（Esc）';
  const foot = element('footer', 'cmp__foot');
  const note = element('span', 'cmp__foot-note');
  const closeFoot = button('关闭', 'btn btn--sm');
  head.append(headText, closeHead);
  foot.append(note, closeFoot);
  dialog.append(head, foot);
  overlay.append(dialog);
  const focused = document.activeElement;
  const restoreFocus = options.trigger ?? (focused instanceof HTMLElement && focused !== document.body ? focused : null);
  const { root } = options;
  const previousInert = root?.inert ?? false;

  const handleKey = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) options.onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const accessible = Array.from(dialog.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, [tabindex]'))
      .filter((item) => item.tabIndex >= 0 && !item.closest('[hidden]') && !item.matches(':disabled')
        && (!item.closest('details:not([open])') || item.tagName === 'SUMMARY'));
    const boundary = event.shiftKey ? accessible.at(0) : accessible.at(-1);
    const target = event.shiftKey ? accessible.at(-1) : accessible.at(0);
    if (document.activeElement === boundary || !dialog.contains(document.activeElement)) {
      event.preventDefault();
      target?.focus();
    }
  };

  closeHead.addEventListener('click', options.onClose);
  closeFoot.addEventListener('click', options.onClose);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) options.onClose();
  });

  return {
    subtitle,
    note,
    insert(...nodes: HTMLElement[]) { foot.before(...nodes); },
    mount(initialFocus: HTMLElement = closeHead): CompareDialog {
      document.body.append(overlay);
      if (root) root.inert = true;
      document.addEventListener('keydown', handleKey, true);
      initialFocus.focus();
      return {
        close() {
          document.removeEventListener('keydown', handleKey, true);
          overlay.remove();
          if (root) root.inert = previousInert;
          if (restoreFocus?.isConnected) restoreFocus.focus();
        },
      };
    },
  };
}

function createNavigation() {
  const previous = button('↑ 上一差异', undefined, '上一处差异');
  const next = button('↓ 下一差异', undefined, '下一处差异');
  const count = element('span', 'cmp__diffcount');
  count.setAttribute('role', 'status');
  return { previous, next, count };
}

function navigate(current: number, direction: -1 | 1, length: number): number {
  return current < 0 ? (direction === 1 ? 0 : length - 1) : (current + direction + length) % length;
}

function keepRowVisible(scrollArea: HTMLElement, row: HTMLElement): void {
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  const visibleTop = scrollArea.scrollTop;
  const visibleBottom = visibleTop + scrollArea.clientHeight;
  if (top < visibleTop || bottom > visibleBottom) {
    scrollArea.scrollTop = top - (scrollArea.clientHeight - row.offsetHeight) / 2;
  }
}

function createColumn(name: string, unified = false): HTMLElement {
  const column = element('div', unified ? 'cmp__col cmp__col--unified' : 'cmp__col');
  column.tabIndex = 0;
  column.setAttribute('role', 'region');
  column.setAttribute('aria-label', name);
  return column;
}

function createColumnHeading(source: CompareText, lineCount: number): HTMLElement {
  const head = element('header', 'cmp__colhead');
  head.append(
    element('span', 'cmp__coltitle', source.label),
    element('span', 'cmp__collang', source.language),
    element('span', 'cmp__colcount', `${lineCount} 行`),
  );
  return head;
}

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/\r\n|\n|\r/);
}

function createTextCompare(left: CompareText, right: CompareText) {
  const leftLines = splitLines(left.text);
  const rightLines = splitLines(right.text);
  const diff = alignLines(leftLines, rightLines);
  const body = element('div', 'cmp__body');
  const tools = element('div', 'cmp__tools');
  const view = button('统一视图');
  const { previous, next, count } = createNavigation();
  tools.append(view, previous, next, count);

  let unified = window.matchMedia?.('(max-width: 600px)').matches ?? window.innerWidth <= 600;
  let cursor = -1;
  let activeRows: Array<Array<{ column: HTMLElement; row: HTMLElement }>> = [];

  function rowElement(text: string | null, gutter: string, op: DiffOp, isUnified: boolean): HTMLElement {
    const className = isUnified ? 'cmp__urow' : 'cmp__row';
    const row = element('div', `${className} cmp__line--${op}${op === 'equal' ? '' : ' cmp__row--diff'}`);
    const marker = element('span', isUnified ? 'cmp__usign' : 'cmp__rowno', gutter);
    if (isUnified && op !== 'equal') {
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', op === 'added' ? '新增行' : '删除行');
    } else {
      marker.setAttribute('aria-hidden', 'true');
    }
    row.append(marker, element('span', 'cmp__rowtext', text ?? ''));
    return row;
  }

  function setHighlight(selected: boolean): void {
    if (cursor < 0) return;
    for (const { column, row } of activeRows[diff.diffIndices[cursor]]) {
      row.classList.toggle('cmp__row--cursor', selected);
      if (selected) keepRowVisible(column, row);
    }
  }

  function renderBody(): void {
    activeRows = diff.rows.map(() => []);
    if (unified) {
      const column = createColumn('统一视图差异', true);
      for (const [index, row] of diff.rows.entries()) {
        if (row.left !== null) {
          const op = row.op === 'changed' ? 'removed' : row.op;
          const before = rowElement(row.left, op === 'removed' ? '−' : ' ', op, true);
          column.append(before);
          activeRows[index].push({ column, row: before });
        }
        if (row.right !== null && (row.op === 'added' || row.op === 'changed')) {
          const after = rowElement(row.right, '+', 'added', true);
          column.append(after);
          activeRows[index].push({ column, row: after });
        }
      }
      body.replaceChildren(column);
    } else {
      const leftColumn = createColumn(`${left.label}内容`);
      const rightColumn = createColumn(`${right.label}内容`);
      const leftWrap = element('div', 'cmp__colwrap');
      const rightWrap = element('div', 'cmp__colwrap');
      leftWrap.append(createColumnHeading(left, leftLines.length), leftColumn);
      rightWrap.append(createColumnHeading(right, rightLines.length), rightColumn);
      for (const [index, row] of diff.rows.entries()) {
        const before = rowElement(row.left, row.leftNo?.toString() ?? '·', row.op, false);
        const after = rowElement(row.right, row.rightNo?.toString() ?? '·', row.op, false);
        leftColumn.append(before);
        rightColumn.append(after);
        activeRows[index].push({ column: leftColumn, row: before }, { column: rightColumn, row: after });
      }
      linkScroll(leftColumn, rightColumn);
      body.replaceChildren(leftWrap, rightWrap);
    }
    setHighlight(true);
  }

  function syncTools(): void {
    view.textContent = unified ? '并排视图' : '统一视图';
    view.setAttribute('aria-pressed', String(unified));
    previous.disabled = next.disabled = diff.diffCount === 0;
    count.textContent = diff.diffCount === 0 ? '无差异' : `${cursor + 1}/${diff.diffCount} 处差异`;
  }

  function move(direction: -1 | 1): void {
    if (diff.diffCount === 0) return;
    setHighlight(false);
    cursor = navigate(cursor, direction, diff.diffCount);
    syncTools();
    setHighlight(true);
  }

  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  view.addEventListener('click', () => {
    unified = !unified;
    syncTools();
    renderBody();
  });
  syncTools();
  renderBody();
  const limit = diff.truncated ? `（仅对比两侧前 ${MAX_COMPARE_LINES} 行）` : '';
  const subtitle = `${left.language} ${leftLines.length} 行 → ${right.language} ${rightLines.length} 行 · 对齐 ${diff.rows.length} 行${limit}`;
  return { body, tools, subtitle, diff };
}

function linkScroll(left: HTMLElement, right: HTMLElement): void {
  const expected = new Map<HTMLElement, number>();
  const sync = (source: HTMLElement, target: HTMLElement): void => {
    const top = source.scrollTop;
    const synced = expected.get(source);
    expected.delete(source);
    if (top === synced || top === target.scrollTop) return;
    const previous = target.scrollTop;
    target.scrollTop = top;
    if (target.scrollTop !== previous) expected.set(target, target.scrollTop);
  };
  left.addEventListener('scroll', () => sync(left, right));
  right.addEventListener('scroll', () => sync(right, left));
}

export function openQuickCompare(left: CompareText, right: CompareText, options: DialogOptions): CompareDialog {
  const dialog = createDialog('对比输入与输出', options);
  const result = createTextCompare(left, right);
  dialog.subtitle.textContent = result.subtitle;
  dialog.subtitle.hidden = false;
  dialog.insert(result.tools, result.body);
  return dialog.mount();
}

const CHANGE_LABEL: Record<StructuralChange['kind'], string> = {
  added: '新增', removed: '删除', modified: '修改', typeChanged: '类型变化',
};

const VALUE_LABEL: Record<StructuralValue['kind'], string> = {
  object: '对象', array: '数组', string: '字符串', number: '数字', boolean: '布尔', null: 'null',
};

function inputArea(labelText: string, initial = '', optionsField = false) {
  const label = element('label', optionsField ? 'cmp__field' : 'cmp__editor');
  const textarea = element('textarea', 'cmp__input');
  textarea.value = initial;
  textarea.spellcheck = false;
  textarea.wrap = 'off';
  label.append(element('span', 'cmp__field-label', labelText), textarea);
  return { label, textarea };
}

function nonemptyLines(text: string): string[] {
  return splitLines(text).map((line) => line.trim()).filter(Boolean);
}

function pathLabel(change: StructuralChange): string {
  const before = change.before?.path;
  const after = change.after?.path;
  return before && after && before !== after ? `${before} → ${after}` : (after ?? before ?? '$');
}

function jumpToValue(field: HTMLTextAreaElement, value: StructuralValue): void {
  field.focus();
  field.setSelectionRange(value.start, value.end);
  const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight);
  if (Number.isFinite(lineHeight)) field.scrollTop = lineHeight * (value.line - 1);
}

function renderValue(label: string, field: HTMLTextAreaElement, value: StructuralValue | null): HTMLElement {
  const pane = element('div', 'cmp__value');
  const head = element('div', 'cmp__value-head');
  head.append(element('span', 'cmp__field-label', value ? `${label} · ${VALUE_LABEL[value.kind]}` : label));
  if (value) {
    const jump = button(`定位第 ${value.line} 行`, undefined, `在${label}定位第 ${value.line} 行`);
    jump.addEventListener('click', () => jumpToValue(field, value));
    head.append(jump);
  }
  const excerpt = value && value.text.length > 2000 ? value.text.slice(0, 2000) + '…' : value?.text;
  pane.append(head, element('pre', 'cmp__value-text', excerpt ?? '此侧无值'));
  return pane;
}

function createStructureCompare(
  data: Extract<StructuralResult, { ok: true }>,
  left: HTMLTextAreaElement, right: HTMLTextAreaElement,
): HTMLElement {
  const result = element('div', 'cmp__structure');
  const summary = element('p', 'cmp__summary');
  summary.textContent = Object.entries(CHANGE_LABEL)
    .map(([kind, label]) => `${label} ${data.counts[kind as StructuralChange['kind']]}`).join(' · ');
  result.append(summary);
  if (data.arrayFallbackCount) {
    result.append(element('p', 'cmp__warning', `${data.arrayFallbackCount} 处数组无法按唯一字段配对，已按位置比较。首处：${data.firstArrayFallback}`));
  }
  if (data.truncated) {
    result.append(element('p', 'cmp__warning', `差异报告达到上限，列表、复制与导出包含前 ${data.changes.length} 条差异`));
  }
  if (!data.changes.length) {
    if (!data.truncated) result.append(element('p', 'cmp__empty', '无结构差异'));
    return result;
  }

  const tools = element('div', 'cmp__tools cmp__tools--paths');
  const search = element('input', 'cmp__input cmp__path-search');
  search.type = 'search';
  search.placeholder = '筛选差异路径';
  search.setAttribute('aria-label', '筛选差异路径');
  const { previous, next, count } = createNavigation();
  tools.append(search, previous, next, count);

  const paths = element('select', 'cmp__input cmp__paths');
  paths.size = 5;
  paths.setAttribute('aria-label', '差异路径');
  const description = element('p', 'cmp__selection');
  description.setAttribute('aria-live', 'polite');
  const details = element('div', 'cmp__values');
  result.append(tools, paths, description, details);
  let matches = data.changes;

  function selectPath(index: number): void {
    const change = matches[index];
    paths.selectedIndex = index;
    description.textContent = change
      ? `${change.reason === 'objectOrder' ? '字段顺序' : CHANGE_LABEL[change.kind]} · ${pathLabel(change)}`
      : '';
    details.replaceChildren(...(change ? [
      renderValue('左侧', left, change.before),
      renderValue('右侧', right, change.after),
    ] : []));
    count.textContent = matches.length ? `${index + 1}/${matches.length} 处差异` : '未找到路径';
    previous.disabled = next.disabled = matches.length === 0;
  }

  function renderPaths(): void {
    const searchText = search.value;
    matches = searchText ? data.changes.filter((change) => pathLabel(change).includes(searchText)) : data.changes;
    const items = document.createDocumentFragment();
    for (const change of matches) {
      const path = pathLabel(change);
      const label = change.reason === 'objectOrder' ? '字段顺序' : CHANGE_LABEL[change.kind];
      items.append(element('option', '', `${label} · ${path}`));
    }
    paths.replaceChildren(items);
    selectPath(matches.length ? 0 : -1);
  }

  search.addEventListener('input', renderPaths);
  paths.addEventListener('change', () => selectPath(paths.selectedIndex));
  previous.addEventListener('click', () => selectPath(navigate(paths.selectedIndex, -1, matches.length)));
  next.addEventListener('click', () => selectPath(navigate(paths.selectedIndex, 1, matches.length)));
  renderPaths();
  return result;
}

export function openIndependentCompare(leftInitial: string, rightInitial: string, options: DialogOptions): CompareDialog {
  const dialog = createDialog('独立对比', options);
  const workspace = element('div', 'cmp__workspace');
  const form = element('form', 'cmp__form');
  const left = inputArea('左侧输入', leftInitial);
  const right = inputArea('右侧输入', rightInitial);
  const inputs = element('div', 'cmp__inputs');
  inputs.append(left.label, right.label);

  const actions = element('div', 'cmp__actions');
  const modeLabel = element('label', 'cmp__mode');
  modeLabel.append(element('span', 'cmp__field-label', '对比方式'));
  const mode = element('select', 'cmp__input');
  const structural = element('option', '', 'JSON 结构');
  structural.value = 'structure';
  const textual = element('option', '', '文本');
  textual.value = 'text';
  mode.append(structural, textual);
  modeLabel.append(mode);
  const run = button('开始对比', 'btn btn--primary btn--sm');
  run.type = 'submit';
  actions.append(modeLabel, run);

  const advanced = element('details', 'cmp__advanced');
  advanced.append(element('summary', '', '结构对比选项'));
  const fields = element('div', 'cmp__options');
  const orderLabel = element('label', 'cmp__order');
  const ignoreOrder = element('input');
  ignoreOrder.type = 'checkbox';
  orderLabel.append(ignoreOrder, '忽略对象字段顺序');
  const keyLabel = element('label', 'cmp__field');
  const arrayKey = element('input', 'cmp__input');
  arrayKey.placeholder = '例如 id';
  keyLabel.append(element('span', 'cmp__field-label', '数组唯一字段'), arrayKey);
  const ignoreFields = inputArea('忽略字段名（每行一个）', '', true);
  ignoreFields.textarea.placeholder = 'updatedAt';
  const ignorePaths = inputArea('忽略差异路径（每行一个）', '', true);
  ignorePaths.textarea.placeholder = '$.meta.generatedAt';
  fields.append(orderLabel, keyLabel, ignoreFields.label, ignorePaths.label);
  advanced.append(fields);
  form.append(inputs, actions, advanced);

  const status = element('p', 'cmp__status');
  status.id = 'compareStatus';
  status.setAttribute('role', 'status');
  left.textarea.setAttribute('aria-describedby', status.id);
  right.textarea.setAttribute('aria-describedby', status.id);
  const reportTools = element('div', 'cmp__tools cmp__tools--export');
  const copy = button('复制差异');
  const download = button('导出 .json');
  reportTools.append(copy, download);
  reportTools.hidden = true;
  const result = element('div', 'cmp__results');
  const manualCopy = inputArea('差异报告（按 Ctrl/Cmd + C 复制）', '', true);
  manualCopy.textarea.readOnly = true;
  manualCopy.label.hidden = true;
  workspace.append(form, status, reportTools, result, manualCopy.label);
  dialog.insert(workspace);
  let report: (() => string) | null = null;

  function announce(message: string, error = false): void {
    status.textContent = message;
    status.classList.toggle('cmp__status--error', error);
  }

  function invalidate(): void {
    report = null;
    reportTools.hidden = true;
    result.replaceChildren();
    manualCopy.label.hidden = true;
    manualCopy.textarea.value = '';
    left.textarea.removeAttribute('aria-invalid');
    right.textarea.removeAttribute('aria-invalid');
    announce('');
  }

  form.addEventListener('input', invalidate);
  mode.addEventListener('change', () => {
    advanced.hidden = mode.value === 'text';
    invalidate();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    invalidate();
    const leftText = left.textarea.value;
    const rightText = right.textarea.value;
    if (mode.value === 'text') {
      if (leftText.length + rightText.length > MAX_COMPARE_CHARS) {
        announce(COMPARE_OVER_LIMIT, true);
        return;
      }
      const textResult = createTextCompare(
        { text: leftText, label: '左侧', language: '文本' },
        { text: rightText, label: '右侧', language: '文本' },
      );
      result.append(textResult.tools, textResult.body);
      announce(textResult.subtitle);
      report = () => JSON.stringify({
        mode: 'text', truncated: textResult.diff.truncated, count: textResult.diff.diffCount,
        changes: textResult.diff.diffIndices.map((index) => textResult.diff.rows[index]),
      }, null, 2);
    } else {
      const compareOptions: StructuralOptions = {
        ignoreObjectOrder: ignoreOrder.checked,
        arrayKey: arrayKey.value || undefined,
        ignoreFields: nonemptyLines(ignoreFields.textarea.value),
        ignorePaths: nonemptyLines(ignorePaths.textarea.value),
      };
      const structure = compareStructure(leftText, rightText, compareOptions);
      if (!structure.ok) {
        const field = structure.side === 'left' ? left.textarea : structure.side === 'right' ? right.textarea : null;
        if (field) {
          field.setAttribute('aria-invalid', 'true');
          field.focus();
        }
        const side = structure.side === 'left' ? '左侧输入 · ' : structure.side === 'right' ? '右侧输入 · ' : '';
        announce(side + structure.message, true);
        return;
      }
      result.append(createStructureCompare(structure, left.textarea, right.textarea));
      report = () => JSON.stringify({ mode: 'structure', options: compareOptions, ...structure }, null, 2);
    }
    reportTools.hidden = false;
  });

  copy.addEventListener('click', async () => {
    if (!report) return;
    const currentReport = report;
    const text = currentReport();
    const outcome = await copyText(text);
    if (report !== currentReport || !workspace.isConnected) return;
    announce(outcome.message, !outcome.ok);
    if (outcome.ok) {
      if (document.activeElement === document.body) copy.focus();
    } else {
      manualCopy.label.hidden = false;
      manualCopy.textarea.value = text;
      manualCopy.textarea.focus();
      manualCopy.textarea.select();
    }
  });
  download.addEventListener('click', () => {
    if (report) downloadText(report(), 'json');
  });
  return dialog.mount(left.textarea);
}
