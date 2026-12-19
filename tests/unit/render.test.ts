import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import * as lexer from '../../src/core/lexer.js';
import { convert, type ConvertOptions, type ConvertResult } from '../../src/core/index.js';
import { applyOverrides } from '../../src/core/overrides.js';
import { processText } from '../../src/core/process.js';
import { renderDocument, withRendering, type RenderOptions } from '../../src/core/render.js';
import { prepareWorker, processWorker } from '../../src/ui/processTransfer.js';

function render(document: ConvertResult, options: RenderOptions, prefix = '') {
  const response = processText({ kind: 'render', document, options, prefix });
  if (response.kind !== 'convert') throw new Error('类型不匹配');
  return response.result;
}

const cases: Array<[string, ConvertOptions]> = [
  ['{"x":"0123","x":-0,"x#1":1E999,"null":null,"list":[true,false]}', { force: 'json', target: 'java' }],
  ["{1:'a','1':('b',),('z',None):0x20_0000_0000_0001,True:False}", { force: 'python', target: 'json' }],
  ['INFO  {id=0012, id=42, active=true}', { strippedPrefix: 'INFO  ', target: 'same', mapOverridesOnly: true }],
  [JSON.stringify('{"x":[1,null,3,4]}'), { force: 'java', target: 'python' }],
  ['{"a":1,}', { target: 'same', mapOverridesOnly: true }],
];
it.each(cases)('复用已解析文档与全量重跑结果相同且 IR 保持原引用 %s', (text, initial) => {
  const base = convert(text, initial);
  expect(base.ir).toBeTruthy();
  const options = { ...initial, compact: true, overrides: new Map(base.values.map(v => [v.path, 'string'] as const)) };
  const changed = render(base, options, initial.strippedPrefix);
  expect(changed).toEqual(convert(text, options));
  expect(changed.ir).toBe(base.ir);
  expect(changed.values).toBe(base.values);
  expect(changed.duplicates).toBe(base.duplicates);
  expect(render(changed, initial, initial.strippedPrefix)).toEqual(base);
});

it('单个覆盖不复制同级结构、不改变键或原值，不重新分词', () => {
  const base = convert('{"ids":[9007199254740993,2],"meta":{"name":"原始"}}', { target: 'json' });
  const overrides = new Map([['/ids/0', 'string']] as const);
  const original = base.ir!;
  const adjusted = applyOverrides(original, base.values, overrides);
  if (original.k !== 'obj' || adjusted.k !== 'obj') throw new Error();
  expect(adjusted.entries[1]).toBe(original.entries[1]);
  expect(adjusted.entries[0].key).toBe(original.entries[0].key);
  const a = original.entries[0].val;
  const b = adjusted.entries[0].val;
  if (a.k !== 'arr' || b.k !== 'arr') throw new Error();
  expect(b.items[1]).toBe(a.items[1]);
  expect(b.items[0]).not.toBe(a.items[0]);
  expect(base.values[0].node).toBe(a.items[0]);
  const spy = vi.spyOn(lexer, 'lex');
  try {
    expect(render(base, { overrides, minify: true }).output).toBe('{"ids":["9007199254740993",2],"meta":{"name":"原始"}}');
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it('前缀、混合换行和解析修正只换算一次。失败后可修正，撤销动态提示也可再次出现', () => {
  const prefix = 'INFO 前缀\r\n开始\r📍 ';
  const text = prefix + '{"x":"hello",\r\n"n":' + '8'.repeat(4301) + ',}';
  const opts = { force: 'json', target: 'python', strippedPrefix: prefix } as const;
  const base = convert(text, opts);
  expect(base.sourceOffset).toBe(prefix.length);
  expect(base.fixes.filter(f => f.type === 'python_long_integer')).toMatchObject([{ line: 4, col: 4 }]);
  const bad = { overrides: new Map([['/x', 'number']] as const) };
  const failed = render(base, bad, prefix);
  expect(failed.error).toEqual(convert(text, { ...opts, ...bad }).error);
  expect(failed.error).toMatchObject({ line: 3, col: 8 });
  expect(failed.fixes.map(f => f.type)).not.toContain('python_long_integer');
  const fixed = render(failed, { overrides: new Map([['/n', 'string']]) }, prefix);
  expect(fixed.fixes.map(f => f.type)).not.toContain('python_long_integer');
  expect(fixed.output).toContain("'888888");
  expect(render(fixed, {}, prefix)).toEqual(base);
  expect(render(render(base, {}, prefix), {}, prefix)).toEqual(base);
});

it('空结构、路径预算与计时闸门仍生效，错误不产生部分输出', () => {
  expect(() => renderDocument(convert('}'), {})).toThrow('结构');
  const base = convert('{"x":1}');
  const values = { ...base, valueIndexOmitted: true, values: [] };
  expect(render(values, { overrides: new Map([['/x', 'string']]) })).toMatchObject({
    status: 'error', output: '', error: { kind: 'value_index_limit' },
  });
  expect(render(values, {}).output).toBe(base.output);
  expect(render(base, { timeoutMs: -1 })).toMatchObject({ status: 'timeout', output: '' });
});

it('仅向后台传递调整过的路径索引，其余原始拼写仍由页面保存', () => {
  const base = convert('[{code=0007},{code=0008},{code=0009}]', { force: 'map', target: 'json' });
  const wire = prepareWorker({
    kind: 'render', document: base, prefix: '',
    options: { overrides: new Map([['/1/code', 'string']]), minify: true },
  });
  if (wire.kind !== 'render') throw new Error();
  expect(wire.document.text.filter(t => t.startsWith('/'))).toEqual(['/1/code']);
  expect(processWorker(wire)).toMatchObject({ kind: 'rendered', result: { output: '[{"code":7},{"code":"0008"},{"code":9}]' } });
  expect(base.values.map(v => v.raw)).toEqual(['0007', '0008', '0009']);
});

it('随机文档在 Worker 与页面得出相同输出，跨线程只传结构和输出指令', () => {
  fc.assert(fc.property(fc.json(), fc.boolean(), fc.boolean(), (text, compact, minify) => {
    const base = convert(text, { force: 'json', target: 'json' });
    const overrides = new Map(base.values.map((slot, i) => [slot.path, i % 2 ? 'string' : 'null'] as const));
    const options = { compact, minify, overrides };
    const wire = prepareWorker({ kind: 'render', document: base, options, prefix: '不应发送' });
    if (wire.kind !== 'render') throw new Error();
    expect(wire).not.toHaveProperty('text');
    expect(wire).not.toHaveProperty('prefix');
    expect(wire.document.result.output).toBe('');
    const result = processWorker(structuredClone(wire, { transfer: [wire.document.records.buffer] }));
    if (result.kind !== 'rendered') throw new Error();
    expect(result.result).not.toHaveProperty('ir');
    expect(withRendering(base, result.result)).toEqual(render(base, options));
    expect(result.result.output).toBe(convert(text, { ...options, force: 'json', target: 'json' }).output);
  }), { numRuns: 120 });
});
