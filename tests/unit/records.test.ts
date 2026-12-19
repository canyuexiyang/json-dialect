import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { convert, lex, type JVal } from '../../src/core/index.js';
import { Deadline, TimeoutError } from '../../src/core/errors.js';
import { pathIrFor } from '../../src/core/path.js';
import { queryDocument } from '../../src/core/query.js';
import { serializeRecords, type RecordFormat } from '../../src/core/records.js';
import { MAX_DOCUMENT_DEPTH } from '../../src/core/limits.js';

function serialized(values: readonly { node: JVal }[], format: RecordFormat = 'json') {
  const job = serializeRecords(values, format);
  for (;;) {
    const next = job.next();
    if (next.done) return next.value;
  }
}

function exportQuery(input: string, expression: string, format: RecordFormat = 'json') {
  const ir = convert(input, { target: 'json' }).ir!;
  return serialized(queryDocument(ir, expression), format);
}

describe('匹配结果的无损 JSON 提取', () => {
  it('原样保留同名键、整数、小数位、指数和负零；父子同时匹配时每个节点各占一项', () => {
    const input = '{"item":{"item":9007199254740993,"item":1.2300e-05,"ok":true},"item":-0}';
    const result = exportQuery(input, '$..item');
    expect(result).toMatchObject({
      ok: true, count: 4,
      text: '[\n  {"item":9007199254740993,"item":1.2300e-05,"ok":true},\n  9007199254740993,\n  1.2300e-05,\n  -0\n]\n',
      shape: { duplicateKeys: 1, tuples: 0, maxDepth: 2 },
    });
    if (result.ok) expect(result.shape.tokens).toBe(lex(result.text).tokens.length);
  });

  it('NDJSON 每项恰为一行且带末尾 LF，字符串转义不拆行', () => {
    const result = exportQuery('["a\\nb\\r",null,"",false,[],{"k":"\\ud800"}]', '$[*]', 'ndjson');
    expect(result).toMatchObject({ ok: true, count: 6, text: '"a\\nb\\r"\nnull\n""\nfalse\n[]\n{"k":"\\ud800"}\n' });
  });

  it('包含非字符串键时不提供半成品；查询同一文档的安全分支仍可导出', () => {
    const source = "[{'a': 1}, {True: None, 'True': False}, {'t': (1,)}]";
    const result = exportQuery(source, '$[*]');
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('text');
    if (!result.ok) expect(result.message).toContain('第 2 个匹配项');
    expect(exportQuery(source, '$[-1]')).toMatchObject({ ok: true, count: 1, shape: { tuples: 1 }, text: '[\n  {"t":[1]}\n]\n' });
  });

  it('空结果不可导出，根节点和空字段名可以提取', () => {
    expect(exportQuery('{"":true}', '$.none')).toMatchObject({ ok: false });
    expect(exportQuery('{"":true}', '#')).toMatchObject({ text: '[\n  {"":true}\n]\n' });
    expect(exportQuery('{"":true}', '/')).toMatchObject({ text: '[\n  true\n]\n' });
  });

  it('分段生成过程中只给出进度，最后的数组可以逐项回读', () => {
    const records = queryDocument(pathIrFor(JSON.stringify([...Array(2049).keys()]), 'json')!, '$[*]');
    const job = serializeRecords(records, 'json');
    expect(job.next()).toEqual({ done: false, value: 256 });
    expect(job.next()).toEqual({ done: false, value: 512 });
    const result = serialized(records);
    expect(result.ok && JSON.parse(result.text)).toEqual([...Array(2049).keys()]);
  });

  it('生成结果超过解析深度时可下载，但不可直接替换输入', () => {
    const input = '['.repeat(MAX_DOCUMENT_DEPTH) + '-0' + ']'.repeat(MAX_DOCUMENT_DEPTH);
    const result = exportQuery(input, '$');
    expect(result).toMatchObject({ ok: true, replaceBlocked: expect.stringContaining('超出') });
    expect(exportQuery(input, '$', 'ndjson')).toMatchObject({ ok: true, text: input + '\n' });
  });

  it('超过十万行的 NDJSON 仍完整生成，不能交给单批处理', () => {
    const item = { node: pathIrFor('0', 'json')! };
    const result = serialized(Array(100001).fill(item), 'ndjson');
    expect(result).toMatchObject({ ok: true, count: 100001, replaceBlocked: expect.stringContaining('单批') });
    if (result.ok) expect(result.text).toBe('0\n'.repeat(100001));
  });

  it('超时不返回任何输出', () => {
    const records = queryDocument(pathIrFor('{"a":[1]}', 'json')!, '$');
    const clock = vi.spyOn(Deadline.prototype, 'check').mockImplementation(() => { throw new TimeoutError(); });
    try {
      const result = serialized(records);
      expect(result).toEqual({ ok: false, message: expect.stringContaining('超时') });
    } finally {
      clock.mockRestore();
    }
  });

  it('随机 JSON 按两种形式导出后结构一致', () => {
    fc.assert(fc.property(fc.array(fc.jsonValue(), { minLength: 1, maxLength: 10 }), list => {
      const input = JSON.stringify(list);
      const records = queryDocument(pathIrFor(input, 'json')!, '$[*]');
      const array = serialized(records);
      const lines = serialized(records, 'ndjson');
      if (!array.ok || !lines.ok) throw new Error('普通文档应可导出');
      expect(JSON.parse(array.text)).toStrictEqual(JSON.parse(input));
      expect(lines.text.trimEnd().split('\n').map(line => JSON.parse(line))).toStrictEqual(JSON.parse(input));
      expect(array.shape.tokens).toEqual(lex(array.text).tokens.length);
    }), { numRuns: 100 });
  });
});
