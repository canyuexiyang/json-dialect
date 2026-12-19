import { expect, it } from 'vitest';
import fc from 'fast-check';
import {
  batchInputProblem, batchOutputParts, createBatchJob, MAX_BATCH_FILES, type BatchCandidate, type BatchMode, type BatchRequest,
} from '../../src/core/batch.js';
import { acceptPrefixes, batchIssues, repairBatchRow, searchBatch, undoBatchRepair, type SuccessfulRow } from '../../src/core/batchReview.js';

function run(request: BatchRequest) {
  const job = createBatchJob(request);
  while (!job.step(1000)) { /* 分段模拟 */ }
  return job.result;
}

function done<T>(job: Generator<number, T>) {
  for (;;) {
    const result = job.next();
    if (result.done) return result.value;
  }
}

function batch(files: string[], mode: BatchMode) {
  let length = 0;
  const fileEnds = files.map(file => length += file.length);
  const input = files.join('');
  return { input, fileEnds, result: run({ input, fileEnds, mode }) };
}

it('各文件独立计算行号与原文切片，换行不合并，行末没有换行也不和下一文件拼接', () => {
  const files = ['{"id":1}\r', '\n{"id":2}\r\n{"bad":}', 'false', 'true\n', '\ufeff{"id":9007199254740993}'];
  const { input, result } = batch(files, 'ndjson');
  expect(result.stats).toEqual({ success: 5, error: 1, skipped: 1, candidate: 0 });
  expect(result.rows.map(row => [row.fileNo, row.line, input.slice(row.start, row.end)])).toEqual([
    [1, 1, '{"id":1}'], [2, 1, ''], [2, 2, '{"id":2}'], [2, 3, '{"bad":}'],
    [3, 1, 'false'], [4, 1, 'true'], [5, 1, files[4]],
  ]);
  expect(result.rows[3]).toMatchObject({ error: { line: 3, col: 7 } });
  expect(done(searchBatch(input, result, 'all', '', 2))).toEqual(result.rows.slice(1, 4));
  expect(done(searchBatch(input, result, 'success', 'id', 2))).toEqual([result.rows[2]]);
  expect(batchOutputParts(result, 'ndjson')).toBeNull();
  expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe(
    '{"id":1}\n{"id":2}\nfalse\ntrue\n{"id":9007199254740993}\n');
});

it('一文件一条 JSON 支持多行、重复键和原文数值。不把多份内容或空白文件当作单个值', () => {
  const files = ['{\r\n  "a": 1.20, "a": -0\r\n}\r\n', '1\n2', '\n \t', '[\r\n1,2\r]', ''];
  const { input, result } = batch(files, 'documents');
  expect(result.rows[0]).toMatchObject({ fileNo: 1, line: 1, endLine: 3, status: 'success', duplicates: 1 });
  expect(result.rows[1]).toMatchObject({ fileNo: 2, status: 'error', error: { line: 2, kind: 'multiple_values' } });
  expect(result.rows[2]).toMatchObject({ fileNo: 3, status: 'error', error: { kind: 'empty_input' } });
  expect(result.rows[3]).toMatchObject({ fileNo: 4, line: 1, endLine: 3, status: 'success' });
  expect(result.rows[4]).toMatchObject({ fileNo: 5, status: 'error' });
  result.rows.forEach((row, i) => expect(input.slice(row.start, row.end)).toBe(files[i]));
  expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"a":1.20,"a":-0}\n[1,2]\n');
});

