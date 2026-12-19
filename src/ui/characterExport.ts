import { explicitJson, type ExplicitJson } from '../core/characters.js';
import { copyText } from './clipboard.js';
import { openStructureCopy } from './copyDialog.js';
import { createDialog, makeButton, setPreviewText } from './dialogs.js';
import { downloadFile, timestamp } from './download.js';
import { SliceTask } from './sliceTask.js';

/** 只能从经过严格校验的输入或标准 JSON 结果进入。始终只导出副本。 */
export function showCharacterExport(text: string, current: () => boolean, trigger: HTMLElement): void {
  const dialog = createDialog('tool-dialog char-export', '显式转义 JSON 副本', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>显式转义 JSON 副本</h2></header>' +
    '<p>把整篇 JSON 字符串里的特殊字符写成 \\uXXXX，保留已有转义、换行和数字写法。' +
    '重新解析后仍然包含这些字符。此操作不会脱敏。</p>' +
    '<textarea class="tool-field" aria-label="显式转义预览" readonly spellcheck="false"></textarea>' +
    '<p role="status"></p><footer class="tool-dialog__foot"></footer>';
  const status = el.querySelector('[role=status]')!;
  const preview = el.querySelector('textarea')!;
  const close = makeButton('关闭');
  const copy = makeButton('复制全部', 'btn btn--primary char-export__copy');
  const download = makeButton('下载 .json', 'btn char-export__download');
  el.querySelector('header')!.append(close);
  el.querySelector('footer')!.append(download, copy);
  close.addEventListener('click', dialog.close);
  const task = new SliceTask();
  let result: Extract<ExplicitJson, { ok: true }> | undefined;
  copy.disabled = download.disabled = true;

  function valid(): boolean {
    if (!el.open) return false;
    if (current()) return true;
    task.cancel();
    result = undefined;
    copy.disabled = download.disabled = true;
    preview.value = '';
    status.textContent = '内容已更新，请关闭后重新检查';
    return false;
  }

  download.addEventListener('click', () => {
    if (!valid() || !result) return;
    try {
      downloadFile([result.text], 'json-dialect-explicit-' + timestamp() + '.json', 'application/json', el);
      status.textContent = '已请求下载完整副本';
    } catch {
      status.textContent = '下载失败，请使用「复制全部」';
    }
  });
  copy.addEventListener('click', async () => {
    if (!valid() || !result) return;
    const copied = await copyText(result.text);
    if (!valid() || !result) return;
    status.textContent = copied.ok ? '已复制完整副本' : copied.message;
    if (copied.method === 'manual') openStructureCopy(result.text, '复制显式转义副本', copy);
  });
  el.addEventListener('close', () => { task.cancel(); result = undefined; }, { once: true });
  dialog.show(close);
  task.run(explicitJson(text), next => {
    if (!valid()) return;
    if (!next.ok) { status.textContent = next.message; return; }
    result = next;
    const clipped = next.text.length > 24000;
    const end = clipped && /[\ud800-\udbff]/.test(next.text[23999]) ? 23999 : 24000;
    setPreviewText(preview, next.text.slice(0, end));
    status.textContent = '已转义 ' + next.changed + ' 处。' +
      (clipped ? '仅预览开头，复制和下载包含全部内容。' : '已展示全部内容。');
    copy.disabled = download.disabled = false;
  }, position => {
    if (valid()) status.textContent = '正在准备 ' + Math.floor(position * 100 / text.length) + '%';
  });
}
