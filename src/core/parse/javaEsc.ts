/** Java 转义输入：先解码字符串外壳，再解析完整的内部 JSON。 */
import { lex, type Token } from '../lexer.js';
import { decodeStringBody, isWrappedByQuotes, unescapedQuote } from '../escape.js';
import { readJsonString } from './jsonDiagnostics.js';
import { parseJson } from './json.js';
import type { ParseOptions, ParseOut } from './engine.js';
import { errAt, ParseError, type Deadline } from '../errors.js';

export function unescapeJavaText(text: string, deadline?: Deadline): string {
  const t = text.trim();
  if (isWrappedByQuotes(t, '"', deadline)) {
    return decodeStringBody(t.slice(1, -1), 'java', false, deadline);
  }
  // 支持删除了最外层引号的 Java 片段（如 {\"a\":1}）。混用普通双引号
  // 与转义引号的损坏 JSON 不能再次解码，否则会丢反斜杠，甚至改变数组边界。
  if (!t.includes('\\') || unescapedQuote(t, '"', 0, deadline) >= 0) {
    throw errAt('unexpected_char', undefined, 'Java 片段需要成对的外层引号，或已转义的字符串内容');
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
    // Java 目标按 JSON 字符串规则生成外壳，严格回读用同一套语法。
    inner = readJsonString(token);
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
    const { raw, start: origin, line } = wrapper;
    let offset = 1;
    let consumed = 0;
    const advance = (limit: number) => {
      while (consumed < limit && offset < raw.length - 1) {
        opts.deadline?.check();
        offset += raw[offset] !== '\\' ? 1 : raw[offset + 1] === 'u' ? 6 : 2;
        consumed++;
      }
      return origin + offset;
    };
    const start = advance(error.span.start);
    const col = wrapper.col + offset;
    const end = advance(error.span.end);
    throw new ParseError(error.kind, line, col, error.detail, { line, col, start, end });
  }
}
