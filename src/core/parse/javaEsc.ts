/** Java 转义输入：先解码字符串外壳，再解析完整的内部 JSON。 */
import { lex, type Token } from '../lexer.js';
import { decodeStringBody } from '../escape.js';
import { parseJson } from './json.js';
import type { ParseOptions, ParseOut } from './engine.js';
import { errAt, ParseError, type Deadline } from '../errors.js';

export function unescapeJavaText(text: string, deadline?: Deadline): string {
  const t = text.trim();
  if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
    return decodeStringBody(t.slice(1, -1), 'java', false, deadline);
  }
  return decodeStringBody(t, 'java', false, deadline);
}

export function parseJavaEsc(toks: Token[], opts: Omit<ParseOptions, 'fmt'>): ParseOut {
  let inner: string;
  let wrapper: Token | undefined;
  if (opts.strict) {
    const outer = toks.filter((t) => t.type !== 'ws');
    const token = outer[0];
    if (outer.length !== 1 || token.type !== 'string' || token.quote !== '"' || token.triple || !token.closed) {
      throw errAt('unexpected_char', outer[1] ?? token, '需要一段完整的双引号包裹字符串');
    }
    try {
      // Java 目标按 JSON 字符串规则生成外壳，严格回读用同一套语法。
      inner = JSON.parse(token.raw) as string;
    } catch {
      throw errAt('bad_value', token, 'Java 外层字符串转义无效');
    }
    wrapper = token;
  } else {
    const raw = opts.rawText ?? toks.map((t) => t.raw).join('');
    inner = unescapeJavaText(raw, opts.deadline);
  }
  const innerToks = lex(inner, { deadline: opts.deadline, decodeStrings: false }).tokens;
  try {
    return parseJson(innerToks, { ...opts, rawText: inner });
  } catch (error) {
    if (!(error instanceof ParseError) || !wrapper || !error.span) throw error;
    let offset = 1;
    for (let i = 0; i < error.span.start && offset < wrapper.raw.length - 1; i++) {
      opts.deadline?.check();
      offset += wrapper.raw[offset] !== '\\' ? 1 : wrapper.raw[offset + 1] === 'u' ? 6 : 2;
    }
    const col = wrapper.col + offset;
    const start = wrapper.start + offset;
    throw new ParseError(error.kind, wrapper.line, col, error.detail, { line: wrapper.line, col, start, end: start });
  }
}
