import { describe, expect, it } from 'vitest';
import {
  batchOutputParts, createBatchJob, type BatchRequest, type BatchResult,
} from '../../src/core/batch.js';
import { acceptPrefixes, repairBatchRow, undoBatchRepair } from '../../src/core/batchReview.js';
import { prepareBatch, unpackBatch } from '../../src/ui/batchTransfer.js';

function run(request: BatchRequest) {
  const job = createBatchJob(request);
  while (!job.step(500)) { /* 分段运行 */ }
  return job.result;
}

function packed(batch: BatchResult) {
  const data = prepareBatch(batch);
  if (data.type !== 'packed') throw new Error('预期为大批次');
  return data;
}

function transferred(batch: BatchResult, input: string) {
  const wire = packed(batch);
  const copy = structuredClone(wire, { transfer: [wire.records.buffer] });
  expect(wire.records.byteLength).toBe(0);
  const result = unpackBatch(copy, input.length);
  expect(result).toStrictEqual(batch);
  return result;
}

describe('大批次线程传递', () => {
  it('小批次、失败及未完成的批次沿用原协议，成功行达到门槛才转移', () => {
    const request = { input: '1\n'.repeat(4096), mode: 'ndjson' } as const;
    const job = createBatchJob(request);
    job.step(4096);
    expect(job.result.complete).toBe(false);
    expect(prepareBatch(job.result).type).toBe('complete');
    job.step();
    expect(prepareBatch(job.result).type).toBe('packed');
    expect(prepareBatch({ ...job.result, error: '超限' }).type).toBe('complete');
    const small = run({ ...request, input: '1\n'.repeat(4095) + '{bad}\n' });
    expect(prepareBatch(small)).toEqual({ type: 'complete', result: small });
  });

  it('多文件的行、重复键、非 BMP 字符和空行可逐字恢复，失败项仍须确认且可修订撤销', () => {
    const a = '{"id":9007199254740993,"id":-0,"s":"🍑"}\r\n'.repeat(2100) + ' \r';
    const b = '\n{"bad":}\r\n' + '1.2300e-8\n'.repeat(2100);
    const input = a + b;
    const batch = run({ input, fileEnds: [a.length, input.length], mode: 'ndjson' });
    const result = transferred(batch, input);
    expect(result.stats).toEqual({ success: 4200, skipped: 2, error: 1, candidate: 0 });
    expect(batchOutputParts(result, 'json')).toBeNull();
    expect(batchOutputParts(result, 'ndjson', true)).toEqual(batchOutputParts(batch, 'ndjson', true));
    const target = result.rows[2102];
    expect(target).toMatchObject({ status: 'error', fileNo: 2, line: 2 });
    const validated = result.rows[0];
    if (validated.status !== 'success') throw new Error('测试记录错误');
    const repaired = repairBatchRow(result, target, validated);
    if (!repaired.ok) throw new Error(repaired.message);
    const again = transferred(repaired.result, input);
    const undo = undoBatchRepair(again, again.rows[2102]);
    expect(undo).toEqual({ ok: true, result: batch });
  });

  it('保留日志候选、多行的范围和诊断，确认前缀后可以按身份合并', () => {
    const input = '{"a":1}\n'.repeat(4096) + 'INFO {"id":1}\n{\r\n"x":true\r\n}\n';
    const result = transferred(run({ input, mode: 'logs' }), input);
    const row = result.rows[4096];
    expect(row.status).toBe('candidate');
    expect(result.rows.at(-1)).toMatchObject({ line: 4098, endLine: 4100, status: 'success' });
    if (row.status !== 'candidate') throw new Error('测试记录错误');
    const processed = run({ input, mode: 'logs', candidates: [row] });
    const updated = acceptPrefixes(result, [row], processed);
    expect(updated).toMatchObject({ ok: true, result: { stats: { success: 4098, candidate: 0 } } });
  });

  it('元数据损坏、文本缺失、计数不符及越过原文边界都不能生成可导出的结果', () => {
    const input = '0\n'.repeat(4096) + '{"a":}';
    const data = packed(run({ input, mode: 'ndjson' }));
    const { records, stats, text } = data;
    for (const damaged of [
      { ...data, records: records.subarray(1) }, { ...data, other: [] }, { ...data, text: text.slice(1) },
      { ...data, stats: { ...stats, error: 0, candidate: 1 } },
      { ...data, text: ['', ...text.slice(1)] },
    ]) expect(() => unpackBatch(damaged, input.length)).toThrow('批量结果不完整');
    expect(() => unpackBatch(data, 1)).toThrow('批量结果不完整');
    records[0] = 0;
    expect(() => unpackBatch(data, input.length)).toThrow('批量结果不完整');
  });
});
