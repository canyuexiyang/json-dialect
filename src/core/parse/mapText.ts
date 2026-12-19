/** Map.toString() 原文解析：保留空白、原始值和准确偏移，不丢弃尾部内容。 */
import type { JVal, ObjEntry, Span } from '../ir.js';
import { makePath } from '../ir.js';
import type { Mark, Token } from '../lexer.js';
import { normalizeNumber, unescapedQuote } from '../escape.js';
import type { ParseOptions, ParseOut } from './engine.js';
import { ValueIndex } from './valueIndex.js';
import { ParseError } from '../errors.js';
import { lineBreakWidth } from '../lines.js';
import { MAX_DOCUMENT_DEPTH, MAX_DOCUMENT_TOKENS, ProcessingLimitError } from '../limits.js';

export function parseMap(toks: Token[], opts: Omit<ParseOptions, 'fmt'>): ParseOut {
  opts.deadline?.check(true);
  const original = opts.rawText ?? toks.map((t) => t.raw).join('');
  const lines = [0];
  for (let i = 0; i < original.length; i++) {
    opts.deadline?.check();
    const width = lineBreakWidth(original, i);
    if (width) {
      lines.push(i + width);
      i += width - 1;
    }
  }
  function span(start: number, end: number): Span {
    let lo = 0;
    let hi = lines.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid] <= start) lo = mid;
      else hi = mid;
    }
    return { start, end, line: lo + 1, col: start - lines[lo] };
  }
  function fail(start: number, kind: ParseError['kind'], detail: string): never {
    const p = span(start, start);
    throw new ParseError(kind, p.line, p.col, detail, p);
  }
  const marks: Mark[] = [];
  const index = new ValueIndex(opts.collectValues);
  // 以等长空白替换注释，保留原文偏移；裸值中的 # 不当作注释。
  const parts: string[] = [];
  let cursor = 0;
  let quote = '';
  let canQuote = true;
  let previous = '';
  let startOfLine = true;
  let openContainers = 0;
  const lastBreak = Math.max(original.lastIndexOf('\n'), original.lastIndexOf('\r'));
  const lastClose = Math.max(original.lastIndexOf('}'), original.lastIndexOf(']'));
  function isComment(at: number): boolean {
    if (previous === '=') return false;
    if (!openContainers) return true;
    if (!startOfLine && previous !== ',' && previous !== '{' && previous !== '[') return false;
    // 最后一行尚有闭合括号时，#id、#fff 等仍是当前条目的内容。
    if (at > lastBreak && at < lastClose) return false;
    return /\s/.test(original[at + 1] ?? '');
  }
  for (let i = 0; i < original.length; i++) {
    opts.deadline?.check();
    const ch = original[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (canQuote && (ch === '"' || ch === "'")) {
      quote = ch;
      canQuote = false;
      previous = ch;
      startOfLine = false;
    } else if (ch === '#' && (i === 0 || /\s/.test(original[i - 1])) && isComment(i)) {
      const start = i;
      while (i < original.length && !lineBreakWidth(original, i)) { opts.deadline?.check(); i++; }
      parts.push(original.slice(cursor, start), ' '.repeat(i - start));
      cursor = i;
      startOfLine = true;
      const p = span(start, i);
      marks.push({ type: 'comment_stripped', line: p.line, col: p.col, before: original.slice(start, i), after: '' });
    } else if (ch === '\n' || ch === '\r') startOfLine = true;
    else if (!/\s/.test(ch)) {
      if (ch === '{' || ch === '[') openContainers++;
      if (ch === '}' || ch === ']') openContainers--;
      previous = ch;
      startOfLine = false;
      canQuote = '{[(,='.includes(ch);
    }
  }
  const text = cursor ? parts.join('') + original.slice(cursor) : original;
  function trim(start: number, end: number): [number, number] {
    while (start < end && /\s|\uFEFF/.test(text[start])) { opts.deadline?.check(); start++; }
    while (end > start && /\s|\uFEFF/.test(text[end - 1])) { opts.deadline?.check(); end--; }
    return [start, end];
  }
  // 共用 lexer 中的 # 注释、引号与裸值边界不一定符合 Map。
  // 独立核算会实际生成的结构，防止大量 Map 条目隐藏在同一个 lexer token 中。
  let budget = MAX_DOCUMENT_TOKENS;
  function tooMany(at: number): never {
    const point = span(at, at);
    throw new ProcessingLimitError('token_limit', point.line, point.col);
  }
  function consume(count: number, at: number): void {
    budget -= count;
    if (budget < 0) tooMany(at);
  }
  const closeAt = new Map<number, number>();
  const closes: Record<string, string> = { '}': '{', ']': '[', ')': '(' };
  /** 首次扫描验证并记录所有括号配对。进入子容器后只需检查本层的分隔符。 */
  function separators(start: number, end: number, sep: string): number[] {
    const stack: number[] = [];
    const found: number[] = [];
    let q = '';
    let canQuote = true;
    for (let i = start; i < end; i++) {
      opts.deadline?.check();
      const ch = text[i];
      if (q) {
        if (ch === '\\') i++;
        else if (ch === q) q = '';
        continue;
      }
      if (canQuote && (ch === '"' || ch === "'")) q = ch;
      else if ('{[('.includes(ch)) {
        const paired = closeAt.get(i);
        if (paired !== undefined) {
          i = paired;
          canQuote = false;
          continue;
        }
        stack.push(i);
        if (stack.length > (opts.maxDepth ?? MAX_DOCUMENT_DEPTH)) fail(i, 'unexpected_token', '嵌套过深');
      } else if ('}])'.includes(ch)) {
        const open = stack.pop();
        if (open === undefined || text[open] !== closes[ch]) fail(i, 'unexpected_token', '括号不匹配或存在尾部内容');
        if (closeAt.size >= MAX_DOCUMENT_TOKENS / 2) tooMany(i);
        closeAt.set(open, i);
      } else if (ch === sep && stack.length === 0) {
        // 条目整体已经由逗号扫描验证。只按第一个等号拆分，其余等号全是值的一部分。
        if (sep === '=') return [i];
        consume(1, i);
        found.push(i);
      }
      if (!/\s/.test(ch)) canQuote = '{[(,='.includes(ch);
    }
    if (q) fail(end, 'unclosed_quote', 'Map 字符串引号未闭合');
    if (stack.length) fail(end, 'missing_bracket', 'Map 括号未闭合');
    return found;
  }
  function unquote(raw: string, start: number): string {
    if (raw[0] !== '"' && raw[0] !== "'") return raw;
    const close = unescapedQuote(raw, raw[0], 1, opts.deadline);
    if (close < 0) fail(start, 'unclosed_quote', 'Map 字符串引号未闭合');
    if (close !== raw.length - 1) fail(start + close + 1, 'unexpected_token', 'Map 引号结束后还有其他内容');
    return raw.slice(1, -1);
  }
  function node(start: number, end: number, path: string, depth: number): JVal {
    opts.deadline?.check();
    [start, end] = trim(start, end);
    if (depth > (opts.maxDepth ?? MAX_DOCUMENT_DEPTH)) fail(start, 'unexpected_token', '嵌套过深');
    const raw = text.slice(start, end);
    const location = span(start, end);
    if (raw.startsWith('{') || raw.startsWith('[')) {
      consume(2, start);
      const close = raw[0] === '{' ? '}' : ']';
      if (!raw.endsWith(close)) fail(end, 'missing_bracket', 'Map 括号未闭合或尾部有多余内容');
      // 去掉外壳后若遇到负深度，则是并列根结构或尾部残留。
      const commas = separators(start + 1, end - 1, ',');
      const [innerStart, innerEnd] = trim(start + 1, end - 1);
      if (innerStart === innerEnd) {
        return raw[0] === '{' ? { k: 'obj', entries: [], span: location } : { k: 'arr', items: [], span: location };
      }
      const boundaries = [start, ...commas, end - 1];
      const entries: ObjEntry[] = [];
      const items: JVal[] = [];
      const counts = new Map<string, number>();
      for (let i = 0; i < boundaries.length - 1; i++) {
        const [a, b] = trim(boundaries[i] + 1, boundaries[i + 1]);
        if (a === b) {
          // v1.10 / Y-7（D3 拍板）：空分隔项 `{a=1,,b=2}` 不再静默吞掉。
          // 严格档报错并定位；容错档记入修正记录（修复前后均可见）。
          const p = span(boundaries[i] + 1, boundaries[i] + 1);
          if (opts.strict) fail(p.start, 'unexpected_token', 'Map 存在空分隔项（连续分隔符）');
          marks.push({
            type: 'separator_fixed',
            line: p.line,
            col: p.col,
            before: text.slice(boundaries[i], boundaries[i + 1] + 1),
            after: text.slice(boundaries[i], boundaries[i + 1]),
          });
          continue;
        }
        if (raw[0] === '[') {
          items.push(node(a, b, index.enabled ? makePath(path, items.length) : '', depth + 1));
          continue;
        }
        const eq = separators(a, b, '=')[0];
        if (eq === undefined) fail(a, 'missing_colon', '键值分隔符缺失');
        consume(2, a);
        const [keyStart, keyEnd] = trim(a, eq);
        const keyText = unquote(text.slice(keyStart, keyEnd), keyStart);
        const occurrence = counts.get(keyText) ?? 0;
        if (index.enabled) counts.set(keyText, occurrence + 1);
        entries.push({
          key: { k: 'str', value: keyText, span: span(keyStart, keyEnd) },
          val: node(eq + 1, b, index.enabled ? makePath(path, keyText, occurrence) : '', depth + 1),
        });
      }
      return raw[0] === '{' ? { k: 'obj', entries, span: location } : { k: 'arr', items, span: location };
    }
    consume(1, start);
    let value: JVal;
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
      const normalized = normalizeNumber(raw);
      value = { k: 'num', raw: normalized, span: location };
      if (normalized !== raw) marks.push({ type: 'number_normalized', line: location.line, col: location.col, before: raw, after: normalized });
    } else if (/^(true|false)$/i.test(raw)) {
      value = { k: 'bool', value: raw.toLowerCase() === 'true', span: location };
    } else if (/^null$/i.test(raw)) {
      value = { k: 'null', span: location };
    } else {
      value = { k: 'str', value: unquote(raw, start), span: location };
    }
    if (index.enabled) index.add(value, path, value.k === 'str' ? value.value : raw);
    return value;
  }
  const [start, end] = trim(0, text.length);
  if (text[start] !== '{' && text[start] !== '[') fail(start, 'unexpected_token', '不是有效的 Map.toString() 结构');
  const ir = node(start, end, '', 0);
  opts.deadline?.check(true);
  return { ir, marks, ...index.finish() };
}
