import { expect, it } from 'vitest';
import fc from 'fast-check';
import { convert, type ConvertResult } from '../../src/core/index.js';
import { overriddenValue } from '../../src/core/overrides.js';
import { planTypes, type FieldType, type TypeFilter } from '../../src/core/typePlan.js';
import { renderDocument } from '../../src/core/render.js';

function plan(r: ConvertResult, options: Partial<TypeFilter>, entries: Array<[string, FieldType]> = []) {
  const task = planTypes(r, new Map(entries), {
    scope: 'key', expression: 'id', target: 'string', ...options,
  });
  let next = task.next();
  while (!next.done) next = task.next();
  return next.value;
}

it('按原始字符串键精确命中直接值，容器和非字符串键独立统计', () => {
  const result = convert("{1:'a','1':'b','id':001,'ID':2,'id':3,'items':[{'id':True}], 'x':{'id':{'id':4}}}", {
    force: 'python', target: 'json',
  });
  const p = plan(result, {});
  if (!p.ok) throw new Error(p.message);
  expect(p.changes.map(v => v.path)).toEqual(['/id', '/id#1', '/items/0/id', '/x/id/id']);
  expect(p.containers).toBe(1);
  expect(plan(result, { inferred: 'boolean' })).toMatchObject({ changes: [{ path: '/items/0/id' }], excluded: 3 });
  expect(plan(result, { expression: '1' })).toMatchObject({ changes: [{ path: '/1#1', raw: 'b' }] });
});

it('空键、特殊键、重复键路径互不串用。JSON Pointer 含尾部空白不被裁掉', () => {
  const base = convert('{"":-0,"a#1":1,"a":2,"a":3,"a/ ":4}');
  expect(plan(base, { expression: '' })).toMatchObject({ changes: [{ path: '/' }] });
  expect(plan(base, { expression: 'a#1' })).toMatchObject({ changes: [{ path: '/a~21' }] });
  expect(plan(base, { scope: 'path', expression: '$.a' })).toMatchObject({ changes: [{ path: '/a' }, { path: '/a#1' }] });
  expect(plan(base, { scope: 'path', expression: '/a' })).toMatchObject({ ok: false });
  expect(plan(base, { scope: 'path', expression: '/a~1 ' })).toMatchObject({ changes: [{ path: '/a~1 ' }] });
  expect(plan(base, { scope: 'path', expression: '$.' })).toMatchObject({ ok: false });
});

it('只调整命中的值，检查每个不兼容项并区分原有覆盖，不改变输入和覆盖表', () => {
  const base = convert('[{id=0012},{id=invalid},{id=true},{id=null},{id=FALSE}]', { force: 'map', target: 'json' });
  const previous: Array<[string, FieldType]> = [['/0/id', 'number'], ['/2/id', 'string'], ['/3/id', 'null']];
  const p = plan(base, { scope: 'path', expression: '$[*].id', target: 'number' }, previous);
  if (!p.ok) throw new Error(p.message);
  expect(p.invalid.map(v => v.path)).toEqual(['/1/id', '/3/id']);
  expect(p.changes.map(v => v.path)).toEqual(['/2/id', '/4/id']);
  expect(p.unchanged).toBe(1);
  expect(plan(base, { scope: 'overrides', target: 'infer' }, previous)).toMatchObject({
    changes: [{ path: '/0/id' }, { path: '/2/id' }, { path: '/3/id' }], invalid: [],
  });
  expect(plan(base, { scope: 'all', target: 'infer' }, previous)).toMatchObject({ unchanged: 2 });
  expect(base.values.map(v => v.raw)).toEqual(['0012', 'invalid', 'true', 'null', 'FALSE']);
  expect(base.output).toContain('"id": 12');
});

it('无法转换的值在报错时带内部路径，包括根节点和带斜杠的键', () => {
  for (const [text, path] of [['"hello"', ''], ['{"a/b":"x","a/b":"z"}', '/a~1b#1']]) {
    const r = convert(text, { overrides: new Map([[path, 'boolean']]) });
    expect(r.error).toMatchObject({ kind: 'bad_value', overridePath: path });
    expect(r.output).toBe('');
    expect(r.ir).toBeTruthy();
  }
});

it('大文档按检查点让出控制，支持中断而不写入覆盖', () => {
  const result = convert('[' + '{"id":1},'.repeat(10000) + '{"id":2}]');
  const overrides = new Map<string, FieldType>();
  const task = planTypes(result, overrides, { scope: 'key', expression: 'id', target: 'number' });
  expect(task.next().done).toBe(false);
  expect(task.return({ ok: false, message: '取消' }).done).toBe(true);
  expect(overrides.size).toBe(0);
  const p = plan(result, { scope: 'all' });
  expect(p.ok && p.changes.length).toBe(10001);
});

it('每个可应用的预览都用同一条覆盖规则生成实际 JSON，随机检查原值与完整精度', () => {
  fc.assert(fc.property(fc.array(fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)), { minLength: 1 }),
    fc.constantFrom<FieldType>('boolean', 'number', 'string', 'null'), (values, target) => {
      const base = convert(JSON.stringify(values), { force: 'json', target: 'json' });
      const p = plan(base, { scope: 'all', target });
      if (!p.ok) throw new Error(p.message);
      const overrides = new Map(base.values.map(v => [v.path, target]));
      const result = renderDocument(base, { overrides });
      if (p.invalid.length) {
        expect(result.error?.overridePath).toBe(p.invalid[0].path);
        expect(result.output).toBe('');
      } else {
        expect(result.error).toBeUndefined();
        const next = convert(result.output, { force: 'json', strictOnly: true });
        expect(next.values).toHaveLength(base.values.length);
        for (let i = 0; i < next.values.length; i++) {
          const node = overriddenValue(base.values[i], target, 'json')!;
          expect({ ...next.values[i].node, span: undefined }).toEqual({ ...node, span: undefined });
        }
      }
    }), { numRuns: 150 });
});
