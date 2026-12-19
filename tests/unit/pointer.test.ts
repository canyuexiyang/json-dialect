import { expect, it } from 'vitest';
import fc from 'fast-check';
import { convert } from '../../src/core/index.js';
import { pathIrFor, pathNodeChildren, rootPathNode } from '../../src/core/path.js';
import { pointerFor, queryJsonPointer } from '../../src/core/pointer.js';
import { queryDocument, queryJsonPath } from '../../src/core/query.js';

const source = '{"foo":["bar","baz"],"":0,"a/b":1,"c%d":2,"e^f":3,"g|h":4,"i\\\\j":5,"k\\"l":6," ":7,"m~n":8}';
const ir = pathIrFor(source, 'json')!;

it.each([
  ['', '#', source],
  ['/foo', '#/foo', '["bar","baz"]'],
  ['/foo/0', '#/foo/0', '"bar"'],
  ['/', '#/', '0'],
  ['/a~1b', '#/a~1b', '1'],
  ['/c%d', '#/c%25d', '2'],
  ['/e^f', '#/e%5Ef', '3'],
  ['/g|h', '#/g%7Ch', '4'],
  ['/i\\j', '#/i%5Cj', '5'],
  ['/k"l', '#/k%22l', '6'],
  ['/ ', '#/%20', '7'],
  ['/m~0n', '#/m~0n', '8'],
])('RFC 6901 对照 %s 和 %s 解析到同一节点', (pointer, fragment, expected) => {
  const node = queryJsonPointer(ir, pointer);
  const { start, end } = node.node.span;
  expect(source.slice(start, end)).toBe(expected);
  expect(queryJsonPointer(ir, fragment)).toBe(node);
  expect(pointerFor(node)).toMatchObject({ ok: true, pointer });
  expect(queryDocument(ir, fragment)).toEqual([node]);
  if (pointer) expect(queryDocument(ir, pointer)).toEqual([node]);
});

it('先解码 URI 再解码转义，普通指针中的百分号、加号和空格不变', () => {
  const root = pathIrFor('{"~1":0,"~0":1,"A+B ":2,"%20":3,"00":4,"-":5}', 'json')!;
  for (const [index, expression] of ['/~01', '/~00', '#/A+B%20', '/%20', '/00', '/-'].entries()) {
    expect(queryJsonPointer(root, expression).node).toMatchObject({ k: 'num', raw: String(index) });
  }
});

it.each(['foo', '#foo', '#/%xx', '#/%ed%a0%80', '/~', '/~2', '/missing', '/foo/-', '/foo/01',
  '/foo/-1', '/foo/2', '/foo/', '/foo/1/a', '/foo/9007199254740992', '/\ud800'])(
  '拒绝无效或未解析的指针 %s', expression => {
    expect(() => queryJsonPointer(ir, expression)).toThrow(SyntaxError);
  },
);

it('祖先含重复成员时不生成误导性指针，JSONPath 仍能逐个匹配', () => {
  const root = pathIrFor('{"items":{"id":1},"items":{"id":2},"id":3}', 'json')!;
  expect(() => queryJsonPointer(root, '/items/id')).toThrow('重复');
  const entries = queryDocument(root, '$.items.id');
  expect(entries.map(pointerFor)).toEqual([expect.objectContaining({ ok: false }), expect.objectContaining({ ok: false })]);
  expect(pointerFor(queryJsonPointer(root, '/id'))).toEqual({ ok: true, pointer: '/id', copyText: '/id' });
});

it('Python 非字符串键不冒充文本属性，字符串键和 Map 显式可用', () => {
  const python = convert("{1: 'x', '2': (1, 2)}", { force: 'python' }).ir!;
  expect(() => queryJsonPointer(python, '/1')).toThrow('非字符串');
  expect(pointerFor(queryJsonPath(python, "$['1']")[0])).toMatchObject({ ok: false });
  expect(queryJsonPointer(python, '/2/0').node).toMatchObject({ k: 'num', raw: '1' });
  expect(queryJsonPointer(convert('{sub={k=v}}', { force: 'map' }).ir!, '/sub/k').node).toMatchObject({ k: 'str', value: 'v' });
});

it('控制字符转为可回填的 URI 片段，含孤立代理项时提供明确原因', () => {
  const root = pathIrFor('{"a\\n/b":1,"\\ud800":2}', 'json')!;
  expect(pointerFor(queryJsonPointer(root, '/a\n~1b'))).toMatchObject({ ok: true, copyText: '#/a%0A~1b' });
  expect(pointerFor(queryJsonPath(root, "$['\\ud800']")[0])).toMatchObject({ ok: false });
});

it('任意合法 Unicode 键与嵌套数组下标均可往返到相同引用', () => {
  fc.assert(fc.property(fc.fullUnicodeString(), key => {
    const root = pathIrFor(JSON.stringify({ [key]: [null, { 'a/b~c': true }] }), 'json')!;
    const stack = [rootPathNode(root)];
    while (stack.length) {
      const node = stack.pop()!;
      const info = pointerFor(node);
      if (!info.ok) throw new Error(info.reason);
      expect(queryJsonPointer(root, info.pointer)).toBe(node);
      expect(queryDocument(root, info.copyText)[0]).toBe(node);
      stack.push(...pathNodeChildren(node));
    }
  }), { numRuns: 200 });
});

it('递归匹配存在祖先与后代重叠时，后续通配符仍保持原文顺序且无同一节点重复', () => {
  const text = '{"a":{"a":{"b":1},"c":2},"next":{"a":{"d":3}}}';
  const root = pathIrFor(text, 'json')!;
  const read = (expression: string) => queryJsonPath(root, expression).map(({ node }) => text.slice(node.span.start, node.span.end));
  expect(read('$..a.*')).toEqual(['{"b":1}', '1', '2', '3']);
  expect(read('$..a..b')).toEqual(['1']);
});
