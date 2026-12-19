import type { Token } from '../lexer.js';
import { isRadixInteger } from '../pythonInteger.js';

/** 只识别紧邻字面量的前缀。字节串与插值串也要识别，以便明确拒绝执行或猜测类型。 */
export function stringPrefix(token: Token | undefined, next: Token | undefined): string | undefined {
  if (token?.type !== 'ident' || next?.type !== 'string' || token.end !== next.start) return;
  if (/^(?:[rubf]|br|rb|fr|rf)$/i.test(token.raw)) return token.raw.toLowerCase();
}

/** 跳过已经转义的反斜杠。字面量 "\\x41" 是合法 JSON，不能误作 Python 十六进制转义。 */
function pythonEscape(raw: string): boolean {
  for (let i = raw.indexOf('\\'); i >= 0; i = raw.indexOf('\\', i + 2)) {
    if ('avxUN01234567\r\n'.includes(raw[i + 1])) return true;
  }
  return false;
}

/**
 * 加权信号中双引号键可能压过一个 True，或让 Python 特有的字面量无从识别。
 * 此处仅决定是否值得用同一份词元验证严格 Python 文档，绝不以局部命中改判。
 */
export function pythonSyntax(t: Token, next: Token | undefined, depth: number): boolean {
  if (t.type === 'string') {
    return t.quote === "'" || !!t.triple || (depth > 0 && next?.type === 'string') || pythonEscape(t.raw);
  }
  if (t.type === 'number') return t.raw.includes('_') || next?.raw === ':' || isRadixInteger(t.raw);
  if (t.type === 'invalid' && (t.raw === '+' || t.raw === '-') && next?.type === 'number') return true;
  if (t.type === 'ident') return !!stringPrefix(t, next);
  return t.raw === '(';
}
