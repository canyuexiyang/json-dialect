import { describe, expect, it } from 'vitest';
import { batchOutputParts, createBatchJob, type BatchCandidate, type BatchRequest } from '../../src/core/batch.js';

function run(request: BatchRequest) {
  const job = createBatchJob(request);
  job.step();
  return job.result;
}

describe('逐行批处理', () => {
  it('顺序处理 NDJSON，保留行号、CRLF 切片、空行与失败行', () => {
    const input = '{"id":900719925474099312345}\r\n\r\n{broken}\r\nfalse\n{} {}\n';
    const result = run({ input, mode: 'ndjson' });

    expect(result.stats).toEqual({ success: 2, skipped: 1, error: 2, candidate: 0 });
    expect(result.rows.map(({ line, status }) => [line, status])).toEqual([
      [1, 'success'], [2, 'skipped'], [3, 'error'], [4, 'success'], [5, 'error'],
    ]);
    expect(input.slice(result.rows[2].start, result.rows[2].end)).toBe('{broken}');
    expect(result.rows[4]).toMatchObject({ error: { kind: 'multiple_values', col: 3 } });
    expect(batchOutputParts(result, 'ndjson')).toBeNull();
    expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"id":900719925474099312345}\nfalse\n');
    expect(batchOutputParts(result, 'json', true)?.join('')).toBe('[\n{"id":900719925474099312345},\nfalse\n]\n');
  });

  it('支持多行日志并要求确认每个前缀，拒绝同一行中的多个主体', () => {
    const prefixes = ['2026-12-14 INFO ', 'WARN [123] '];
    const text = [
      prefixes[0] + '{"id":1}',
      '{"id":2}',
      'WARN {"id":3} {"id":4}',
      prefixes[1] + JSON.stringify('{"id":5}'),
      'INFO {"id":6} trailing',
    ].join('\n');
    const result = run({ input: text, mode: 'logs' });
    expect(result.stats).toEqual({ success: 1, skipped: 0, error: 2, candidate: 2 });
    const candidates = result.rows.filter((row): row is BatchCandidate => row.status === 'candidate');
    expect(candidates.map((row) => [row.line, text.slice(row.start, row.start + row.prefixLength)])).toEqual([
      [1, prefixes[0]], [4, prefixes[1]],
    ]);
    expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"id":2}\n');
    const confirmed = run({ input: text, mode: 'logs', candidates: [candidates[1]] });
    expect(confirmed.rows).toHaveLength(1);
    expect(confirmed.rows[0]).toMatchObject({ line: 4, status: 'success', json: '{"id":5}', fixes: 1 });
  });

  it('日志跨行容器只形成一条记录，未确认时不会导出内部标量', () => {
    const input = 'INFO [\n  1,\n  2\n]\n{"next":true}';
    const result = run({ input, mode: 'logs' });
    expect(result.stats).toEqual({ success: 1, error: 0, candidate: 1, skipped: 0 });
    expect(result.rows[0]).toMatchObject({ line: 1, endLine: 4, status: 'candidate', prefixLength: 5 });
    expect(result.rows[1]).toMatchObject({ line: 5, status: 'success' });
    expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"next":true}\n');
    const confirmed = run({ input, mode: 'logs', candidates: [result.rows[0] as BatchCandidate] });
    expect(confirmed.rows[0]).toMatchObject({ line: 1, endLine: 4, status: 'success', json: '[1,2]' });
  });

  it('日志的未闭合容器整体报错，在下一条明确日志头恢复；NDJSON 保持物理行', () => {
    const input = 'INFO [\n  1,\n  2\nWARN {"next":true}';
    const logs = run({ input, mode: 'logs' });
    expect(logs.rows).toHaveLength(2);
    expect(logs.rows[0]).toMatchObject({ line: 1, endLine: 3, status: 'error', error: { kind: 'missing_bracket' } });
    expect(logs.rows[1]).toMatchObject({ line: 4, status: 'candidate' });
    expect(batchOutputParts(logs, 'ndjson', true)).toBeNull();
    const ndjson = run({ input, mode: 'ndjson' });
    expect(ndjson.rows.map((row) => row.line)).toEqual([1, 2, 3, 4]);
  });

  it('分段推进 8000 行并保持数值文本与最后一条记录', () => {
    const line = '{"number":900719925474099312345}';
    const job = createBatchJob({ input: (line + '\n').repeat(8_000), mode: 'ndjson' });
    expect(job.step(20)).toBe(false);
    expect(job.result.rows).toHaveLength(20);
    expect(job.step()).toBe(true);
    expect(job.result.stats.success).toBe(8_000);
    expect(job.result.rows.at(-1)).toMatchObject({ line: 8_000, status: 'success', json: line });
  });

  it('空输入和只有失败的输入无法导出', () => {
    for (const input of ['', '\n \t', 'not json']) {
      expect(batchOutputParts(run({ input, mode: 'ndjson' }), 'ndjson', true)).toBeNull();
    }
  });

  it('目标 JSON 产生新键冲突时，保留源行和键类型，禁止导出冲突行', () => {
    const input = "{'1':'string', 1:'number'}\n{'safe':(1,)}";
    const result = run({ input, mode: 'logs' });
    expect(result.stats).toEqual({ success: 1, skipped: 0, error: 1, candidate: 0 });
    expect(result.rows[0]).toMatchObject({ status: 'error', error: { kind: 'key_collision', line: 1 } });
    expect(result.rows[0]).toMatchObject({ start: 0, end: input.indexOf('\n') });
    expect(batchOutputParts(result, 'ndjson')).toBeNull();
    expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"safe":[1]}\n');
  });

  it('10 万物理行可分批处理，超过上限时分配记录前整体拒绝', () => {
    const exact = '\n'.repeat(100_000);
    const allowed = createBatchJob({ input: exact, mode: 'ndjson' });
    expect(allowed.step(20)).toBe(false);
    expect(allowed.result.rows).toHaveLength(20);
    expect(allowed.step()).toBe(true);
    expect(allowed.result.stats.skipped).toBe(100_000);

    for (const mode of ['ndjson', 'logs'] as const) {
      const blocked = createBatchJob({ input: exact + '1', mode });
      expect(blocked.step(1)).toBe(true);
      expect(blocked.result.rows).toEqual([]);
      expect(blocked.result.error).toContain('100,000 行');
      expect(batchOutputParts(blocked.result, 'json', true)).toBeNull();
    }
  });
});
