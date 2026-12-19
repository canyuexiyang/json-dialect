/**
 * 剪贴板三级降级链（FR-E4 / FR-E5 / FR-E6，Spike S-1 验证对象）
 *
 * ① navigator.clipboard.writeText
 * ② textarea + execCommand('copy')
 * ③ 自动全选 + 提示手动 Ctrl/Cmd+C
 */

import { hasLoneSurrogate } from '../core/escape.js';

export type CopyMethod = 'clipboard-api' | 'exec-command' | 'manual' | 'unsupported';

export interface CopyResult {
  ok: boolean;
  method: CopyMethod;
  message: string;
}

/**
 * 尝试把文本写入剪贴板，逐级降级。
 * 弹窗环境下 document 可能因失焦被关闭，因此 ② 必须同步完成、不 await。
 */
export async function copyText(text: string): Promise<CopyResult> {
  if (!text) {
    return { ok: false, method: 'manual', message: '没有可复制内容' };
  }

  if (hasLoneSurrogate(text)) {
    return { ok: false, method: 'unsupported', message: '值含孤立的 Unicode 代理项，无法无损复制。请复制带转义的原文节点' };
  }

  // ① Clipboard API
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard-api', message: '已复制' };
    }
  } catch {
    // 继续降级
  }

  // ② execCommand 降级（同步执行，避免弹窗失焦被关闭）
  try {
    const ok = execCommandCopy(text);
    if (ok) {
      return { ok: true, method: 'exec-command', message: '已复制（降级方案）' };
    }
  } catch {
    // 继续降级
  }

  // ③ 手动复制引导
  return {
    ok: false,
    method: 'manual',
    message: '自动复制失败，已为你全选，请按 Ctrl/Cmd + C',
  };
}

function execCommandCopy(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  // 保持在视口内但不可见，避免触发滚动与焦点跳动
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.width = '1px';
  ta.style.height = '1px';
  ta.style.padding = '0';
  ta.style.border = 'none';
  ta.style.outline = 'none';
  ta.style.opacity = '0';
  // showModal() 会使弹窗外的控件失去焦点能力。在活动弹窗内执行，避免误复制旧选区。
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const host = opener?.closest('dialog[open]') ?? Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body;
  const selection = document.getSelection();
  const prevRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
  ta.addEventListener('copy', (event) => {
    if (!event.clipboardData) return;
    // textarea.value 会把 CR 和 CRLF 都改成 LF，复制时仍要交付原始文本。
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  });
  host.appendChild(ta);
  try {
    ta.focus({ preventScroll: true });
    if (document.activeElement !== ta) return false;
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    return document.execCommand('copy');
  } finally {
    ta.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    if (prevRange?.commonAncestorContainer.isConnected && selection) {
      selection.removeAllRanges();
      selection.addRange(prevRange);
    }
  }
}
