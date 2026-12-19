import { copyText, type CopyResult } from './clipboard.js';
import { createDialog, makeButton } from './dialogs.js';

export function openStructureCopy(text: string, label: string, trigger?: HTMLElement): void {
  const dialog = createDialog('structure-copy', label, trigger);
  const title = document.createElement('h2');
  title.textContent = label;
  const help = document.createElement('p');
  help.textContent = '自动复制失败，请按 Ctrl/Cmd + C。';
  const area = document.createElement('textarea');
  area.setAttribute('aria-label', label);
  area.readOnly = true;
  area.value = text;
  area.addEventListener('copy', (event) => {
    if (!event.clipboardData || area.selectionStart !== 0 || area.selectionEnd !== area.value.length) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  });
  const close = makeButton('关闭', 'btn btn--ghost structure-copy__close');
  close.addEventListener('click', dialog.close);
  dialog.el.append(title, help, area, close);
  dialog.show(area);
  area.select();
}

/** 空字符串也是可以复制的节点值。 */
export async function copyStructureValue(text: string): Promise<CopyResult> {
  if (text) return copyText(text);
  try {
    await navigator.clipboard.writeText('');
    return { ok: true, method: 'clipboard-api', message: '已复制' };
  } catch {
    return { ok: false, method: 'manual', message: '自动复制失败，当前值为空字符串' };
  }
}
