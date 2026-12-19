import { expect, it } from 'vitest';
import fc from 'fast-check';
import { pathIrFor, pathNodeChildren, rootPathNode } from '../../src/core/path.js';
import { buildTable, filterTable, type TableFilter } from '../../src/core/table.js';
import { profileColumn, valueFilter } from '../../src/core/columnProfile.js';

function run<T>(gen: Generator<number, T>): T {
  for (;;) {
    const result = gen.next();
    if (result.done) return result.value;
  }
}

function table(text: string) {
  const result = run(buildTable(pathNodeChildren(rootPathNode(pathIrFor(text, 'json')!))));
  if (!result.ok) throw new Error(result.message);
  return result;
}

it('多个字段与数值范围求交，超大整数、精确小数和原始行号保持独立', () => {
  const source = table('[{"id":9007199254740992,"state":"err","n":-1.2},' +
    '{"id":9007199254740993,"state":"err","n":-1.2000000000000001},' +
    '{"id":9007199254740994,"state":"ok","n":1.2},' +
    '{"id":9007199254740995,"state":"err","n":1.20000},' +
    '{"id":"9007199254740996","state":"err","n":0},{}]');
  const id: TableFilter = { column: 0, kind: 'number', numeric: 'gt', text: '9007199254740992' };
  const state: TableFilter = { column: 1, kind: 'string', text: 'err', exact: true };
  const amount: TableFilter = { column: 2, kind: 'number', numeric: 'gte', text: '-1.2' };
  const rows = (...filters: TableFilter[]) => run(filterTable(source, filters)).map(row => row.index);
  expect(rows()).toEqual([0, 1, 2, 3, 4, 5]);
  expect(rows(id)).toEqual([1, 2, 3]);
  expect(rows(state, id)).toEqual([1, 3]);
  expect(rows(id, state, amount)).toEqual([3]);
  expect(rows(id, { ...amount, numeric: 'lt' })).toEqual([1]);
  expect(rows({ ...amount, numeric: 'lte', text: '0' })).toEqual([0, 1, 4]);
  expect(rows({ ...amount, numeric: 'eq', text: '12e-1' })).toEqual([2, 3]);
  expect(rows({ ...amount, numeric: undefined, exact: true, text: '1.2' })).toEqual([2]);
  expect(rows({ ...id, text: '' })).toEqual([]);
  expect(rows({ ...id, text: '12e+' })).toEqual([]);
  expect(rows({ ...id, text: '1', kind: 'string' })).toEqual([]);
  expect(rows({ ...id, kind: 'any', column: undefined })).toEqual([1, 2, 3]);
  expect(rows(state, { kind: 'missing', text: '', column: 0 })).toEqual([]);
});

it('各取值按实际类型与完整值分组，频数并列时按首现排序，空字符串计入字符串总数', () => {
  const data = '[{"x":null},{"x":"null"},{"x":"1"},{"x":1},{"x":1.0},{"x":"1"},{"x":1},{"x":true},' +
    '{"x":false},{"x":"true"},{"x":true},{"x":true},{"x":""},{"x":" "},{"x":"\\r\\n"},{"x":[]},{"x":{}},{}]';
  const source = table(data);
  const profile = run(profileColumn(source.rows, source.columns[0]));
  expect(profile).toMatchObject({
    counts: { missing: 1, empty: 1, number: 3, null: 1, string: 7, boolean: 4, array: 1, object: 1 },
    rows: 18, scalars: 15, repeated: 3, min: '1', max: '1',
  });
  expect(profile.values.map(v => [v.kind, v.text, v.count])).toEqual([
    ['boolean', 'true', 3], ['string', '1', 2], ['number', '1', 2], ['null', 'null', 1], ['string', 'null', 1],
    ['number', '1.0', 1], ['boolean', 'false', 1], ['string', 'true', 1], ['string', '', 1],
    ['string', ' ', 1], ['string', '\r\n', 1],
  ]);
  for (const item of profile.values) {
    const hits = run(filterTable(source, valueFilter(profile.column, item)));
    expect(hits).toHaveLength(item.count);
  }
});

it('分析只覆盖筛选行和指定的重复列，范围可区分超大整数及任意长度的指数', () => {
  const source = table('[{"id":0,"id":9007199254740993},{"id":0,"id":9007199254740992},' +
    '{"id":1,"id":1e10000000000000000},{"id":1,"id":-1e-10000000000000000},{"id":1}]');
  const rows = run(filterTable(source, { column: 0, kind: 'number', text: '0', exact: true }));
  expect(run(profileColumn(rows, source.columns[1]))).toMatchObject({
    min: '9007199254740992', max: '9007199254740993', counts: { number: 2, missing: 0 },
  });
  expect(run(profileColumn(source.rows, source.columns[1]))).toMatchObject({
    min: '-1e-10000000000000000', max: '1e10000000000000000', counts: { number: 4, missing: 1 },
  });
  expect(run(profileColumn(source.rows, source.columns[0])).values).toEqual([
    { kind: 'number', text: '1', count: 3 }, { kind: 'number', text: '0', count: 2 },
  ]);
});

it('分析非常稀疏的列也分片返回进度，缺失不当作 null 或空字符串', () => {
  const source = table('[{"a":true},' + '{},'.repeat(3000) + '{"b":1}]');
  const job = profileColumn(source.rows, source.columns[1]);
  expect(job.next()).toEqual({ value: 512, done: false });
  expect(job.next()).toEqual({ value: 1024, done: false });
  expect(run(job)).toMatchObject({ counts: { number: 1, missing: 3001, null: 0, empty: 0 } });
});

it('随机表格的每个取值均可精确反查，分组互斥且覆盖全部标量行', () => {
  const value = fc.oneof(fc.constantFrom('', '__proto__', 'a\nb', 'a\rb', '🍎', '01', 'false', 'constructor', ' ', 'A', 'a'),
    fc.integer(), fc.constant(null), fc.boolean(), fc.string());
  fc.assert(fc.property(fc.array(value, { minLength: 1, maxLength: 100 }), values => {
    const source = table(JSON.stringify(values.map(v => ({ v }))));
    const profile = run(profileColumn(source.rows, source.columns[0]));
    expect(profile.scalars).toBe(values.length);
    expect(profile.values).toHaveLength(new Set(values).size);
    const seen = new Set<number>();
    for (const item of profile.values) {
      const result = run(filterTable(source, valueFilter(profile.column, item)));
      const expected = values.filter(v => v === values[result[0].index]);
      expect(item.count).toBe(expected.length);
      expect(result.map(row => values[row.index])).toEqual(expected);
      for (const row of result) seen.add(row.index);
    }
    expect(seen.size).toBe(values.length);
  }), { numRuns: 200 });
});
