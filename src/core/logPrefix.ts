/** 定位完整日志主体。只考虑顶层结构，剥离后必须重新验证整段后缀。 */
import { lex, type Token } from './lexer.js';
import type { Deadline } from './errors.js';
import { isRadixInteger } from './pythonInteger.js';

export interface LogPrefix {
  prefix: string;
  body: string;
  start: number;
}

const CLOSE = new Map([['{', '}'], ['[', ']'], ['(', ')']]);
const SCALAR_WORDS = /^(?:true|false|null|none|nil|[+-]?(?:nan|inf|infinity))$/i;
const SCALAR_NUMBER = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;
const THREAD = /^(?:[A-Za-z_][\w.-]*|\d+)$/;
const BRACKETED_TIME = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/;
const LOG_LEVEL = /^(trace|debug|info|warn(?:ing)?|error|fatal|notice)\b/i;
const LOG_DATE = /^\d{4}-\d\d-\d\d(?=[T\s]|$)/;

export function startsLogHeader(text: string): boolean {
  const line = text.trimStart();
  return LOG_LEVEL.test(line) || LOG_DATE.test(line) ||
    (line[0] === '[' && BRACKETED_TIME.test(line.slice(1, line.indexOf(']'))));
}

function isLogMetadata(
  text: string,
  open: Token,
  close: Token,
  first: Token,
  next: Token | undefined,
  sawHeader: boolean,
): boolean {
  if (open.raw !== '[' || open.line !== close.line || next?.line !== close.line) return false;
  const inner = text.slice(open.end, close.start).trim();
  if (BRACKETED_TIME.test(inner)) return true;
  if (!THREAD.test(inner) || SCALAR_WORDS.test(inner) || (!sawHeader && !startsLogHeader(next.raw))) return false;
  // `[123]` 也可能是第一条数据。同一行已经有日志文字时才把它视为线程号。
  return !/^\d+$/.test(inner) || first !== open;
}

export function findLogPrefix(
  text: string,
  tokens?: readonly Token[],
  deadline?: Deadline,
): LogPrefix | null {
  const significant = (tokens ?? lex(text, { deadline }).tokens).filter((token) => {
    deadline?.check();
    return token.type !== 'ws' && token.type !== 'comment';
  });
  const first = significant[0];
  if (!first ||
      (first.type === 'number' && (SCALAR_NUMBER.test(first.raw) || isRadixInteger(first.raw))) ||
      (first.type === 'ident' && SCALAR_WORDS.test(first.raw))) {
    return null;
  }

  const stack: string[] = [];
  let outer: Token | undefined;
  let sawHeader = false;
  for (let i = 0; i < significant.length; i++) {
    deadline?.check();
    const token = significant[i];
    if (!outer && (token.type === 'ident' || token.type === 'number')) {
      sawHeader ||= startsLogHeader(token.raw);
    }
    if (!outer && token.type === 'string') {
      if (token.closed && token !== first) {
        return { prefix: text.slice(0, token.start), body: text.slice(token.start), start: token.start };
      }
      return null;
    }
    if (token.type !== 'punct') continue;
    const closing = CLOSE.get(token.raw);
    if (closing) {
      outer ??= token;
      stack.push(closing);
    } else if (token.raw === '}' || token.raw === ']' || token.raw === ')') {
      if (stack.pop() !== token.raw || !outer) return null;
      if (stack.length > 0) continue;
      if (isLogMetadata(text, outer, token, first, significant[i + 1], sawHeader)) {
        sawHeader = true;
        outer = undefined;
        continue;
      }
      if (outer === first) return null;
      return { prefix: text.slice(0, outer.start), body: text.slice(outer.start), start: outer.start };
    }
  }
  return null;
}

export function findLogPrefixCandidates(
  text: string,
  tokens?: readonly Token[],
  deadline?: Deadline,
): LogPrefix[] {
  const candidate = findLogPrefix(text, tokens, deadline);
  return candidate ? [candidate] : [];
}