it('上一文件未闭合的日志不吞掉下一份文件，问题清单保留同名文件序号、原文与局部行号', () => {
  const files = ['INFO {\r\n "id":1', '{"x":2}\r\nbad', 'INFO {"x":3}'];
  const { input, result } = batch(files, 'logs');
  expect(result.rows.map(row => [row.fileNo, row.line, row.status])).toEqual([
    [1, 1, 'error'], [2, 1, 'success'], [2, 2, 'error'], [3, 1, 'candidate'],
  ]);
  const report = done(batchIssues(input, result, ['sample.log', 'sample.log', 'a"\n.log']));
  if (!report.ok) throw new Error(report.message);
  const records = report.text.trimEnd().split('\n').map(line => JSON.parse(line));
  expect(records.map(row => [row.fileNo, row.fileName, row.line, row.endLine, row.source])).toEqual([
    [1, 'sample.log', 1, 2, files[0]], [2, 'sample.log', 2, 2, 'bad'], [3, 'a"\n.log', 1, 1, files[2]],
  ]);
  expect(records[0].error.line).toBe(2);
  expect(records[1].error.line).toBe(2);
});

it('确认前缀、修订、撤销都保留文件身份。即使坐标相同也不接受错文件的处理结果', () => {
  const { input, result } = batch(['INFO {"n":1}', 'INFO {"n":2}', 'bad'], 'logs');
  const selected = result.rows[1] as BatchCandidate;
  const response = run({ input, candidates: [selected], mode: 'logs' });
  expect(response.rows[0]).toMatchObject({ fileNo: 2, line: 1, status: 'success', json: '{"n":2}' });
  const approved = acceptPrefixes(result, [selected], response);
  if (!approved.ok) throw new Error(approved.message);
  expect(approved.result.rows[0].status).toBe('candidate');
  const stale = { ...response, rows: [{ ...response.rows[0], fileNo: 1 }] };
  expect(acceptPrefixes(result, [selected], stale).ok).toBe(false);
  const fixed = run({ input: '{"ok":true}', mode: 'ndjson', single: true }).rows[0] as SuccessfulRow;
  const changed = repairBatchRow(approved.result, result.rows[2], fixed);
  if (!changed.ok) throw new Error(changed.message);
  expect(changed.result.rows[2]).toMatchObject({ fileNo: 3, line: 1, status: 'success', json: '{"ok":true}' });
  const undone = undoBatchRepair(changed.result, changed.result.rows[2]);
  expect(undone).toEqual(approved);
});

it('物理行数和文件数量按整批限制，错位、越界、乱序、总长不同均不能导出部分结果', () => {
  const first = '\n'.repeat(99_998) + '\r';
  expect(batchInputProblem(first + '\n', [first.length, first.length + 1])).toBeUndefined();
  for (const mode of ['logs', 'documents', 'ndjson'] as const) {
    const { result } = batch([first, '\n1'], mode);
    expect(result.error).toContain('100,000');
    expect(result.rows).toHaveLength(0);
  }
  for (const fileEnds of [[], [3], [0.5, 2], [1, 0, 2], [-1, 2], [1], [NaN, 2], Array(MAX_BATCH_FILES + 1).fill(2)]) {
    const result = run({ input: '{}', mode: 'documents', fileEnds });
    expect(result).toMatchObject({ complete: false, rows: [], error: expect.stringContaining('边界') });
  }
});

it('随机多文件分批与逐文件解析的结果相同，包括换行、错误、空行和日志前缀', () => {
  const file = fc.array(fc.constantFrom('true', '0', ' \t', '😀', '{"x":1}', 'INFO [', '  1', ']', '"a"', '\n', '\r', '\r\n'),
    { maxLength: 12 }).map(parts => parts.join(''));
  fc.assert(fc.property(fc.array(file, { minLength: 1, maxLength: 6 }), fc.constantFrom('ndjson' as const, 'logs' as const),
    (files, mode) => {
      const { result } = batch(files, mode);
      let offset = 0;
      const separate = files.flatMap((input, i) => {
        const out = run({ input, mode }).rows.map(row => ({ ...row, start: row.start + offset, end: row.end + offset, fileNo: i + 1 }));
        offset += input.length;
        return out;
      });
      expect(result.rows).toEqual(separate);
    }), { numRuns: 180 });
});
