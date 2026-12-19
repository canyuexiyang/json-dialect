import {
  batchArrayUnits, BATCH_OUTPUT_LIMIT, type BatchCandidate, type BatchResult, type BatchRow,
} from './batch.js';
import { MAX_DOCUMENT_DEPTH, MAX_DOCUMENT_TOKENS, MAX_OUTPUT_UNITS, OutputBuilder, ProcessingLimitError } from './limits.js';

export type BatchFilter = BatchRow['status'] | 'all' | 'duplicate' | 'fixed' | 'repaired';
export type BatchChange = { ok: true; result: BatchResult } | { ok: false; message: string };
export type SuccessfulRow = Extract<BatchRow, { status: 'success' }>;
const STALE = '批次或原文位置已变更，请重新检查记录。';

function sameRange(a: BatchRow, b: BatchRow): boolean {
  return a.fileNo === b.fileNo && a.line === b.line && a.endLine === b.endLine && a.start === b.start && a.end === b.end;
}

/** 更新时核对原始行身份、来源范围与输出额度，成功后整体替换，不在旧批次上逐条写入。 */
function applyRows(batch: BatchResult, changes: ReadonlyMap<BatchRow, BatchRow>): BatchChange {
  if (!batch.complete || batch.error || !changes.size) return { ok: false, message: STALE };
  const rows = batch.rows.slice();
  const stats = { ...batch.stats };
  let replaced = 0;
  for (let index = 0; index < rows.length; index++) {
    const before = rows[index];
    const after = changes.get(before);
    if (!after) continue;
    if (!sameRange(before, after)) return { ok: false, message: STALE };
    rows[index] = after;
    stats[before.status]--;
    stats[after.status]++;
    replaced++;
  }
  if (replaced !== changes.size) return { ok: false, message: STALE };
  if (batchArrayUnits(rows) > MAX_OUTPUT_UNITS) return { ok: false, message: BATCH_OUTPUT_LIMIT };
  return { ok: true, result: { complete: true, rows, stats } };
}

export function acceptPrefixes(
  batch: BatchResult,
  selected: readonly BatchCandidate[],
  response: BatchResult,
): BatchChange {
  if (!response.complete || response.error || selected.length !== response.rows.length) {
    return { ok: false, message: response.error ?? '前缀处理结果不完整，原批次未改动。' };
  }
  const changes = new Map<BatchRow, BatchRow>();
  for (let i = 0; i < selected.length; i++) {
    const before = selected[i];
    const after = response.rows[i];
    if (changes.has(before) || (after.status !== 'success' && after.status !== 'error')) return { ok: false, message: STALE };
    changes.set(before, after);
  }
  return applyRows(batch, changes);
}

/** 修订只替换该条导出用的标准 JSON。位置始终指向原始文本，重复修订可还原到最初失败态。 */
export function repairBatchRow(batch: BatchResult, row: BatchRow, validated: SuccessfulRow): BatchChange {
  const error = row.status === 'error' ? row.error : row.status === 'success' ? row.repairedFrom : undefined;
  if (!error) return { ok: false, message: '仅支持修订失败或已修订的记录。' };
  const { json, fixes, duplicates } = validated;
  const replacement: SuccessfulRow = {
    ...(row.fileNo === undefined ? {} : { fileNo: row.fileNo }),
    line: row.line, start: row.start, end: row.end, endLine: row.endLine,
    status: 'success', json, fixes, duplicates, repairedFrom: error,
  };
  return applyRows(batch, new Map([[row, replacement]]));
}

export function undoBatchRepair(batch: BatchResult, row: BatchRow): BatchChange {
  if (row.status !== 'success' || !row.repairedFrom) return { ok: false, message: '该条记录没有修订。' };
  const before: BatchRow = {
    ...(row.fileNo === undefined ? {} : { fileNo: row.fileNo }),
    line: row.line, start: row.start, end: row.end, endLine: row.endLine,
    status: 'error', error: row.repairedFrom,
  };
  return applyRows(batch, new Map([[row, before]]));
}

function matches(row: BatchRow, filter: BatchFilter): boolean {
  if (filter === 'all' || filter === row.status) return true;
  if (row.status !== 'success') return false;
  if (filter === 'duplicate') return row.duplicates > 0;
  if (filter === 'fixed') return row.fixes > 0;
  if (filter === 'repaired') return !!row.repairedFrom;
  return false;
}

