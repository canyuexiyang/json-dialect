import { MAX_OUTPUT_UNITS } from './limits.js';

/** 搜索使用编辑器文档的 UTF-16 位置（每个换行一个位置），不解释 JSON。 */
export interface FindPattern {
  search: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
  escapes: boolean;
}

export const DEFAULT_FIND: FindPattern = {
  search: '', caseSensitive: false, wholeWord: false, regexp: false, escapes: false,
};
export const MAX_REPLACE_MATCHES = 20_000;
export const MAX_MULTISELECTIONS = 1_000;

export interface FindPosition { from: number; to: number }
export interface FindHit extends FindPosition { index: number }
export interface FindChange extends FindPosition { insert: string }
export type FindAction = 'count' | 'next' | 'previous' | 'replace' | 'replaceAll';

export interface FindRequest {
  text: string;
  pattern: FindPattern;
  selection: FindPosition;
  action: FindAction;
  replacement?: string;
}

export type FindResult =
  | { ok: false; message: string }
  | {
    ok: true;
    /** 只保留前 2 万个匹配的范围。总数与循环导航仍覆盖全文。 */
    ranges: Uint32Array;
    count: number;
    target?: FindHit;
    changes?: FindChange[];
  };

function readEscapes(text: string): string {
  return text.replace(/\\([nrt\\])/g, (_, c) => c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : '\\');
}

/** 选区带实际换行时，转成单行输入框内可以无损往返的表示。 */
export function selectedPattern(text: string, previous: FindPattern): FindPattern {
  if (!text || text.length > 256) return previous;
  const escapes = /[\r\n\t]/.test(text);
  return {
    ...previous, regexp: false, escapes,
    search: escapes
      ? text.replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
      : text,
  };
}

const WORD = /[\p{L}\p{N}\p{M}\p{Pc}]/u;
function word(text: string, at: number): boolean {
  if (at < 0 || at >= text.length) return false;
  const code = text.charCodeAt(at);
  if (code >= 0xdc00 && code <= 0xdfff && at && /[\ud800-\udbff]/.test(text[at - 1])) at--;
  return WORD.test(String.fromCodePoint(text.codePointAt(at)!));
}
function insideWord(text: string, from: number, to: number): boolean {
  return from < to && ((word(text, from - 1) && word(text, from)) || (word(text, to - 1) && word(text, to)));
}

/** $&、$$、$1 至 $99 和命名捕获。按真实长度分段检查，避免先整段膨胀再截断。 */
function expand(replacement: string, match: RegExpExecArray, budget: number): string | undefined {
  let value = '';
  let last = 0;
  for (const ref of replacement.matchAll(/\$(\$|&|\d{1,2}|<[^>]*>)/g)) {
    const id = ref[1];
    let part = ref[0];
    if (id === '$') part = '$';
    else if (id === '&') part = match[0];
    else if (id.startsWith('<')) {
      if (match.groups) part = match.groups[id.slice(1, -1)] ?? '';
    } else {
      const n = Number(id);
      if (n > 0 && n < match.length) part = match[n] ?? '';
      else if (id.length === 2 && Number(id[0]) > 0 && Number(id[0]) < match.length) {
        part = (match[Number(id[0])] ?? '') + id[1];
      }
    }
    if (value.length + ref.index - last + part.length > budget) return;
    value += replacement.slice(last, ref.index) + part;
    last = ref.index + ref[0].length;
  }
  return value.length + replacement.length - last <= budget ? value + replacement.slice(last) : undefined;
}

const tooLarge = (): FindResult => ({ ok: false, message: '替换结果过大，请缩小范围。原文已保留' });

/** 一次扫描计算计数、下一处、上一处和有界替换计划。应用中的用户正则只在可终止的 Worker 内执行。 */
export function findDocument(request: FindRequest): FindResult {
  const { text, pattern, selection, action } = request;
  const { regexp, caseSensitive, wholeWord, escapes } = pattern;
  const search = regexp || !escapes ? pattern.search : readEscapes(pattern.search);
  if (!search) return { ok: true, ranges: new Uint32Array(), count: 0 };
  if (pattern.search.length > 4096) return { ok: false, message: '查找内容超过 4096 个码元，请缩短' };
  let re: RegExp;
  try {
    const source = regexp ? search : search.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
    re = new RegExp(source, caseSensitive ? 'gmu' : 'gimu');
  } catch {
    return { ok: false, message: '正则表达式无效' };
  }

  const replacement = escapes ? readEscapes(request.replacement ?? '') : (request.replacement ?? '');
  const changes: FindChange[] = [];
  const ranges: number[] = [];
  let count = 0;
  let first: FindHit | undefined, last: FindHit | undefined;
  let current: FindHit | undefined, preceding: FindHit | undefined, following: FindHit | undefined;
  let inserted = 0;
  let removed = 0;

  for (let match: RegExpExecArray | null; (match = re.exec(text));) {
    const from = match.index;
    const to = re.lastIndex;
    // 零宽匹配仍需前进一步，避免在代理对中间重复命中同一个位置。
    if (from === to) re.lastIndex += (text.codePointAt(to) ?? 0) > 0xffff ? 2 : 1;
    if (wholeWord && insideWord(text, from, to)) continue;
    const index = ++count;
    if (count <= MAX_REPLACE_MATCHES) ranges.push(from, to);
    const atSelection = from === selection.from && to === selection.to;
    last = { from, to, index };
    first ??= last;
    if (atSelection) current = last;
    else if (to <= selection.from) preceding = last;
    else if (from >= selection.to) following ??= last;

    if (action !== 'replaceAll' && !(action === 'replace' && atSelection)) continue;
    if (count > MAX_REPLACE_MATCHES && action === 'replaceAll') {
      return { ok: false, message: '超过 2 万处，请缩小查找范围或逐处替换' };
    }
    const insert = regexp && replacement.includes('$')
      ? expand(replacement, match, MAX_OUTPUT_UNITS - inserted) : replacement;
    if (insert === undefined || (inserted += insert.length) > MAX_OUTPUT_UNITS) return tooLarge();
    removed += to - from;
    changes.push({ from, to, insert });
  }
  if (changes.length && text.length - removed + inserted > MAX_OUTPUT_UNITS) return tooLarge();

  const target = action === 'previous' ? preceding ?? last
    : action === 'next' || action === 'replace' ? following ?? first : current;
  return { ok: true, count, ranges: Uint32Array.from(ranges), target, changes: changes.length ? changes : undefined };
}

/** 已完整缓存时通过二分导航。与全文扫描一样，零宽命中要跳过光标所在的那一个。 */
export function cachedHit(ranges: Uint32Array, selection: FindPosition, action: 'count' | 'next' | 'previous'): FindHit | undefined {
  const count = ranges.length / 2;
  if (!count) return;
  const previous = action === 'previous';
  const boundary = action === 'next' ? selection.to : selection.from;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const start = ranges[mid * 2];
    const end = ranges[mid * 2 + 1];
    const equal = start === selection.from && end === selection.to;
    const before = previous ? end <= boundary && !equal : start < boundary || (action === 'next' && equal);
    if (before) lo = mid + 1;
    else hi = mid;
  }
  const index = previous ? (lo + count - 1) % count : lo % count;
  const from = ranges[index * 2];
  const to = ranges[index * 2 + 1];
  if (action !== 'count' || (from === selection.from && to === selection.to)) return { from, to, index: index + 1 };
}
