import { expect, it } from 'vitest';
import fc from 'fast-check';
import { stringOrigin, unwrapString } from '../../src/core/stringSource.js';
import { queryDocument } from '../../src/core/query.js';
import { pathIrFor } from '../../src/core/path.js';

it('逐个 UTF-16 边界还原原始转义，兼容多种写法、代理项与分块边界', () => {
  const pairs = [
    ['\\n', '\n'], ['\\u0061', 'a'], ['a', 'a'], ['\\/', '/'], ['\\\\', '\\'], ['\\"', '"'],
    ['\\uD800', '\ud800'], ['\\udc00', '\udc00'], ['\\t', '\t'], ['一', '一'], ['🌱', '🌱'],
  ];
  const items = Array.from({ length: 58 }, () => pairs).flat();
  const raw = '"' + items.map(([s]) => s).join('') + '"';
  const value = items.map(([, s]) => s).join('');
  const origin = stringOrigin(raw, value)!;
  let actual = 0;
  let expected = 1;
  for (const [s, v] of items) {
    expect(origin.at(actual)).toBe(expected);
    expected += s.length;
    actual += v.length;
  }
  expect(origin.at(actual)).toBe(raw.length - 1);
});

it('不映射不匹配的正文及非标准转义。完全相同的单引号、三引号和未包裹的文本可直接定位', () => {
  expect(stringOrigin('"a\\nb"', 'a\nc')).toBeNull();
  expect(stringOrigin('  "a"', 'a')).toBeNull();
  expect(stringOrigin('"\\x41"', 'A')).toBeNull();
  expect(stringOrigin("'\\x41'", 'A')).toBeNull();
  expect(stringOrigin("'[1]'", '[1]')?.at(1)).toBe(2);
  expect(stringOrigin("'''[1]'''", '[1]')?.at(1)).toBe(4);
  expect(stringOrigin('[1]', '[1]')?.at(1)).toBe(1);
  for (const raw of ["'test'", '123', '"x" "y"', '"a\\x"', '"a', '']) expect(unwrapString(raw)).toBeNull();
});

it('严格 Java 外壳、日志偏移与二层嵌套可组合，定位到后一个同名字段，数字和原始转义不变', () => {
  const str = '{"id":1,"id":9007199254740993,"e":"\\u0042"}';
  const doc = '{\r\n "payload": ' + JSON.stringify(str) + ' }';
  const raw = ' \r\n  ' + JSON.stringify(doc).replace('9007', '\\u0039007') + ' ';
  const java = unwrapString(raw)!;
  expect(java.value).toBe(doc);
  const node = queryDocument(pathIrFor(doc, 'json')!, '$.payload')[0].node;
  const origin = stringOrigin(doc.slice(node.span.start, node.span.end), str)!;
  const match = queryDocument(pathIrFor(str, 'json')!, '$..id')[1].node;
  const at = (n: number) => java.origin.at(node.span.start + origin.at(n));
  expect(raw.slice(at(match.span.start), at(match.span.end))).toBe('\\u0039007199254740993');
});

it('随机 Unicode 原文经多层转义后，任意内部切片都能按映射回读', () => {
  fc.assert(fc.property(fc.fullUnicodeString({ maxLength: 100 }), fc.nat(), fc.nat(), (s, a, b) => {
    const data = (s + '\r\n"\\\x00\ud800').repeat(8);
    const raw = JSON.stringify(data);
    const origin = stringOrigin(raw, data)!;
    const [start, end] = [a % (data.length + 1), b % (data.length + 1)].sort((x, y) => x - y);
    const slice = raw.slice(origin.at(start), origin.at(end));
    expect(JSON.parse('"' + slice + '"')).toBe(data.slice(start, end));
  }), { numRuns: 300 });
});