/** 列表筛选永不改变导出范围；搜索完整原文、生成结果和错误消息，含隐藏在省略号之后的内容。 */
export function* searchBatch(
  input: string,
  batch: BatchResult,
  filter: BatchFilter,
  query: string,
  fileNo?: number,
): Generator<number, readonly BatchRow[]> {
  if (!fileNo && !query && filter === 'all') return batch.rows;
  const needle = query.toLowerCase();
  const rows: BatchRow[] = [];
  for (let i = 0; i < batch.rows.length; i++) {
    const row = batch.rows[i];
    if ((!fileNo || fileNo === row.fileNo) && matches(row, filter)) {
      const output = row.status === 'success' ? row.json : row.status === 'error' ? row.error.message : '';
      if (!needle || output.toLowerCase().includes(needle) || input.slice(row.start, row.end).toLowerCase().includes(needle)) {
        rows.push(row);
      }
    }
    if ((i + 1) % 512 === 0 && i + 1 < batch.rows.length) yield i + 1;
  }
  return rows;
}

export type IssueReport = { ok: true; count: number; text: string } | { ok: false; message: string };

/**
 * 仅用于 batchOutputParts 生成的数组（已校验且最小化，每项末尾换行）。
 * 按单文档词法器的计数规则检查额外一层数组与合并后的词元数。
 * 不在主线程再次解析整批，也不再创建 IR。码点数闸门仍由 setInput 统一执行。
 */
export function batchArrayProblem(text: string): string | undefined {
  let depth = 0;
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') continue;
    if (++tokens > MAX_DOCUMENT_TOKENS) return '合并后超过单份文档的词元上限，请复制或下载。';
    if (ch === ']' || ch === '}') { depth--; continue; }
    if (ch === ',' || ch === ':') continue;
    if (depth > MAX_DOCUMENT_DEPTH) return '合并后超过单份文档的嵌套上限，请复制或下载。';
    if (ch === '[' || ch === '{') depth++;
    else if (ch === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
    } else {
      // 数字、true、false 和 null 均占一个词元。
      while (i + 1 < text.length && !',]}\n'.includes(text[i + 1])) i++;
    }
  }
}

/** 仅显式请求排错文件时携带原始行。JSON 转义 CR、LF 等控制字符，每条问题记录占一个物理行。 */
export function* batchIssues(
  input: string, batch: BatchResult, filenames?: readonly string[],
): Generator<number, IssueReport> {
  if (!batch.complete || batch.error) return { ok: false, message: '批次尚未完整处理。' };
  const output = new OutputBuilder();
  let count = 0;
  try {
    for (let i = 0; i < batch.rows.length; i++) {
      const row = batch.rows[i];
      if (row.status === 'error' || row.status === 'candidate') {
        const detail = row.status === 'candidate'
          ? { prefixLength: row.prefixLength }
          : { error: row.error };
        const metadata = JSON.stringify({
          fileNo: row.fileNo, fileName: row.fileNo ? filenames?.[row.fileNo - 1] : undefined,
          line: row.line, endLine: row.endLine ?? row.line, status: row.status, ...detail,
        });
        output.push(metadata.slice(0, -1) + ',"source":"');
        // 控制字符转义后可能膨胀六倍。先分块核算，避免一次创建超大临时字符串。
        for (let start = row.start; start < row.end;) {
          let end = Math.min(start + 64 * 1024, row.end);
          if (end < row.end && input.charCodeAt(end - 1) >= 0xd800 && input.charCodeAt(end - 1) <= 0xdbff) end--;
          output.push(JSON.stringify(input.slice(start, end)).slice(1, -1));
          start = end;
          if (end < row.end) yield i;
        }
        output.push('"}\n');
        count++;
      }
      if ((i + 1) % 256 === 0 && i + 1 < batch.rows.length) yield i + 1;
    }
    return count ? { ok: true, count, text: output.finish() } : { ok: false, message: '没有失败或待确认的记录。' };
  } catch (error) {
    if (error instanceof ProcessingLimitError) return { ok: false, message: '问题清单过大，请拆分输入后重试。' };
    throw error;
  }
}
