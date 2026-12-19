import { describe, expect, it } from 'vitest';
import { batchArrayUnits, batchOutputParts, createBatchJob, type BatchRequest } from '../../src/core/batch.js';
import { MAX_DOCUMENT_DEPTH, MAX_OUTPUT_UNITS } from '../../src/core/limits.js';

function process(input: string, mode: BatchRequest['mode'] = 'logs', single = false) {
  const job = createBatchJob({ input, mode, single });
  job.step();
  return job.result;
}

describe('批处理边界', () => {
  it.each(['"""', "'''"])('日志顶层多行字符串 %s 只产生一条记录，内部的数值和日志头不会被提取', quote => {
    const input = quote + 'alpha\r\n1\n2\nWARN {x: true}\nend' + quote + '\r{"after":42}';
    const result = process(input);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ line: 1, endLine: 5, status: 'success' });
    expect(result.rows[1]).toMatchObject({ line: 6, json: '{"after":42}' });
    const output = batchOutputParts(result, 'ndjson')!.join('');
    expect(output.split('\n')).toHaveLength(3);
    expect(JSON.parse(output.split('\n')[0]).replace(/\r\n/g, '\n')).toBe('alpha\n1\n2\nWARN {x: true}\nend');
  });

  it('未闭合的多行字符串没有可导出的内部标量', () => {
    const input = '"""text\n42\n{"secret":1}\nfalse';
    const result = process(input);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ line: 1, endLine: 4, status: 'error', error: { kind: 'unclosed_quote' } });
    expect(batchOutputParts(result, 'ndjson', true)).toBeNull();
  });

  it('超深日志的失败位置和下一条完整对象边界不随括号数量丢失', () => {
    const depth = MAX_DOCUMENT_DEPTH + 30000;
    const prefix = 'INFO ';
    const input = prefix + '['.repeat(depth) + '\n1\n2\n' + ']'.repeat(depth) + '\n{"next":42}';
    const result = process(input);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      status: 'error', line: 1, endLine: 4, error: { col: prefix.length + MAX_DOCUMENT_DEPTH, line: 1 },
    });
    expect(batchOutputParts(result, 'ndjson', true)?.join('')).toBe('{"next":42}\n');
    const interrupted = process('['.repeat(depth) + '\n5\nWARN {"message":"next"}\n6');
    expect(interrupted.rows.map(r => r.status)).toEqual(['error', 'candidate', 'success']);
    expect(batchOutputParts(interrupted, 'ndjson', true)?.join('')).toBe('6\n');
  });

  it('进度未完成时即使允许部分成功，也不能提取半成品', () => {
    const job = createBatchJob({ input: '1\n2\n3\n4', mode: 'ndjson' });
    expect(job.step(2)).toBe(false);
    expect(job.result.complete).toBe(false);
    expect(batchOutputParts(job.result, 'json', true)).toBeNull();
    expect(job.step()).toBe(true);
    expect(job.result.complete).toBe(true);
    const json = batchOutputParts(job.result, 'json')!.join('');
    expect(batchArrayUnits(job.result.rows)).toBe(json.length);
    expect(JSON.parse(json)).toEqual([1, 2, 3, 4]);
    expect(job.step()).toBe(true);
    expect(job.result.rows).toHaveLength(4);
    job.result.error = '整批失败';
    expect(batchOutputParts(job.result, 'ndjson', true)).toBeNull();
  });

  it('批次总结果有独立大小限制，不能靠每条均合法绕过总量保护', () => {
    const result = process('1\n2\n3', 'ndjson');
    for (const row of result.rows) {
      if (row.status === 'success') row.json = '1'.repeat(Math.ceil(MAX_OUTPUT_UNITS / 3));
    }
    expect(batchOutputParts(result, 'json', true)).toBeNull();
    expect(batchOutputParts(result, 'ndjson', true)).toBeNull();
  });

  it('修订按一份标准 JSON 检验，可分行排版，不能加入多个值、自动修复或剥离前缀', () => {
    const result = process('{\n "id": 9007199254740993, \n "n":1.000e-12\n}', 'ndjson', true);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ status: 'success', json: '{"id":9007199254740993,"n":1.000e-12}' });
    for (const text of ['{}\n{}', 'INFO {"x":1}', '{"foo":1,}', "{'a': None}"]) {
      const failed = process(text, 'logs', true);
      expect(failed.rows).toHaveLength(1);
      expect(failed.rows[0].status).toBe('error');
    }
  });
});
