import { convert, type ConvertResult } from './index.js';
import { startsLogHeader } from './logPrefix.js';
import { clipSnippet } from './fixLog.js';

export type BatchMode = 'ndjson' | 'logs';

const MAX_BATCH_LINES = 100_000;
const CLOSE = new Map([['{', '}'], ['[', ']'], ['(', ')']]);

interface LineRange {
  line: number;
  endLine?: number;
  start: number;
  end: number;
}

export interface BatchCandidate extends LineRange {
  status: 'candidate';
  prefixLength: number;
}

export type BatchRow = BatchCandidate | (LineRange & (
  | { status: 'success'; json: string; fixes: number; duplicates: number }
  | { status: 'error'; error: NonNullable<ConvertResult['error']> }
  | { status: 'skipped' }
));

export interface BatchResult {
  rows: BatchRow[];
  stats: Record<BatchRow['status'], number>;
  error?: string;
}

export interface BatchRequest {
  input: string;
  mode: BatchMode;
  /** 仅重算用户确认过前缀的行。 */
  candidates?: BatchCandidate[];
}

export type BatchMessage =
  | { type: 'progress'; processed: number }
  | { type: 'complete'; result: BatchResult };

function* lineRanges(text: string): Generator<LineRange> {
  let start = 0;
  for (let line = 1; start < text.length; line++) {
    const newline = text.indexOf('\n', start);
    const boundary = newline < 0 ? text.length : newline;
    const end = newline >= 0 && text[boundary - 1] === '\r' ? boundary - 1 : boundary;
    yield { line, start, end };
    start = boundary + 1;
  }
}

function exceedsLineLimit(text: string): boolean {
  let start = 0;
  for (let i = 0; i < MAX_BATCH_LINES && start < text.length; i++) {
    const newline = text.indexOf('\n', start);
    if (newline < 0) return false;
    start = newline + 1;
  }
  return start < text.length;
}

interface LogRange extends LineRange {
  problem?: NonNullable<ConvertResult['error']>;
}

