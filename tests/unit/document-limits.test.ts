import { expect, it, vi } from 'vitest';
import { convert, lex } from '../../src/core/index.js';
import { escapeText } from '../../src/core/escapeText.js';
import { MAX_OUTPUT_UNITS, OutputBuilder, checkOutputSize } from '../../src/core/limits.js';

// 在真实入口验证上限两侧，不让每个测试进程都分配上百万个 token。
vi.mock('../../src/core/limits.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/core/limits.js')>(),
  MAX_DOCUMENT_TOKENS: 7,
}));

it('按单个文档的词元数检查，达到上限仍可解析，超出后不会回退或返回部分数据', () => {
  expect(convert('[1,2,3]', { target: 'json', minify: true }).output).toBe('[1,2,3]');
  const failure = convert('[1,2,3,\n4]');
  expect(failure).toMatchObject({
    status: 'error', output: '', values: [], fixes: [],
    error: { kind: 'token_limit', line: 2, col: 0 },
  });
  expect(failure.ir).toBeUndefined();
  expect(failure.prefixHint).toBeUndefined();
  expect(convert(JSON.stringify('[1,2,3,4]'), { force: 'java' }).error?.kind).toBe('token_limit');
});

it('Map 较长的中文值保留原文，JSON 非法字符仍指向开头', () => {
  const value = '茶🍵'.repeat(30_000);
  const input = '{中文=' + value + '}';
  expect(lex(input).tokens.map(t => t.raw)).toEqual(['{', '中文', '=', value, '}']);
  const r = convert(input, { force: 'map', target: 'json' });
  expect(JSON.parse(r.output)).toEqual({ 中文: value });
  expect(convert('{"a":中文}', { force: 'json', strictOnly: true }).error?.col).toBe(5);
});

it('Map 不依赖共用词法层的注释判断来限制结构规模', () => {
  const options = { force: 'map', strictOnly: true, target: 'json', compact: true } as const;
  expect(convert('[#a,b,c]', options).output).toBe('["#a", "b", "c"]');
  expect(convert('{a=#a=b=c=d=e=f=g}', options).output).toBe('{"a": "#a=b=c=d=e=f=g"}');
  for (const text of ['[#a,b,c,d]', '{a=#a,b=b}', '[#a,[],[],[],[]]']) {
    expect(lex(text).tokens.length).toBeLessThan(7);
    expect(convert(text, options)).toMatchObject({ status: 'error', output: '', values: [], error: { kind: 'token_limit' } });
  }
});

it('先检查累计长度，再决定能否生成整份结果', () => {
  const writer = new OutputBuilder();
  const chunk = ' '.repeat(4096);
  for (let n = 0; n < MAX_OUTPUT_UNITS / chunk.length; n++) writer.push(chunk);
  expect(() => checkOutputSize(MAX_OUTPUT_UNITS)).not.toThrow();
  expect(() => writer.push('x')).toThrow('过大');
  expect(() => checkOutputSize(MAX_OUTPUT_UNITS + 1)).toThrow('过大');
});

it('URL 分块不会切开代理对或漏编码 RFC 3986 保留符号', () => {
  const original = 'a'.repeat(32_767) + '🧭' + "!'()*".repeat(6800);
  const encoded = escapeText(original, 'url', 'encode');
  expect(encoded.output).toBe('a'.repeat(32_767) + '%F0%9F%A7%AD' + '%21%27%28%29%2A'.repeat(6800));
  expect(escapeText(encoded.output, 'url', 'decode').output).toBe(original);
});
