import { jsonStringFailure } from '../escapeError.js';
import { errAt, ParseError } from '../errors.js';
import type { Token } from '../lexer.js';

/** 严格 JSON 和 Java 外壳共用。只在失败时定位，不依赖运行时或语言环境的报错文本。 */
export function readJsonString(token: Token): string {
  try {
    return JSON.parse(token.raw) as string;
  } catch {
    const problem = jsonStringFailure(token.body ?? token.raw.slice(1, -1));
    const range = problem.range(token.raw, 1);
    const line = token.line + range.line - 1;
    const col = range.col + (range.line === 1 ? token.col : 0);
    throw new ParseError('bad_value', line, col, problem.message, {
      line, col, start: token.start + range.start, end: token.start + range.end,
    });
  }
}

/** 只诊断已经不符合 JSON_NUMBER 的词元，不转换成 JS 数值。 */
export function badJsonNumber(token: Token): ParseError {
  const { raw } = token;
  const offset = raw.startsWith('-') ? 1 : 0;
  const detail = raw.startsWith('+') ? 'JSON 数字不能以加号开头'
    : raw[offset] === '.' ? '小数点前需要整数部分'
    : /^-?0\d/.test(raw) ? 'JSON 整数部分不能有前导零'
    : /[eE][+-]?$/.test(raw) ? '指数部分缺少数字'
    : /\.(?!\d)/.test(raw) ? '小数点后需要数字'
    : raw.includes('_') ? 'JSON 数字中不能使用下划线'
    : 'JSON 数字格式无效';
  return errAt('bad_value', token, detail);
}
