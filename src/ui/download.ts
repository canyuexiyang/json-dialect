/**
 * 下载（FR-E7 / FR-E7a / FR-H6）
 * Blob URL + <a download> —— 扩展页内该方案不需要 downloads 权限。
 */

import type { OutputLang } from '../core/types.js';

export function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  // v1.5 / D24：补毫秒。原来只到秒，同一秒内第二次下载会靠浏览器加 "(1)" 后缀，
  // 用户在导出多份对照时难以分清先后 —— 文件名自带毫秒即可一眼排序。
  return (
    d.getFullYear() +
    p(d.getMonth() + 1) +
    p(d.getDate()) +
    '-' +
    p(d.getHours()) +
    p(d.getMinutes()) +
    p(d.getSeconds()) +
    '-' +
    String(d.getMilliseconds()).padStart(3, '0')
  );
}

/** 扩展名映射（FR-E7 / O-3）：Java 转义串不是合法 Java 源文件，存 .java 会误导 */
const EXT: Record<OutputLang, string> = {
  json: '.json',
  python: '.py',
  java: '.txt',
};

const MIME: Record<OutputLang, string> = {
  json: 'application/json',
  python: 'text/x-python',
  java: 'text/plain',
};

export function fileNameFor(lang: OutputLang): string {
  return 'json-dialect-output-' + timestamp() + EXT[lang];
}

/** 按钮文案（FR-E7a） */
export function downloadLabel(lang: OutputLang): string {
  return '下载 ' + EXT[lang];
}

export function downloadText(text: string, lang: OutputLang): void {
  downloadFile([text], fileNameFor(lang), MIME[lang]);
}

/** 扩展页和各模态窗口共用同一条本机下载路径，关闭时也回收临时 URL。 */
export function downloadFile(parts: BlobPart[], fileName: string, mime: string, host: HTMLElement = document.body): void {
  const url = URL.createObjectURL(new Blob(parts, { type: mime }));
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = fileName;
    host.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
