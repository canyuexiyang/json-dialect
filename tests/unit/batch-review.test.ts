import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { batchOutputParts, createBatchJob, type BatchCandidate, type BatchRequest, type BatchResult } from '../../src/core/batch.js';
import { acceptPrefixes, batchArrayProblem, batchIssues, repairBatchRow, searchBatch, undoBatchRepair, type SuccessfulRow } from '../../src/core/batchReview.js';
import { MAX_OUTPUT_UNITS } from '../../src/core/limits.js';

function process(input: string, options: Partial<BatchRequest> = {}) {
  const job = createBatchJob({ input, mode: 'ndjson', ...options });
  job.step();
  return job.result;
}

function validated(input: string): SuccessfulRow {
  const row = process(input, { single: true }).rows[0];
  if (row.status !== 'success') throw new Error('测试数据必须能作为标准 JSON 解析');
  return row;
}

function last<T>(job: Generator<number, T>) {
  for (;;) {
    const result = job.next();
    if (result.done) return result.value;
  }
}

function json(batch: BatchResult, partial = false) {
  return batchOutputParts(batch, 'json', partial)?.join('');
}

describe('批次复核', () => {
  it('只在合并后的词元或嵌套超限时阻止回填，正确跳过字符串中的转义和括号', () => {
    const nested = (n: number, value: string) => '['.repeat(n) + value + ']'.repeat(n);
    const string = JSON.stringify('"]][[\\\n' + '['.repeat(250) + ',0'.repeat(500000));
    expect(batchArrayProblem(nested(200, string))).toBeUndefined();
    expect(batchArrayProblem(nested(201, '[]'))).toContain('嵌套');
    expect(batchArrayProblem(nested(201, '0'))).toContain('嵌套');
    expect(batchArrayProblem(nested(200, '[]'))).toBeUndefined();
    expect(batchArrayProblem('[\n' + '1.20e-40,\n'.repeat(499998) + 'true\n]\n')).toBeUndefined();
    expect(batchArrayProblem('[\n' + 'null,\n'.repeat(499999) + 'false\n]\n')).toContain('词元');
  });
  it('修订只影响该记录，位置指向原行；重复修改可还原初始错误，过期行不能覆盖结果', () => {
    const input = '9007199254740993\r\n{"bad":}\rfalse\n';
    const original = process(input);
    const row = original.rows[1];
    const repaired = repairBatchRow(original, row, validated('{\n"n": -0, "n": 1.2200e-8\n}'));
    if (!repaired.ok) throw new Error(repaired.message);
    const { result } = repaired;
    expect(result.stats).toEqual({ success: 3, error: 0, candidate: 0, skipped: 0 });
    expect(result.rows[0]).toBe(original.rows[0]);
    expect(result.rows[1]).toMatchObject({
      line: 2, start: row.start, end: row.end, status: 'success', duplicates: 1, repairedFrom: { line: 2 },
    });
    expect(input.slice(result.rows[1].start, result.rows[1].end)).toBe('{"bad":}');
    expect(json(result)).toBe('[\n9007199254740993,\n{"n":-0,"n":1.2200e-8},\nfalse\n]\n');
    expect(original.stats.error).toBe(1);
    expect(json(original)).toBeUndefined();
    expect(repairBatchRow(result, row, validated('1')).ok).toBe(false);
    expect(repairBatchRow(result, result.rows[0], validated('1')).ok).toBe(false);
    const again = repairBatchRow(result, result.rows[1], validated('{"x":1}'));
    if (!again.ok) throw new Error(again.message);
    const restored = undoBatchRepair(again.result, again.result.rows[1]);
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.result).toEqual(original);
    expect(json(restored.result)).toBeUndefined();
    expect(undoBatchRepair(restored.result, original.rows[0]).ok).toBe(false);
  });

  it('分批确认前缀时按原始范围合入，候选或响应变化不能造成部分更新', () => {
    const input = 'INFO {"x":1}\r\n{"x":2}\nWARN [\n3\n]\nERR';
    const before = process(input, { mode: 'logs' });
    const candidates = before.rows.filter((row): row is BatchCandidate => row.status === 'candidate');
    expect(candidates).toHaveLength(2);
    const response = process(input, { mode: 'logs', candidates });
    expect(acceptPrefixes(before, candidates, { ...response, complete: false }).ok).toBe(false);
    expect(acceptPrefixes(before, candidates.slice(1), response).ok).toBe(false);
    expect(acceptPrefixes(before, [...candidates].reverse(), response).ok).toBe(false);
    expect(acceptPrefixes(before, candidates, {
      ...response, rows: [response.rows[0], { ...response.rows[1], end: 0 }],
    }).ok).toBe(false);
    expect(before.stats.candidate).toBe(2);
    const merged = acceptPrefixes(before, candidates, response);
    if (!merged.ok) throw new Error(merged.message);
    expect(merged.result.stats).toMatchObject({ success: 3, candidate: 0, error: 1 });
    expect(json(merged.result, true)).toBe('[\n{"x":1},\n{"x":2},\n[3]\n]\n');
    expect(json(merged.result)).toBeUndefined();
    expect(acceptPrefixes(merged.result, candidates, response).ok).toBe(false);
  });

  it('修订后总结果超限时保留整批原始状态', () => {
    const original = process('{"id":1}\nbad');
    const replacement = { ...validated('1'), json: '1'.repeat(MAX_OUTPUT_UNITS - 5) };
    expect(repairBatchRow(original, original.rows[1], replacement)).toMatchObject({
      ok: false, message: expect.stringContaining('整批结果过大'),
    });
    expect(original.stats).toMatchObject({ success: 1, error: 1 });
  });

  it('筛选修正、重复键、修订、失败行，搜索完整的原文和新值，不改变当前可导出内容', () => {
    const input = '{"str":"' + 'x'.repeat(22000) + 'NEEDLE"}\n{"id":1,"id":2}\n{"x":}\n{"a":1,}\n\n';
    const original = process(input, { mode: 'logs' });
    const found = last(searchBatch(input, original, 'all', 'needle'));
    expect(found.map(row => row.line)).toEqual([1]);
    expect(last(searchBatch(input, original, 'duplicate', '')).map(row => row.line)).toEqual([2]);
    expect(last(searchBatch(input, original, 'fixed', '')).map(row => row.line)).toEqual([4]);
    expect(last(searchBatch(input, original, 'skipped', ''))).toHaveLength(1);
    expect(last(searchBatch(input, original, 'error', '')).map(row => row.line)).toEqual([3]);
    const edited = repairBatchRow(original, original.rows[2], validated('{"y":"needle"}'));
    if (!edited.ok) throw new Error(edited.message);
    const exported = json(edited.result);
    expect(last(searchBatch(input, edited.result, 'repaired', 'NEEDLE')).map(row => row.line)).toEqual([3]);
    expect(last(searchBatch(input, edited.result, 'repaired', '"x"')).map(row => row.line)).toEqual([3]);
    expect(last(searchBatch(input, edited.result, 'all', 'needle')).map(row => row.line)).toEqual([1, 3]);
    expect(json(edited.result)).toBe(exported);
  });

  it('问题清单仅含失败或待确认的完整记录，逐行 JSON 可恢复 CRLF 和控制字符', () => {
    const input = 'INFO [\r\n 1,\n 2\r\n]\r\n{"ok":"DO-NOT-INCLUDE"}\n{"x":}\n\n';
    const original = process(input, { mode: 'logs' });
    const report = last(batchIssues(input, original));
    if (!report.ok) throw new Error(report.message);
    expect(report.count).toBe(2);
    expect(report.text).not.toContain('DO-NOT-INCLUDE');
    const [candidate, error] = report.text.trimEnd().split('\n').map(row => JSON.parse(row));
    expect(candidate).toEqual({ line: 1, endLine: 4, status: 'candidate', prefixLength: 5, source: 'INFO [\r\n 1,\n 2\r\n]' });
    expect(error).toMatchObject({ line: 6, endLine: 6, status: 'error', source: '{"x":}', error: { line: 6 } });
    expect(last(batchIssues(input, { ...original, complete: false })).ok).toBe(false);
    expect(last(batchIssues('1', process('1'))).ok).toBe(false);
    const special = 'x'.repeat(65535) + '🎒bad\u0000\t"\ud800';
    const line = last(batchIssues(special, process(special)));
    expect(line.ok && JSON.parse(line.text).source).toBe(special);
  });

  it('随机记录替换后顺序与行映射不变，撤销恢复全部报错', () => {
    fc.assert(fc.property(fc.array(fc.jsonValue(), { minLength: 1, maxLength: 20 }), items => {
      const text = items.map((v, i) => i % 2 ? JSON.stringify(v) : '{"error":}').join('\r\n');
      const original = process(text);
      let batch = original;
      for (const [i, value] of items.entries()) {
        if (i % 2) continue;
        const edited = repairBatchRow(batch, batch.rows[i], validated(JSON.stringify(value)));
        if (!edited.ok) throw new Error(edited.message);
        batch = edited.result;
      }
      expect(JSON.parse(json(batch)!)).toStrictEqual(JSON.parse(JSON.stringify(items)));
      expect(batchArrayProblem(json(batch)!)).toBeUndefined();
      for (let i = 0; i < batch.rows.length; i += 2) {
        const restored = undoBatchRepair(batch, batch.rows[i]);
        if (!restored.ok) throw new Error(restored.message);
        batch = restored.result;
      }
      expect(batch).toEqual(original);
    }), { numRuns: 80 });
  });
});
