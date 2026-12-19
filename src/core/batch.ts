import { convert, type ConvertResult } from './index.js';
import { startsLogHeader } from './logPrefix.js';
import { clipSnippet } from './fixLog.js';
import { MAX_BATCH_LINES, MAX_DOCUMENT_DEPTH, MAX_OUTPUT_UNITS } from './limits.js';

export type BatchMode = 'ndjson' | 'logs' | 'documents';
export const MAX_BATCH_FILES = 100;

const CLOSE = new Map([['{', '}'], ['[', ']'], ['(', ')']]);

interface LineRange {
  /** 多文件批次内的文件编号，从 1 开始。行号相对该文件，偏移仍相对整批。 */
  fileNo?: number;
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
  | {
    status: 'success'; json: string; fixes: number; duplicates: number;
    /** 单条修订前的错误。只在当前批次内用于撤销，原文仍由 start/end 指向。 */
    repairedFrom?: NonNullable<ConvertResult['error']>;
  }
  | { status: 'error'; error: NonNullable<ConvertResult['error']> }
  | { status: 'skipped' }
));

export interface BatchResult {
  /** 只有所有记录均处理完成后才允许导出。 */
  complete: boolean;
  rows: BatchRow[];
  stats: Record<BatchRow['status'], number>;
  error?: string;
}

export interface BatchRequest {
  input: string;
  mode: BatchMode;
  /** 按选择顺序直接拼接的文本，每个文件独立的结束偏移（半开）。文件名无需传入 Worker。 */
  fileEnds?: readonly number[];
  /** 仅重算用户确认过前缀的行。 */
  candidates?: BatchCandidate[];
  /** 手工修订一条记录。按一份严格 JSON 解读，支持分行排版。 */
  single?: boolean;
}

export type BatchMessage =
  | { type: 'progress'; processed: number }
  | { type: 'complete'; result: BatchResult };

function* lineRanges(text: string): Generator<LineRange> {
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (let line = 1; start < text.length; line++) {
    const newline = breaks.exec(text);
    yield { line, start, end: newline?.index ?? text.length };
    if (!newline) break;
    start = breaks.lastIndex;
  }
}

function physicalLines(text: string, limit = MAX_BATCH_LINES): number {
  const breaks = /\r\n?|\n/g;
  let lines = text.length && !/[\r\n]$/.test(text) ? 1 : 0;
  while (lines <= limit && breaks.test(text)) lines++;
  return lines;
}

/** 每份文件分别计数，前一份的 CR 与后一份的 LF 绝不合并。超限时不处理前半批。 */
export function batchInputProblem(input: string, ends: readonly number[] = [input.length]): string | undefined {
  const invalid = '文件边界无效，请重新载入。';
  if (!ends.length || ends.length > MAX_BATCH_FILES || ends.at(-1) !== input.length) return invalid;
  let from = 0, remaining = MAX_BATCH_LINES;
  for (const end of ends) {
    if (!Number.isInteger(end) || end < from || end > input.length) return invalid;
    remaining -= physicalLines(input.slice(from, end), remaining);
    if (remaining < 0) return '单批最多处理 100,000 行。请将输入拆分后再试。';
    from = end;
  }
}

interface LogRange extends LineRange {
  problem?: NonNullable<ConvertResult['error']>;
}

