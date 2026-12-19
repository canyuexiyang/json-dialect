import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { convert, type ConvertOptions, type ConvertResult, type JVal } from '../../src/core/index.js';
import { packConversion, unpackConversion } from '../../src/ui/processTransfer.js';

function roundtrip(original: ConvertResult) {
  const packed = packConversion(original);
  const copy = structuredClone(packed, { transfer: [packed.records.buffer] });
  expect(packed.records.byteLength).toBe(0);
  const restored = unpackConversion(copy);
  expect(restored).toStrictEqual(original);
  // 类型调整按对象引用定位叶子。仅有等价的深拷贝不足以证明它仍然可用。
  const nodes = new Set<JVal>();
  function visit(node: JVal): void {
    nodes.add(node);
    if (node.k === 'obj') node.entries.forEach(({ val }) => visit(val));
    if (node.k === 'arr') node.items.forEach(visit);
  }
  visit(restored.ir!);
  for (const slot of restored.values) expect(nodes.has(slot.node)).toBe(true);
}

describe('本地 Worker 文档传输', () => {
  const cases: Array<[string, ConvertOptions]> = [
    ['{"id":9007199254740993,"id":-0,"id":1.2E+40,"/~/":[true,false,null],"空":{}}', { force: 'json' }],
    ['\r\n["🧭","\\ud800","\\u0000","",[],{}]', { force: 'json' }],
    ["{('a', 1): (True, False, None), 'x': ((), []), 1: 'v', '1': 1}", { force: 'python', target: 'json' }],
    ['{a=0012, a=NONE, b=[False, true, hello world], c={x="01"}}', { force: 'map', overrides: new Map([['/a', 'string']]) }],
    [JSON.stringify('{"x": ["abc", 1]}'), { force: 'java' }],
    ['INFO [worker] {"z":1}', { strippedPrefix: 'INFO [worker] ' }],
    ['{"value":"abc"}', { overrides: new Map([['/value', 'number']]) }],
    ['null', {}],
  ];
  it.each(cases)('保留节点、原始类型、路径和坐标 %s', (text, options) => {
    const result = convert(text, options);
    expect(result.ir).toBeDefined();
    roundtrip(result);
    roundtrip({ ...result, values: [] });
  });

  it('随机 JSON 经真实可转移缓冲区往返仍与同步结果一致', () => {
    fc.assert(fc.property(fc.json(), text => {
      roundtrip(convert(text, { force: 'json', strictOnly: true }));
    }), { numRuns: 150 });
  });

  it('内部索引或消息有缺损时明确失败', () => {
    const result = convert('{"a":1,"b":2}');
    expect(() => packConversion({ ...result, values: result.values.slice().reverse() })).toThrow('索引');
    const packed = packConversion(result);
    expect(() => unpackConversion({ ...packed, records: packed.records.slice(0, -1) })).toThrow();
    expect(() => unpackConversion({ ...packed, text: [] })).toThrow();
  });
});
