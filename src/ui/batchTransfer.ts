import type { BatchMessage, BatchResult, BatchRow } from '../core/batch.js';
import { MAX_BATCH_LINES } from '../core/limits.js';

// 大批次直接传十万个对象，会让页面在 message 事件前同步重建所有字段。
// 成功行的元数据可转移所有权。JSON 单独传字符串，不按浮点数或 UTF-8 重新解读。
const WIDTH = 7; // 文件内行号、起止偏移、结束行、文件号、修正数、重复键数

export interface PackedBatch {
  type: 'packed';
  stats: BatchResult['stats'];
  records: Uint32Array;
  text: string[];
  other: BatchRow[];
}

export type BatchResponse = BatchMessage | PackedBatch;

export function prepareBatch(result: BatchResult): Extract<BatchMessage, { type: 'complete' }> | PackedBatch {
  if (!result.complete || result.error || result.stats.success < 4096) return { type: 'complete', result };
  const records = new Uint32Array(result.rows.length * WIDTH);
  const text: string[] = [];
  const other: BatchRow[] = [];
  for (let i = 0; i < result.rows.length; i++) {
    const row = result.rows[i];
    // 行号从 1 开始，0 表示直接沿用原记录。问题详情、前缀或已修订的内容均原样保留。
    if (row.status !== 'success' || row.repairedFrom) { other.push(row); continue; }
    const at = i * WIDTH;
    records[at] = row.line;
    records[at + 1] = row.start;
    records[at + 2] = row.end;
    records[at + 3] = row.endLine ?? 0;
    records[at + 4] = row.fileNo ?? 0;
    records[at + 5] = row.fixes;
    records[at + 6] = row.duplicates;
    text.push(row.json);
  }
  return { type: 'packed', records, text, other, stats: result.stats };
}

export function unpackBatch(data: PackedBatch, sourceLength: number): BatchResult {
  const { records, text, other, stats } = data;
  const count = text.length + other.length;
  const invalid = () => new Error('批量结果不完整');
  if (!count || count > MAX_BATCH_LINES || records.length !== count * WIDTH ||
      count !== stats.success + stats.skipped + stats.candidate + stats.error) throw invalid();
  const rows: BatchRow[] = [];
  const totals = { success: 0, error: 0, candidate: 0, skipped: 0 };
  let jsonAt = 0, otherAt = 0;
  for (let at = 0; at < records.length; at += WIDTH) {
    const line = records[at];
    let row: BatchRow;
    if (line) {
      const json = text[jsonAt++];
      if (typeof json !== 'string' || !json) throw invalid();
      row = {
        status: 'success', line, start: records[at + 1], end: records[at + 2],
        fixes: records[at + 5], duplicates: records[at + 6], json,
      };
      if (records[at + 3]) row.endLine = records[at + 3];
      if (records[at + 4]) row.fileNo = records[at + 4];
    } else {
      row = other[otherAt++];
      if (!row) throw invalid();
    }
    if (!row.line || !(row.start >= 0 && row.start <= row.end && row.end <= sourceLength)) throw invalid();
    rows.push(row);
    totals[row.status]++;
  }
  if (jsonAt !== text.length || otherAt !== other.length ||
      totals.success !== stats.success || totals.error !== stats.error ||
      totals.candidate !== stats.candidate || totals.skipped !== stats.skipped) throw invalid();
  return { complete: true, rows, stats: totals };
}
