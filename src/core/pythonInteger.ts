import { ParseError, type Deadline } from './errors.js';
import type { Span } from './ir.js';

// CPython 3.11+ 默认十进制整数输入上限。二、八、十六进制不受这一十进制转换限制。
export const PYTHON_DECIMAL_LIMIT = 4300;
// 进制转换中 BigInt 的单次构造和 toString 不能插入 deadline 检查。
// 仅对需要进制转换的整数限制规模，十进制 JSON 数字直传时不受影响。
const MAX_HEX_DIGITS = 1_000_000;
const MAX_DECIMAL_DIGITS = Math.ceil(MAX_HEX_DIGITS * Math.log10(16));

function tooLarge(at: Span): never {
  throw new ParseError('unsupported_value', at.line, at.col, '整数进制转换超过 400 万位二进制，请拆分或作为字符串处理', at);
}

export function isRadixInteger(raw: string): boolean {
  return /^[+-]?0[bBoOxX]/.test(raw);
}

/** 0x_FF、0o7_5_5、0b101 等 Python 整数字面量。只对通过语法检查的整数字符串做精确换算。 */
export function decimalInteger(raw: string, at: Span, deadline?: Deadline): string {
  const start = raw[0] === '-' || raw[0] === '+' ? 1 : 0;
  const kind = raw[start + 1].toLowerCase();
  const digits = raw.slice(start + 2);
  const pattern = kind === 'x' ? /^[a-f\d_]+$/i : kind === 'o' ? /^[0-7_]+$/ : /^[01_]+$/;
  if (!pattern.test(digits) || digits.includes('__') || digits.endsWith('_')) {
    throw new ParseError('unsupported_value', at.line, at.col, 'Python 进制整数的数字或下划线无效', at);
  }
  const significant = digits.replace(/^[_0]+/, '');
  const width = kind === 'x' ? 4 : kind === 'o' ? 3 : 1;
  if (significant.length > (MAX_HEX_DIGITS * 4 / width + 1) * 2) tooLarge(at);
  const body = significant.replace(/_/g, '') || '0';
  if ((body.length - 1) * width >= MAX_HEX_DIGITS * 4) tooLarge(at);
  deadline?.check(true);
  const n = BigInt('0' + kind + body);
  if (body.length * width > MAX_HEX_DIGITS * 4 && n.toString(16).length > MAX_HEX_DIGITS) tooLarge(at);
  const decimal = n.toString(10);
  deadline?.check(true);
  return raw[0] === '-' ? '-' + decimal : decimal;
}

/** 保留普通整数与所有小数、科学计数法的原始写法。只改写超长十进制整数。 */
export function pythonNumber(raw: string, at: Span, deadline?: Deadline): string {
  if (raw.length <= PYTHON_DECIMAL_LIMIT || /[.eE]/.test(raw)) return raw;
  const negative = raw[0] === '-';
  const digits = negative ? raw.slice(1) : raw;
  if (digits.length <= PYTHON_DECIMAL_LIMIT) return raw;
  if (digits.length > MAX_DECIMAL_DIGITS) tooLarge(at);
  deadline?.check(true);
  const hex = BigInt(digits).toString(16);
  if (hex.length > MAX_HEX_DIGITS) tooLarge(at);
  deadline?.check(true);
  return (negative ? '-0x' : '0x') + hex;
}
