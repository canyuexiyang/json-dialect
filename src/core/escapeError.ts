import { brokenEscapeEnd, characterName, codeLabel } from './unicode.js';

/** 失败范围采用原文 UTF-16 半开区间，行从 1 开始，列从 0 开始。 */
export interface EscapeRange {
  start: number;
  end: number;
  line: number;
  col: number;
}

export class EscapeInputError extends Error {
  constructor(message: string, readonly start: number, readonly end = start + 1) {
    super(message);
  }

  range(text: string, offset: number): EscapeRange {
    const start = Math.min(text.length, offset + this.start);
    let end = Math.min(text.length, offset + this.end);
    // 错误片段末尾可能是缺损的 %xx 或 \uXXXX 后跟补充平面字符。
    if (end < text.length && end > 0 && /[\ud800-\udbff]/.test(text[end - 1]) && /[\udc00-\udfff]/.test(text[end])) end++;
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < start; i++) {
      if (text[i] === '\r' || text[i] === '\n') {
        if (text[i] === '\r' && text[i + 1] === '\n' && i + 1 < start) i++;
        line++;
        lineStart = i + 1;
      }
    }
    return { start, end, line, col: start - lineStart };
  }
}

export function requireUtf8(text: string, format: string): void {
  const at = text.search(/[\ud800-\udfff]/u);
  if (at >= 0) throw new EscapeInputError('含孤立的 Unicode 代理项，无法无损编码为 ' + format, at);
}

/** 严格解码已失败时给出稳定的位置，不解析浏览器本地化的异常文案。 */
export function jsonStringFailure(text: string): EscapeInputError {
  const message = '字符串不符合 JSON 转义语法';
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp < 32) return new EscapeInputError(message + '，请转义控制字符 ' + codeLabel(cp) + ' ' + characterName(cp), i);
    if (text[i] === '"') return new EscapeInputError(message + '，双引号需要转义', i);
    if (text[i] !== '\\') continue;
    const c = text[i + 1];
    if (c === 'u') {
      if (!/^[0-9A-Fa-f]{4}$/.test(text.slice(i + 2, i + 6))) {
        return new EscapeInputError(message + '，\\u 后需要四位十六进制', i, brokenEscapeEnd(text, i + 2, 4));
      }
      i += 5;
    } else if (!c || !'"\\/bfnrt'.includes(c)) {
      return new EscapeInputError(message + '，未知或不完整的转义', i, Math.min(i + 2, text.length));
    } else i++;
  }
  return new EscapeInputError(message, 0);
}

/**
 * 只有原文中的代理项和有效的 \uXXXX 会产生代理码元。按出现次数回查，
 * 可区分同样的高代理项在前面已配对、后面落单的情况，并跳过转义后的反斜杠。
 */
export function surrogateFailure(body: string, decoded: string, literal: boolean): Error {
  const message = '解码结果含孤立的 Unicode 代理项，无法无损导出为文本。请保留原转义';
  if (!literal) {
    const index = body.search(/[\ud800-\udfff]/u);
    return index < 0 ? new Error(message) : new EscapeInputError(message, index);
  }
  const position = decoded.search(/[\ud800-\udfff]/u);
  const wanted = decoded.charCodeAt(position);
  let previous = 0;
  for (let i = 0; i < position; i++) if (decoded.charCodeAt(i) === wanted) previous++;
  const units = /\\(?:\\|u[0-9a-fA-F]{4})|[\ud800-\udfff]/g;
  for (const match of body.matchAll(units)) {
    const token = match[0];
    const code = token.length === 6 ? parseInt(token.slice(2), 16) : token.charCodeAt(0);
    if (code === wanted && previous-- === 0) {
      return new EscapeInputError(message, match.index, match.index + token.length);
    }
  }
  return new Error(message);
}
