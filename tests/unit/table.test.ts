import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { convert } from '../../src/core/index.js';
import { pathIrFor, pathNodeChildren, pathNodeSegments, rootPathNode } from '../../src/core/path.js';
import { queryDocument } from '../../src/core/query.js';
import {
  buildTable, cellReference, filterTable, MAX_TABLE_COLUMNS, selectColumns,
  type RecordTable, type TableFilter,
} from '../../src/core/table.js';
import { serializeRecords } from '../../src/core/records.js';

function run<T>(gen: Generator<number, T>): T {
  for (;;) {
    const result = gen.next();
    if (result.done) return result.value;
  }
}

function from(text: string) {
  const ir = convert(text, { target: 'json' }).ir!;
  return run(buildTable(pathNodeChildren(rootPathNode(ir))));
}

function table(text: string) {
  const result = from(text);
  if (!result.ok) throw new Error(result.message);
  return result;
}

function matching(source: RecordTable, filter: Partial<TableFilter>) {
  return run(filterTable(source, { kind: 'any', text: '', ...filter })).map(row => row.index);
}

function exported(source: RecordTable, columns: number[]) {
  const records = selectColumns(source.rows, new Set(columns));
  const result = run(serializeRecords(records, 'ndjson'));
  if (!result.ok) throw new Error(result.message);
  return result.text;
}

