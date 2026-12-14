import { describe, expect, it } from 'vitest';
import { formatPath, pathIrFor, pathNodeSegments } from '../../src/core/path.js';
import { queryJsonPath } from '../../src/core/query.js';

describe('JSONPath 只读查询', () => {
  const text = '{"items":[{"id":1,"id":99},{"nested":{"id":2}}],"id":3}';
  const ir = pathIrFor(text, 'json')!;
  const read = (expression: string) => queryJsonPath(ir, expression).map(({ node }) => text.slice(node.span.start, node.span.end));

  it('支持根、属性、下标、零匹配和两种通配符写法', () => {
    expect(read('$')).toEqual([text]);
    expect(read(' $.items [0] ')).toEqual(['{"id":1,"id":99}']);
    expect(read('$.items[-1].nested.id')).toEqual(['2']);
    expect(read('$.items[*].id')).toEqual(['1', '99']);
    expect(read('$.items.*.id')).toEqual(['1', '99']);
    expect(read("$['items'][1]['id']")).toEqual([]);
    expect(read('$.items[500].id')).toEqual([]);
  });

  it('按原文顺序遍历递归键，保留每个重复键的身份', () => {
    expect(read('$..id')).toEqual(['1', '99', '2', '3']);
    expect(read('$.items[*]..id')).toEqual(['1', '99', '2']);
    expect(read("$.items..['id']")).toEqual(['1', '99', '2']);
    const nodes = queryJsonPath(ir, '$.items[0].id');
    expect(nodes.map((node) => formatPath(pathNodeSegments(node)))).toEqual(['$.items[0].id', '$.items[0].id']);
    expect(pathNodeSegments(nodes[1]).at(-1)).toEqual({ kind: 'key', key: 'id', occurrence: 1 });
  });

  it('可查询路径条输出的点号、引号、反斜杠和控制字符键', () => {
    const key = 'a.\'\"\\\n\r\b\f\t\u0000\u007f\u2028';
    const ir = pathIrFor(JSON.stringify({ [key]: true, '': false }), 'json')!;
    const path = formatPath([{ kind: 'key', key }]);
    expect(queryJsonPath(ir, path)[0].node).toMatchObject({ k: 'bool', value: true });
    expect(queryJsonPath(ir, '$[' + JSON.stringify(key) + ']')[0].node).toMatchObject({ k: 'bool', value: true });
    expect(queryJsonPath(ir, "$['']")[0].node).toMatchObject({ k: 'bool', value: false });
  });

  it.each(['items', '$[?(@.id)]', '$[0,1]', '$[1:2]', '$..*', '$[9007199254740992]', "$['x", "$['\\u00xz']"])(
    '拒绝无效或超出子集的表达式 %s',
    (expression) => expect(() => queryJsonPath(ir, expression)).toThrow(SyntaxError),
  );
});
