import { COMPARE_OVER_LIMIT, MAX_COMPARE_CHARS } from '../core/diff.js';
import { compareStructure, type StructuralChange, type StructuralOptions } from '../core/structuralDiff.js';
import { structuralReport } from '../core/structuralReport.js';
import { copyText } from './clipboard.js';
import { downloadFile, timestamp } from './download.js';
import { createTextCompare, type CompareText } from './textCompare.js';
import { button, element, splitLines } from './compareView.js';
import { createCompareInput } from './compareInput.js';
import { createStructureCompare } from './structureCompare.js';
import './compare.css';

interface DialogOptions {
  sample?: boolean;
  root?: HTMLElement;
  trigger?: HTMLElement | null;
  onClose: () => void;
}

export interface CompareDialog {
  close(): void;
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

export function openQuickCompare(left: CompareText, right: CompareText, options: DialogOptions): CompareDialog {
  const dialog = createDialog('对比输入与输出', options);
  const result = createTextCompare(left, right);
  dialog.subtitle.textContent = result.subtitle;
  dialog.subtitle.hidden = false;
  dialog.insert(result.tools, result.body);
  return dialog.mount();
}

function inputArea(labelText: string) {
  const label = element('label', 'cmp__field');
  const textarea = element('textarea', 'cmp__input');
  textarea.autocomplete = 'off';
  textarea.spellcheck = false;
  textarea.wrap = 'off';
  label.append(element('span', 'cmp__field-label', labelText), textarea);
  return { label, textarea };
}

function nonemptyLines(text: string): string[] {
  return splitLines(text).map((line) => line.trim()).filter(Boolean);
}


export function openIndependentCompare(leftInitial: string, rightInitial: string, options: DialogOptions): CompareDialog {
  const dialog = createDialog(options.sample ? '独立对比 · 示例' : '独立对比', options);
  const hint = element('span', 'cmp__key-hint', 'Ctrl/Cmd + Enter 对比 · 仅本地处理');
  const workspace = element('div', 'cmp__workspace');
  const form = element('form', 'cmp__form');
  form.autocomplete = 'off';
  const left = createCompareInput('左侧', leftInitial, { changed: invalidate, announce });
  const right = createCompareInput('右侧', rightInitial, { changed: invalidate, announce });
  const inputs = element('div', 'cmp__inputs');
  inputs.append(left.box, right.box);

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
  run.title = '开始对比（Ctrl/Cmd + Enter）';
  const swap = button('交换', 'btn btn--ghost btn--xs cmp__swap', '交换左右输入');
  swap.title = '交换左右输入';
  actions.append(modeLabel, run, swap);

  const advanced = element('details', 'cmp__advanced');
  advanced.append(element('summary', '', '结构对比选项'));
  const fields = element('div', 'cmp__options');
  const checks = element('div', 'cmp__checks');
  const orderLabel = element('label', 'cmp__order');
  const ignoreOrder = element('input');
  ignoreOrder.type = 'checkbox';
  orderLabel.append(ignoreOrder, '忽略对象字段顺序');
  const numberLabel = element('label', 'cmp__order');
  const number = element('input', 'cmp__number');
  number.type = 'checkbox';
  numberLabel.append(number, '区分数字写法（1 与 1.0）');
  checks.append(orderLabel, numberLabel);
  const keyLabel = element('label', 'cmp__field');
  const arrayKey = element('input', 'cmp__input cmp__array-key');
  arrayKey.spellcheck = false;
  arrayKey.placeholder = '例如 id';
  keyLabel.append(element('span', 'cmp__field-label', '数组唯一字段'), arrayKey);
  const ignoreFields = inputArea('忽略字段名（每行一个）');
  ignoreFields.textarea.placeholder = 'updatedAt';
  const ignorePaths = inputArea('忽略差异路径（每行一个）');
  ignorePaths.textarea.placeholder = '$.meta.generatedAt';
  fields.append(checks, keyLabel, ignoreFields.label, ignorePaths.label);
  const help = element('p', 'cmp__note',
    '路径按报告原样匹配任一侧。忽略项只影响比较，新增或删除的容器仍包含原始内容。分享前请检查敏感字段。');
  advanced.append(fields, help);
  form.append(inputs, actions, advanced);

  const status = element('p', 'cmp__status');
  status.id = 'compareStatus';
  status.setAttribute('role', 'status');
  const reportTools = element('div', 'cmp__tools cmp__tools--export');
  const back = button('返回输入', 'btn btn--ghost btn--xs cmp__back');
  back.addEventListener('click', () => { workspace.scrollTop = 0; left.field.focus(); });
  const scope = element('label', 'cmp__scope');
  const filtered = element('input');
  filtered.type = 'checkbox';
  const scopeLabel = element('span');
  scope.append(filtered, scopeLabel);
  const copy = button('复制差异');
  const download = button('导出 .json');
  back.hidden = true;
  dialog.note.append(back, hint);
  reportTools.append(scope, copy, download);
  reportTools.hidden = true;
  const result = element('div', 'cmp__results');
  const manualCopy = inputArea('按 Ctrl/Cmd + C 手动复制');
  manualCopy.textarea.readOnly = true;
  manualCopy.label.hidden = true;
  workspace.append(form, status, reportTools, result, manualCopy.label);
  dialog.insert(workspace);
  let report: ((selection?: StructuralChange[]) => string) | null = null;
  let matches: StructuralChange[] | undefined;
  let version = 0;
  let manualText = '';

  function announce(message: string, error = false): void {
    status.textContent = message;
    status.classList.toggle('cmp__status--error', error);
    if (error) status.scrollIntoView?.({ block: 'nearest' });
  }

  function clearCopy(): void {
    version++;
    manualText = '';
    manualCopy.label.hidden = true;
    manualCopy.textarea.value = '';
    announce('');
  }

  function invalidate(): void {
    clearCopy();
    report = null;
    back.hidden = true;
    reportTools.hidden = true;
    matches = undefined;
    filtered.checked = false;
    scope.hidden = true;
    result.replaceChildren();
    run.disabled = swap.disabled = left.busy() || right.busy();
    left.field.removeAttribute('aria-invalid');
    right.field.removeAttribute('aria-invalid');
  }

  function updateScope(selection?: StructuralChange[]): void {
    clearCopy();
    matches = selection;
    if (!matches) filtered.checked = false;
    scope.hidden = !matches;
    const restricted = matches && filtered.checked;
    copy.disabled = download.disabled = !!restricted && !matches?.length;
    scopeLabel.textContent = '仅导出筛选的 ' + (matches?.length ?? 0) + ' 条';
    copy.textContent = restricted ? '复制筛选结果' : matches ? '复制全部' : '复制差异';
    download.textContent = restricted ? '导出筛选结果' : matches ? '导出全部' : '导出 .json';
  }

  async function copyValue(text: string, description: string, trigger: HTMLButtonElement): Promise<void> {
    if (!report || !workspace.isConnected) return;
    clearCopy();
    const token = version;
    const outcome = await copyText(text);
    if (token !== version || !workspace.isConnected || !trigger.isConnected) return;
    announce(outcome.ok ? '已复制' + description : outcome.message, !outcome.ok);
    if (outcome.ok) {
      if (document.activeElement === document.body) trigger.focus();
    } else if (outcome.method === 'manual') {
      manualText = text;
      manualCopy.label.hidden = false;
      manualCopy.textarea.value = text;
      manualCopy.textarea.focus();
      manualCopy.textarea.select();
    }
  }

  manualCopy.textarea.addEventListener('copy', event => {
    const field = manualCopy.textarea;
    if (!event.clipboardData || !manualText || field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return;
    event.clipboardData.setData('text/plain', manualText);
    event.preventDefault();
  });
  filtered.addEventListener('change', () => updateScope(matches));
  swap.addEventListener('click', () => {
    const before = left.get();
    left.set(right.get());
    right.set(before);
    invalidate();
    announce('已交换左右输入，请重新对比');
  });
  form.addEventListener('input', event => {
    if (event.target !== left.field && event.target !== right.field) invalidate();
  });
  mode.addEventListener('change', () => {
    advanced.hidden = mode.value === 'text';
    invalidate();
  });
  form.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat && !run.disabled) form.requestSubmit();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    invalidate();
    if (run.disabled) return;
    const leftText = left.get().text;
    const rightText = right.get().text;
    if (leftText.length + rightText.length > MAX_COMPARE_CHARS) {
      announce(COMPARE_OVER_LIMIT, true);
      return;
    }
    if (mode.value === 'text') {
      const textResult = createTextCompare(
        { text: leftText, label: '左侧', language: '文本' },
        { text: rightText, label: '右侧', language: '文本' },
      );
      result.append(textResult.tools, textResult.body);
      updateScope();
      announce(textResult.subtitle);
      report = () => JSON.stringify({
        mode: 'text', truncated: textResult.diff.truncated, count: textResult.diff.diffCount,
        changes: textResult.diff.diffIndices.map(index => textResult.diff.rows[index]),
      }, null, 2);
    } else {
      if (ignoreFields.textarea.value.length + ignorePaths.textarea.value.length + arrayKey.value.length > MAX_COMPARE_CHARS) {
        announce('对比选项过长，请减少字段或路径。', true);
        return;
      }
      const compareOptions: StructuralOptions = {
        ignoreObjectOrder: ignoreOrder.checked,
        compareNumberText: number.checked,
        arrayKey: arrayKey.value || undefined,
        ignoreFields: nonemptyLines(ignoreFields.textarea.value),
        ignorePaths: nonemptyLines(ignorePaths.textarea.value),
      };
      const structure = compareStructure(leftText, rightText, compareOptions);
      if (!structure.ok) {
        const target = structure.side === 'left' ? left : structure.side === 'right' ? right : undefined;
        target?.error(structure.line, structure.col, structure.width);
        const side = structure.side === 'left' ? '左侧输入 · ' : structure.side === 'right' ? '右侧输入 · ' : '';
        announce(side + structure.message, true);
        return;
      }
      report = selection => structuralReport(structure, compareOptions, selection);
      result.append(createStructureCompare(structure, compareOptions, left, right, { copy: copyValue, filter: updateScope }));
    }
    reportTools.hidden = false;
    back.hidden = false;
    if (window.innerWidth <= 600 || advanced.open) {
      const lead = result.querySelector<HTMLElement>('.cmp__paths, .cmp__tools button') ?? copy;
      lead.focus({ preventScroll: true });
      reportTools.scrollIntoView?.({ block: 'start' });
    }
  });

  copy.addEventListener('click', () => {
    if (!report || copy.disabled) return;
    const selection = filtered.checked ? matches : undefined;
    void copyValue(report(selection), selection ? selection.length + ' 条筛选差异' : '差异报告', copy);
  });
  download.addEventListener('click', () => {
    if (!report || download.disabled) return;
    const selection = filtered.checked ? matches : undefined;
    try {
      const name = 'json-dialect-diff-' + (selection ? 'filtered-' : '') + timestamp() + '.json';
      downloadFile([report(selection)], name, 'application/json');
      announce('已请求下载' + (selection ? selection.length + ' 条筛选差异' : '差异报告'));
    } catch {
      announce('下载失败，请复制当前报告', true);
    }
  });
  const mounted = dialog.mount(left.field);
  const skipped = [leftInitial.length > MAX_COMPARE_CHARS ? '左侧' : '', rightInitial.length > MAX_COMPARE_CHARS ? '右侧' : ''].filter(Boolean);
  if (skipped.length) announce(skipped.join('、') + '原文过大，已留空。可分段粘贴，两侧合计最多 200,000 个 UTF-16 码元。', true);
  return mounted;
}
