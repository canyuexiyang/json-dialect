import type { BatchRow } from '../core/batch.js';
import { lineRange } from './batchRepair.js';
import { fileLabel } from './batchFiles.js';
import { makeButton } from './dialogs.js';

const STATUS_LABEL = { success: '成功', error: '失败', candidate: '待确认', skipped: '已跳过' };

interface RowActions {
  selected: Set<number>;
  filenames?: readonly string[];
  changeSelection(): void;
  reveal?(start: number, end: number): void;
  copy(text: string, kind: string, trigger: HTMLElement): void;
  edit(row: BatchRow, trigger: HTMLElement): void;
  undo(row: BatchRow): void;
}

function preview(text: string, start: number, end: number, limit: number): string {
  if (end - start <= limit) return text.slice(start, end);
  let at = start + limit;
  if (text.charCodeAt(at - 1) >= 0xd800 && text.charCodeAt(at - 1) <= 0xdbff) at--;
  return text.slice(start, at) + '…';
}

/** 定位用的行号是原文件物理行号。跨行记录的原文切片仍包含原始 CRLF / CR。 */
export function batchErrorOffset(input: string, row: BatchRow): number | undefined {
  if (row.status !== 'error' || row.error.line < row.line || row.error.line > (row.endLine ?? row.line)) return;
  let line = row.line;
  let at = row.start;
  while (line < row.error.line && at < row.end) {
    const ch = input[at++];
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[at] === '\n') at++;
      line++;
    }
  }
  const offset = at + row.error.col;
  if (line !== row.error.line || offset < at || offset > row.end) return;
  for (let i = at; i < offset; i++) if (input[i] === '\n' || input[i] === '\r') return;
  return offset;
}

function snippet(details: HTMLElement, label: string, text: string, from: number, to: number, mark?: number, width?: number): void {
  const limit = 10000;
  let start = Math.max(from, Math.min(to - limit, (mark ?? from) - 5000));
  if (start > from && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start--;
  const heading = document.createElement('span');
  heading.className = 'batch-row__label';
  heading.textContent = label + (to - from > limit ? '（节选）' : '');
  const pre = document.createElement('pre');
  if (mark !== undefined && mark < to && mark >= start && mark < start + limit) {
    const end = Math.min(to, mark + (width ?? ((text.codePointAt(mark) ?? 0) > 0xffff ? 2 : 1)));
    const error = document.createElement('mark');
    error.textContent = text.slice(mark, end);
    pre.append((start > from ? '…' : '') + text.slice(start, mark), error, preview(text, end, to, Math.max(0, start + limit - end)));
  } else {
    pre.textContent = (start > from ? '…' : '') + preview(text, start, to, limit);
  }
  details.append(heading, pre);
}

export function renderBatchRow(input: string, row: BatchRow, actions: RowActions): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.dataset.line = String(row.line);
  const line = document.createElement('th');
  line.scope = 'row';
  const source = row.fileNo && actions.filenames ? fileLabel(row.fileNo, actions.filenames[row.fileNo - 1]) : '';
  if (row.fileNo) {
    tr.dataset.file = String(row.fileNo);
    const number = document.createElement('span');
    number.textContent = '#' + row.fileNo;
    line.append(number);
    line.title = source + ' · 第 ' + lineRange(row) + ' 行';
    line.setAttribute('aria-label', line.title);
  }
  line.append(lineRange(row));
  const status = document.createElement('td');
  status.dataset.status = row.status;
  status.textContent = row.status === 'success' && row.repairedFrom ? '已修订' : STATUS_LABEL[row.status];
  const body = document.createElement('td');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  if (row.status === 'success') {
    const notes = (row.fixes ? '修正 ' + row.fixes + ' 处 · ' : '') +
      (row.duplicates ? '重复键 ' + row.duplicates + ' 处 · ' : '');
    summary.textContent = notes + preview(row.json, 0, row.json.length, 150);
  } else if (row.status === 'candidate') {
    const select = document.createElement('input');
    select.type = 'checkbox';
    select.checked = actions.selected.has(row.start);
    select.setAttribute('aria-label', '选择' + (source ? ' ' + source + ' ' : '') + '第 ' + lineRange(row) + ' 行的日志前缀');
    select.addEventListener('change', () => {
      if (select.checked) actions.selected.add(row.start);
      else actions.selected.delete(row.start);
      actions.changeSelection();
    });
    status.prepend(select);
    const boundary = row.start + row.prefixLength;
    summary.textContent = '前缀 ' + preview(input, row.start, boundary, 48) + ' · ' + preview(input, boundary, row.end, 100);
  } else if (row.status === 'error') {
    summary.textContent = row.error.message;
  } else {
    summary.textContent = '空白行';
  }
  details.append(summary);
  details.addEventListener('toggle', () => {
    if (!details.open || details.children.length > 1) return;
    const errorAt = batchErrorOffset(input, row);
    const width = row.status === 'error' ? row.error.width : undefined;
    snippet(details, source ? source + ' · 原文' : '原文', input, row.start, row.end, errorAt, width);
    if (row.status === 'success') snippet(details, '导出内容', row.json, 0, row.json.length);
    const buttons = document.createElement('div');
    buttons.className = 'batch-row__actions';
    function add(label: string, run: (button: HTMLButtonElement) => void, className = '') {
      const button = makeButton(label, 'btn btn--ghost btn--xs ' + className);
      button.addEventListener('click', () => run(button));
      buttons.append(button);
    }
    if (actions.reveal) {
      add('定位原文', () => actions.reveal!(row.start, row.end));
      if (errorAt !== undefined && errorAt < row.end) {
        const at = errorAt;
        const end = Math.min(row.end, at + (width ?? ((input.codePointAt(at) ?? 0) > 0xffff ? 2 : 1)));
        add('定位错误', () => actions.reveal!(at, end), 'batch-row__locate-error');
      }
    }
    if (row.status === 'error' || row.status === 'success' && row.repairedFrom) {
      add(row.status === 'error' ? '修订重试' : '再次修订', button => actions.edit(row, button), 'batch-row__edit');
      if (row.status === 'success') add('撤销修订', () => actions.undo(row), 'batch-row__undo');
    }
    if (row.end > row.start) add('复制原文', button => actions.copy(input.slice(row.start, row.end), '原文', button));
    if (row.status === 'success') add('复制 JSON', button => actions.copy(row.json, 'JSON', button));
    details.append(buttons);
  });
  body.append(details);
  tr.append(line, status, body);
  return tr;
}