/** 保留跨行容器，避免内部标量被视为独立记录。由转换器检验容器语法。 */
function* logRanges(text: string): Generator<LogRange> {
  const stack: string[] = [];
  // 超过解析器上限后只计深度，不按输入字符数无限堆叠括号。
  let overflow = 0;
  let quote = '';
  let first: LineRange | undefined;
  let previous: LineRange | undefined;
  let problem: LogRange['problem'];

  function unfinished(begin: LineRange, end: LineRange): LogRange {
    const string = quote.length === 3;
    return {
      ...begin,
      endLine: end.line,
      end: end.end,
      problem: problem ?? {
        kind: string ? 'unclosed_quote' : 'missing_bracket',
        line: end.line,
        col: end.end - end.start,
        message: string ? '日志多行字符串未闭合' : '日志容器未闭合',
      },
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
        overflow = 0;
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
      if (closing && stack.length >= MAX_DOCUMENT_DEPTH) {
        overflow++;
        problem ??= {
          kind: 'unexpected_token', line: line.line, col: i - line.start,
          message: '日志容器嵌套超过 ' + MAX_DOCUMENT_DEPTH + ' 层，已保留整条记录',
        };
      } else if (closing) stack.push(closing);
      else if (ch === '}' || ch === ']' || ch === ')') {
        if (overflow) overflow--;
        else if (stack.at(-1) === ch) stack.pop();
        else {
          problem ??= { kind: 'unexpected_token', line: line.line, col: i - line.start, message: '日志容器括号不匹配' };
          if (stack[0] === ch) stack.length = 0;
        }
      }
    }
    if (quote.length === 1) quote = '';
    if (stack.length || quote.length === 3) {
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

/** 不能用换行简单拼接。每个文件从空的引号和括号栈开始，原始行号从 1 重新计算。 */
function* documentRanges(input: string, mode: BatchMode, fileEnds?: readonly number[]): Generator<LogRange> {
  const ends = fileEnds ?? [input.length];
  let start = 0;
  for (const [index, end] of ends.entries()) {
    const text = input.slice(start, end);
    const fileNo = fileEnds ? index + 1 : undefined;
    if (mode === 'documents') {
      yield { fileNo, start, end, line: 1, endLine: physicalLines(text) || 1 };
    } else {
      const ranges = mode === 'ndjson' ? lineRanges(text) : logRanges(text);
      if (fileNo === undefined) yield* ranges;
      else for (const row of ranges) yield { ...row, fileNo, start: start + row.start, end: start + row.end };
    }
    start = end;
  }
}

function convertLine(input: string, range: LogRange, mode: BatchMode, prefixLength = 0): BatchRow {
  const { problem, line, start, end, endLine } = range;
  const location: LineRange = endLine && endLine !== line ? { line, start, end, endLine } : { line, start, end };
  if (range.fileNo !== undefined) location.fileNo = range.fileNo;
  if (problem) return { ...location, status: 'error', error: problem };
  const text = input.slice(start, end);
  if (!text.trim()) {
    if (mode === 'documents') return {
      ...location, status: 'error',
      error: { kind: 'empty_input', line: 1, col: 0, message: '文件中没有 JSON 值' },
    };
    return { ...location, status: 'skipped' };
  }
  const result = convert(text, {
    ...(mode !== 'logs' ? { force: 'json', strictOnly: true, noPrefixHint: true } : {}),
    target: 'json',
    minify: true,
    collectValues: false,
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

/** 数组起止和末尾 LF 共四个字符，最后一项没有逗号。 */
export function batchArrayUnits(rows: readonly BatchRow[]): number {
  let units = 3;
  for (const row of rows) if (row.status === 'success') units += row.json.length + 2;
  return units;
}

export const BATCH_OUTPUT_LIMIT = '整批结果过大，已停止生成。请拆分输入后重试。';

/** Worker 与主线程分段模式共享相同处理流程，结果只保留原文位置与导出所需的文本。 */
export function createBatchJob({ input, mode, candidates, single, fileEnds }: BatchRequest) {
  const ranges: Iterator<LogRange & { prefixLength?: number }> = single
    ? [{ line: 1, start: 0, end: input.length }].values()
    : candidates ? candidates.values()
      : documentRanges(input, mode, fileEnds);
  const emptyStats = () => ({ success: 0, error: 0, skipped: 0, candidate: 0 });
  const result: BatchResult = { complete: false, rows: [], stats: emptyStats() };
  let outputUnits = 3;
  if (!candidates || single) {
    const problem = batchInputProblem(input, fileEnds);
    if (problem) result.error = problem;
  }

  function step(maxRows = Infinity, stopAt = Infinity): boolean {
    if (result.error || result.complete) return true;
    for (let count = 0; count < maxRows; count++) {
      const range = ranges.next();
      if (range.done) { result.complete = true; return true; }
      const row = convertLine(input, range.value, single ? 'ndjson' : mode, range.value.prefixLength);
      if (row.status === 'success') {
        outputUnits += row.json.length + 2;
        if (outputUnits > MAX_OUTPUT_UNITS) {
          result.error = BATCH_OUTPUT_LIMIT;
          result.rows.length = 0;
          result.stats = emptyStats();
          return true;
        }
      }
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
  if (!result.complete || result.error || !result.stats.success) return null;
  if (!allowPartial && (result.stats.error || result.stats.candidate)) return null;
  if (batchArrayUnits(result.rows) > MAX_OUTPUT_UNITS) return null;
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
