import { arr, EMPTY_SPAN, type JVal } from '../core/ir.js';
import { serializeRecords, type RecordFormat, type RecordExport } from '../core/records.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton, setPreviewText } from './dialogs.js';
import { downloadFile, timestamp } from './download.js';
import { SliceTask } from './sliceTask.js';
import { showRedaction } from './redaction.js';
import './recordExport.css';

export interface RecordSelection {
  title: string;
  label: string;
  notice?: string;
  fileStem: string;
  records: readonly { node: JVal }[];
  current(): boolean;
  replace?(text: string): void;
  batch?(text: string): void;
}

const PREVIEW_UNITS = 12_000;
const STALE = '文档或选取范围已变更，请重新提取';

export function showRecordExport(selection: RecordSelection, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog records', selection.title, trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2></h2></header>' +
    '<div class="records__controls"><div role="group" aria-label="提取格式"></div>' +
    '<strong class="records__count"></strong></div>' +
    '<p class="records__source"></p><p class="records__notice" hidden></p>' +
    '<div class="records__preview"><textarea class="tool-field" aria-label="提取预览" spellcheck="false" readonly></textarea></div>' +
    '<p class="records__note" role="status"></p><p class="records__hint"></p>' +
    '<footer class="tool-dialog__foot"></footer>';
  el.querySelector('h2')!.textContent = selection.title;
  const close = makeButton('关闭', 'btn btn--ghost records__close');
  close.addEventListener('click', dialog.close);
  const redact = makeButton('脱敏预览', 'btn records__redact');
  redact.title = '仅处理本次提取的完整结果，保留当前格式，原文不进入剪贴板';
  el.querySelector('header')!.append(redact, close);
  const json = makeButton('JSON 数组');
  const ndjson = makeButton('NDJSON');
  el.querySelector('[role=group]')!.append(json, ndjson);
  el.querySelector('.records__count')!.textContent = selection.records.length + ' 项';
  el.querySelector('.records__source')!.textContent = selection.label;
  const preview = el.querySelector('textarea')!;
  const notice = el.querySelector<HTMLElement>('.records__notice')!;
  const hint = el.querySelector<HTMLElement>('.records__hint')!;
  const note = el.querySelector<HTMLElement>('[role=status]')!;
  const reuse = makeButton('', 'btn btn--ghost records__reuse');
  const copy = makeButton('复制全部', 'btn btn--primary records__copy');
  const download = makeButton('下载', 'btn records__download');
  el.querySelector('footer')!.append(reuse, download, copy);

  let format: RecordFormat = 'json';
  let result: Extract<RecordExport, { ok: true }> | undefined;
  const task = new SliceTask();

  function freeze(message: string): void {
    result = undefined;
    redact.disabled = copy.disabled = download.disabled = reuse.disabled = true;
    preview.value = '';
    notice.hidden = true;
    note.textContent = message;
    note.classList.toggle('is-error', !!message);
    el.removeAttribute('aria-busy');
  }

  function handleReady(data: RecordExport): void {
    if (!selection.current()) { freeze(STALE); return; }
    if (!data.ok) { freeze(data.message); return; }
    result = data;
    const { text, shape } = data;
    const warnings = selection.notice ? [selection.notice] : [];
    if (shape.duplicateKeys) warnings.push('保留了 ' + shape.duplicateKeys + ' 个重复键，其他工具读取时可能覆盖前面的值。');
    if (shape.tuples) warnings.push(shape.tuples + ' 个 Python 元组将按 JSON 数组输出。');
    if (!reuse.hidden && data.replaceBlocked) warnings.push(data.replaceBlocked);
    notice.hidden = !warnings.length;
    notice.textContent = warnings.join(' ');
    const clipped = text.length > PREVIEW_UNITS;
    let end = PREVIEW_UNITS;
    if (clipped && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
    setPreviewText(preview, clipped ? text.slice(0, end) : text);
    note.textContent = clipped ? '仅预览开头，复制和下载均包含全部 ' + data.count + ' 项' : '已展示全部 ' + data.count + ' 项';
    redact.disabled = copy.disabled = download.disabled = false;
    reuse.disabled = reuse.hidden || !!data.replaceBlocked;
    el.removeAttribute('aria-busy');
  }

  function build(next: RecordFormat): void {
    format = next;
    const array = format === 'json';
    freeze('');
    json.setAttribute('aria-pressed', String(array));
    ndjson.setAttribute('aria-pressed', String(!array));
    reuse.hidden = array ? !selection.replace : !selection.batch;
    reuse.textContent = array ? '替换输入' : '批量处理';
    download.textContent = array ? '下载 .json' : '下载 .ndjson';
    hint.textContent = reuse.hidden ? '可复制或下载本次提取结果。批量记录与编辑器保持不变。' : array
      ? '每个匹配项占一个元素。替换会重置来源锁定和类型调整，原文可撤销恢复。'
      : '每项独占一行。可送到批量处理，当前输入保持不变。';
    el.setAttribute('aria-busy', 'true');
    if (!selection.current()) { freeze(STALE); return; }
    task.run(serializeRecords(selection.records, format), handleReady, count => {
      if (!selection.current() || !el.open) { task.cancel(); freeze(STALE); return; }
      note.textContent = '正在提取 ' + count + ' / ' + selection.records.length + ' 项';
    });
  }

  function valid(): boolean {
    if (!selection.current()) { freeze(STALE); return false; }
    return !!result && el.open;
  }

  json.addEventListener('click', () => { if (format !== 'json') build('json'); });
  ndjson.addEventListener('click', () => { if (format !== 'ndjson') build('ndjson'); });
  redact.addEventListener('click', () => {
    if (!valid() || !result) return;
    const ready = result;
    // 直接使用已选记录，包含所有页及选列后的字段，绝不读取截短预览或写入主编辑器。
    showRedaction([{
      label: '提取 ' + ready.count + ' 项',
      ir: arr(selection.records.map(ref => ref.node), EMPTY_SPAN),
      recordFormat: format,
      notice: '仅包含本次提取的 ' + ready.count + ' 项。返回提取窗口后仍是未脱敏结果。',
      current: () => el.open && result === ready && selection.current(),
    }], 0, redact);
  });
  copy.addEventListener('click', async () => {
    if (!valid() || !result) return;
    const data = result;
    const copied = await copyText(data.text);
    if (!el.open || result !== data || !valid()) return;
    note.textContent = copied.ok ? '已复制全部 ' + data.count + ' 项' : copied.message;
    if (!copied.ok && copied.method === 'manual') openStructureCopy(data.text, '手动复制提取结果', copy);
  });
  download.addEventListener('click', () => {
    if (!valid() || !result) return;
    const filename = 'json-dialect-' + selection.fileStem + '-' + timestamp() + '.' + format;
    try {
      downloadFile([result.text], filename, format === 'json' ? 'application/json' : 'application/x-ndjson', el);
      note.textContent = '已请求下载全部 ' + result.count + ' 项';
    } catch {
      note.textContent = '下载失败，请使用「复制全部」';
    }
  });
  reuse.addEventListener('click', () => {
    if (reuse.hidden || !valid() || !result || result.replaceBlocked) return;
    const { text } = result;
    dialog.close();
    if (format === 'json') selection.replace?.(text);
    else selection.batch?.(text);
  });
  el.addEventListener('close', () => { task.cancel(); result = undefined; }, { once: true });
  dialog.show(json);
  build(format);
}