/** 保留跨行容器，避免内部标量被视为独立记录。由转换器检验容器语法。 */
function* logRanges(text: string): Generator<LogRange> {
  const stack: string[] = [];
  let quote = '';
  let first: LineRange | undefined;
  let previous: LineRange | undefined;
  let problem: LogRange['problem'];

  function unfinished(begin: LineRange, end: LineRange): LogRange {
    return {
      ...begin,
      endLine: end.line,
      end: end.end,
      problem: problem ?? { kind: 'missing_bracket', line: end.line, col: end.end - end.start, message: '日志容器未闭合' },
    };
  }

  for (const line of lineRanges(text)) {
    if (first && previous && !quote && !/[ \t]/.test(text[line.start])) {
      const next = text.slice(line.start, line.end);
      if (startsLogHeader(next) && /\s[{\["(]/.test(next)) {
        yield unfinished(first, previous);
        first = undefined;
        problem = undefined;
        stack.length = 0;
      }
    }

    for (let i = line.start; i < line.end; i++) {
      const ch = text[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (quote) {
        if (text.startsWith(quote, i)) {
          i += quote.length - 1;
          quote = '';
        }
        continue;
      }
      if (ch === '#' && (i === line.start || /\s/.test(text[i - 1]))) break;
      if (ch === '"' || ch === "'" && (i === line.start || !/[\p{L}\p{N}_]/u.test(text[i - 1]))) {
        quote = text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
        continue;
      }
      const closing = CLOSE.get(ch);
      if (closing) stack.push(closing);
      else if (ch === '}' || ch === ']' || ch === ')') {
        if (stack.at(-1) === ch) stack.pop();
        else {
          problem ??= { kind: 'unexpected_token', line: line.line, col: i - line.start, message: '日志容器括号不匹配' };
          if (stack[0] === ch) stack.length = 0;
        }
      }
    }
    if (quote.length === 1) quote = '';
    if (stack.length) {
      first ??= line;
      previous = line;
      continue;
    }

    const range = first ? { ...first, endLine: line.line, end: line.end } : line;
    yield problem ? { ...range, problem } : range;
    first = undefined;
    previous = undefined;
    problem = undefined;
    stack.length = 0;
    quote = '';
  }
  if (first && previous) yield unfinished(first, previous);
}

function convertLine(input: string, range: LogRange, ndjson: boolean, prefixLength = 0): BatchRow {
  const { problem, line, start, end, endLine } = range;
  const location = endLine && endLine !== line ? { line, start, end, endLine } : { line, start, end };
  if (problem) return { ...location, status: 'error', error: problem };
  const text = input.slice(start, end);
  if (!text.trim()) return { ...location, status: 'skipped' };
  const result = convert(text, {
    ...(ndjson ? { force: 'json', strictOnly: true, noPrefixHint: true } : {}),
    target: 'json',
    minify: true,
    strippedPrefix: prefixLength ? text.slice(0, prefixLength) : undefined,
  });
  if (result.keyConflict) {
    const { line: relativeLine, col, key } = result.keyConflict;
    return {
      ...location,
      status: 'error',
      error: {
        kind: 'key_collision',
        line: line + relativeLine - 1,
        col,
        message: '目标 JSON 的键 ' + JSON.stringify(clipSnippet(key)) + ' 冲突，已保留原文',
      },
    };
  }
  if (result.status === 'ok' || result.status === 'fixed' || result.status === 'fallback') {
    return {
      ...location,
      status: 'success',
      json: result.output,
      fixes: result.fixes.length,
      duplicates: result.duplicates?.count ?? 0,
    };
  }
  if (!prefixLength && result.prefixHint) {
    return { ...location, status: 'candidate', prefixLength: result.prefixHint.prefix.length };
  }
  const error = result.error ?? { kind: 'empty_input', line: 1, col: 0, message: '没有可转换的有效内容' };
  const errorLine = line + error.line - 1;
  const message = error.message.replace(/^第 \d+ 行/, '第 ' + errorLine + ' 行');
  return { ...location, status: 'error', error: { ...error, line: errorLine, message } };
}

/** Worker 与主线程分段模式共享相同处理流程，结果只保留原文位置与导出所需的文本。 */
export function createBatchJob({ input, mode, candidates }: BatchRequest) {
  const ndjson = mode === 'ndjson';
  const ranges: Iterator<LogRange & { prefixLength?: number }> = candidates
    ? candidates.values()
    : ndjson ? lineRanges(input) : logRanges(input);
  const result: BatchResult = { rows: [], stats: { success: 0, error: 0, skipped: 0, candidate: 0 } };
  if (!candidates && exceedsLineLimit(input)) {
    result.error = '单批最多处理 100,000 行。请将输入拆分后再试。';
  }

  function step(maxRows = Infinity, stopAt = Infinity): boolean {
    if (result.error) return true;
    for (let count = 0; count < maxRows; count++) {
      const range = ranges.next();
      if (range.done) return true;
      const row = convertLine(input, range.value, ndjson, range.value.prefixLength);
      result.rows.push(row);
      result.stats[row.status]++;
      if (performance.now() >= stopAt) break;
    }
    return false;
  }

  return { result, step };
}

/** 直接使用转换器生成的 JSON 文本，避免经过 JS Number 导致大整数精度丢失。 */
export function batchOutputParts(result: BatchResult, format: 'json' | 'ndjson', allowPartial = false): string[] | null {
  if (!result.stats.success || (!allowPartial && (result.stats.error || result.stats.candidate))) return null;
  const parts: string[] = format === 'json' ? ['[\n'] : [];
  let remaining = result.stats.success;
  for (const row of result.rows) {
    if (row.status !== 'success') continue;
    remaining--;
    parts.push(row.json, format === 'json' && remaining > 0 ? ',\n' : '\n');
  }
  if (format === 'json') parts.push(']\n');
  return parts;
}