describe('结构表格 · 列身份、筛选和按原顺序投影', () => {
  it('取所有记录的列并集，整数形键不排序，解码后同名按出现次数独立对齐', () => {
    const source = table('[{"42":1,"2":2,"v":3,"v":4},{"v":5,"42":6,"\\u0076":7,"v":8},{"":9}]');
    expect(source.columns.map(c => [c.key, c.occurrence, c.repeated])).toEqual([
      ['42', 0, false], ['2', 0, false], ['v', 0, true], ['v', 1, true], ['v', 2, true], ['', 0, false],
    ]);
    expect(source.columns[2].counts).toMatchObject({ missing: 1, number: 2, null: 0 });
    expect(source.columns[4].counts).toMatchObject({ missing: 2, number: 1, null: 0 });
    expect(source.rows.map(row => row.ids)).toEqual([[0, 1, 2, 3], [2, 0, 3, 4], [5]]);
    const ref = cellReference(source.rows[1], source.columns[3])!;
    expect(ref.node).toMatchObject({ k: 'num', raw: '7' });
    expect(pathNodeSegments(ref)).toEqual([{ kind: 'index', index: 1 }, { kind: 'key', key: 'v', occurrence: 1 }]);
    expect(cellReference(source.rows[0], source.columns[4])).toBeUndefined();
    expect(exported(source, [3, 0, 2])).toBe('{"42":1,"v":3,"v":4}\n{"v":5,"42":6,"v":7}\n{}\n');
  });

  it('原型键、空键、包含编号的键和真实重复键互不覆盖', () => {
    const source = table('[{"__proto__":0,"a":1,"a":2,"a #2":3,"constructor":"hello","":true}]');
    expect(source.columns).toHaveLength(6);
    expect(exported(source, [1, 2, 3, 4])).toBe('{"a":1,"a":2,"a #2":3,"constructor":"hello"}\n');
    expect(exported(source, [0, 5])).toBe('{"__proto__":0,"":true}\n');
  });

  it('区分缺失、空字符串、空格、null 和值为 null 的字符串', () => {
    const source = table('[{"v":null},{},{"v":""},{"v":" "},{"v":"null"},{"v":false},{"v":[1]},{"v":{"a":3}}]');
    expect(source.columns[0].counts).toEqual({
      missing: 1, empty: 1, null: 1, string: 3, boolean: 1, array: 1, object: 1, number: 0,
    });
    expect(matching(source, { column: 0, kind: 'missing' })).toEqual([1]);
    expect(matching(source, { column: 0, kind: 'empty' })).toEqual([2]);
    expect(matching(source, { column: 0, kind: 'null' })).toEqual([0]);
    expect(matching(source, { column: 0, text: ' ' })).toEqual([3]);
    expect(matching(source, { column: 0, text: 'null' })).toEqual([0, 4]);
    expect(matching(source, { column: 0, text: 'null', kind: 'string' })).toEqual([4]);
    expect(matching(source, { kind: 'boolean', text: 'false' })).toEqual([5]);
    expect(matching(source, { kind: 'array' })).toEqual([6]);
    expect(matching(source, { kind: 'object' })).toEqual([7]);
    expect(matching(source, { text: '3' })).toEqual([]);
    expect(matching(source, { column: 0 })).toHaveLength(8);
  });

  it('任意字段的类型与文本必须落在同一个单元格，不执行正则也不吞掉空白', () => {
    const source = table('[{"n":7,"v":"Some+"},{"n":"some+","v":5},{"v":"some+"},{"v":"Some+ "}]');
    expect(matching(source, { kind: 'number', text: 'ome+' })).toEqual([]);
    expect(matching(source, { kind: 'string', text: 'ome+' })).toEqual([0, 1, 2, 3]);
    expect(matching(source, { column: 1, text: 'Some+', exact: true })).toEqual([0]);
    expect(matching(source, { column: 0, text: 'some+', exact: true })).toEqual([1]);
    expect(matching(source, { column: 1, text: 'Some+ ', exact: true })).toEqual([3]);
    expect(matching(source, { column: 1, text: '' , exact: true })).toEqual([]);
    expect(matching(source, { column: 500, kind: 'missing' })).toEqual([]);
  });

  it('只投影指定列，保留行顺序、负零和指数，缺失列不强填 null', () => {
    const source = table('[{"x":9007199254740993,"z":0,"y":-0},{"z":1},{"y":1.2300e-09,"x":1}]');
    const original = exported(source, [0, 1, 2]);
    expect(exported(source, [2, 0])).toBe('{"x":9007199254740993,"y":-0}\n{}\n{"y":1.2300e-09,"x":1}\n');
    expect(exported(source, [0, 1, 2])).toBe(original);
    expect(selectColumns(source.rows, new Set())).toEqual([]);
    expect(matching(source, { kind: 'number', text: '9007199254740993', exact: true })).toEqual([0]);
    expect(matching(source, { kind: 'number', text: '-0', exact: true })).toEqual([0]);
  });

  it('允许在嵌套结果中定位到原数组，不把结果序号当成原文路径', () => {
    const source = pathIrFor('{"a":[{},{"meta":{"v":2}}],"b":{"meta":{"v":3}}}', 'json')!;
    const result = run(buildTable(queryDocument(source, '$..meta')));
    if (!result.ok) throw new Error(result.message);
    const ref = cellReference(result.rows[0], result.columns[0])!;
    expect(ref).toBe(queryDocument(source, '/a/1/meta/v')[0]);
  });

  it('不跳过混合记录、非字符串键或过多字段，不产生部分输出', () => {
    expect(from('[]')).toMatchObject({ ok: false, message: expect.stringContaining('没有') });
    expect(from('[{},{}]')).toMatchObject({ ok: false, message: expect.stringContaining('空对象') });
    expect(from('[{"x":1},false]')).toMatchObject({ ok: false, message: expect.stringContaining('第 2 项') });
    expect(from('[{1: "x", "1":"y"}]')).toMatchObject({ ok: false, message: expect.stringContaining('非字符串') });
    const fields = Array.from({ length: MAX_TABLE_COLUMNS }, (_, index) => ({ [index]: 1 }));
    expect(from(JSON.stringify(fields))).toMatchObject({ ok: true });
    expect(from(JSON.stringify([...fields, { last: 1 }]))).toMatchObject({
      ok: false, message: expect.stringContaining(String(MAX_TABLE_COLUMNS)),
    });
  });

  it('长行集可中止构建与筛选，稀疏行只存存在的列', () => {
    const rows = Array.from({ length: 3000 }, (_, index) => ({ ['k' + (index % 400)]: index }));
    const refs = queryDocument(pathIrFor(JSON.stringify(rows), 'json')!, '$[*]');
    const build = buildTable(refs);
    expect(build.next()).toEqual({ value: 512, done: false });
    const source = run(build);
    if (!source.ok) throw new Error(source.message);
    expect(source.rows.reduce((n, r) => n + r.ids.length, 0)).toBe(3000);
    const filter = filterTable(source, { kind: 'number', text: '2999' });
    expect(filter.next()).toEqual({ value: 512, done: false });
    expect(run(filter)[0].index).toBe(2999);
  });

  it('随机对象数组中每一个单元格都能回到原文，投影不影响其他列', () => {
    const row = fc.dictionary(fc.constantFrom('a', '', 'x/y', 'b', '中', 'x~', '10', '1'), fc.jsonValue());
    fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 8 }), data => {
      const input = JSON.stringify(data);
      const original = JSON.parse(input) as Record<string, unknown>[];
      const names = [...new Set(original.flatMap(item => Object.keys(item)))];
      fc.pre(names.length > 0);
      const source = table(input);
      expect(source.columns.map(c => c.key)).toEqual(names);
      const selected = source.columns.filter(col => col.id % 2 === 0);
      for (const record of source.rows) {
        for (const field of source.columns) {
          const ref = cellReference(record, field);
          if (!Object.hasOwn(original[record.index], field.key)) { expect(ref).toBeUndefined(); continue; }
          const { start, end } = ref!.node.span;
          expect(JSON.parse(input.slice(start, end))).toEqual(original[record.index][field.key]);
        }
      }
      const projected = exported(source, selected.map(col => col.id));
      const expected = original.map(item => Object.fromEntries(Object.entries(item).filter(([k]) => selected.some(c => c.key === k))));
      expect(projected.trim().split('\n').map(x => JSON.parse(x))).toStrictEqual(expected);
    }), { numRuns: 100 });
  });
});
