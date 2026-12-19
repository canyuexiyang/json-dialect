import type { InlineDifference } from '../core/diff.js';
import { previewText } from './nodeText.js';

/** 保留共同文本，突出连续变动范围。长值优先展示变化附近，复制与下载另取完整数据。 */
export function showInlineDifference(
  el: HTMLElement, text: string, diff: InlineDifference | undefined, left: boolean, limit = Infinity,
): void {
  if (!diff) { el.textContent = text.length > limit ? previewText(text, limit) : text; return; }
  const { start } = diff;
  const end = left ? diff.leftEnd : diff.rightEnd;
  const mark = document.createElement('mark');
  mark.className = left ? 'cmp__mark--left' : 'cmp__mark--right';
  if (text.length <= limit) {
    mark.textContent = text.slice(start, end);
    el.append(text.slice(0, start), mark, text.slice(end));
    return;
  }
  const context = Math.floor(limit / 4);
  let from = Math.max(0, start - context);
  let to = Math.min(text.length, end + context);
  if (from && text.charCodeAt(from) >= 0xdc00 && text.charCodeAt(from) <= 0xdfff) from--;
  if (to < text.length && text.charCodeAt(to) >= 0xdc00 && text.charCodeAt(to) <= 0xdfff) to++;
  mark.textContent = previewText(text.slice(start, end), context * 2);
  el.append((from ? '…' : '') + text.slice(from, start), mark, text.slice(end, to) + (to < text.length ? '…' : ''));
}
