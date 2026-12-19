import { hasLoneSurrogate } from '../core/escape.js';
import { computeStats } from '../core/index.js';
import { createDialog, makeButton } from './dialogs.js';
import { downloadFile, timestamp } from './download.js';
import { TABS, type RefreshSnapshot } from './stateValidation.js';
import './inputFiles.css';

const LABEL = { format: '格式化', convert: '转换', escape: '转义' };

/** 主动下载指定工作区的原输入，适用于尚未解析、失败、等待手动处理的大文档。 */
export function openInputFiles(snapshot: () => RefreshSnapshot, trigger?: HTMLElement): void {
  const initial = snapshot();
  const dialog = createDialog('tool-dialog input-files', '下载输入原文', trigger);
  const { el } = dialog;
  el.innerHTML = '<header class="tool-dialog__head"><h2>下载输入原文</h2></header>' +
    '<p>每次只保存所选工作区的输入。保留原始换行及日志前缀，文件可能含敏感信息。</p>' +
    '<ul></ul><p class="input-files__note">普通文本保存为 UTF-8，可用「打开文件」重新载入。输出、类型调整与撤销历史不包含在内。</p>' +
    '<p role="status"></p>';
  const close = makeButton('关闭');
  close.addEventListener('click', dialog.close);
  el.querySelector('header')!.append(close);
  const list = el.querySelector('ul')!;
  const status = el.querySelector<HTMLElement>('[role=status]')!;
  let first: HTMLButtonElement | undefined;
  for (const id of [initial.tab, ...TABS.filter(tab => tab !== initial.tab)]) {
    const input = initial.workspaces[id]?.input;
    if (!input) continue;
    const row = document.createElement('li');
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = LABEL[id] + (id === initial.tab ? ' · 当前' : '');
    const info = document.createElement('span');
    const { lines, chars } = computeStats(input);
    const encoded = hasLoneSurrogate(input);
    info.textContent = lines.toLocaleString('en-US') + ' 行 · ' + chars.toLocaleString('en-US') + ' 字符';
    text.append(title, info);
    if (encoded) {
      const alert = document.createElement('span');
      alert.textContent = '含孤立代理项，将保存成带引号的 JSON 字符串，避免 UTF-8 替换原字符。';
      text.append(alert);
    }
    const ext = encoded ? '.json' : '.txt';
    const save = makeButton('下载 ' + ext, 'btn btn--sm');
    first ??= save;
    save.dataset.workspace = id;
    save.setAttribute('aria-label', '下载' + LABEL[id] + '输入 ' + ext);
    save.addEventListener('click', () => {
      if (!el.open || input !== snapshot().workspaces[id]?.input) {
        save.disabled = true;
        status.textContent = LABEL[id] + '输入已更新，请重新打开。';
        return;
      }
      try {
        const name = 'json-dialect-input-' + id + '-' + timestamp() + ext;
        downloadFile([encoded ? JSON.stringify(input) : input], name, encoded ? 'application/json' : 'text/plain;charset=utf-8', el);
        status.textContent = '已请求下载' + LABEL[id] + '输入。';
      } catch { status.textContent = '无法下载，请检查浏览器的下载设置。'; }
    });
    row.append(text, save);
    list.append(row);
  }
  if (!first) {
    list.hidden = true;
    status.textContent = '各工作区均为空。';
  }
  dialog.show(first ?? close);
}
