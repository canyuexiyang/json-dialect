import { describe, expect, it } from 'vitest';
import { compareStructure, type StructuralOptions } from '../../src/core/structuralDiff.js';

function compare(before: string, after: string, options?: StructuralOptions) {
  const result = compareStructure(before, after, options);
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe('结构差异', () => {
  it('忽略格式和等价数字写法，同时区分无法用 IEEE 754 精确表示的不同数字', () => {
    const equivalent = compare('{"a":1.00,"b":-0,"c":1e900,"escaped":"\\u0061"}', '{\n"a":10e-1,"b":0,"c":10e899,"escaped":"a"\n}');
    expect(equivalent.changes).toEqual([]);
    const precise = compare('9007199254740992', '9007199254740993');
    expect(precise.changes[0]).toMatchObject({
      kind: 'modified', before: { path: '$', text: '9007199254740992' }, after: { path: '$', text: '9007199254740993' },
    });
  });

  it('区分四种变化，保留重复键和两侧原文位置', () => {
    const before = '{\n"x":1,"drop":null,"x":2,"type":false\n}';
    const after = '{\n"x":1,"x":9,"type":[],"add":{}\n}';
    const result = compare(before, after);
    expect(result.counts).toEqual({ added: 1, removed: 1, modified: 1, typeChanged: 1 });
    expect(result.changes.map((change) => change.after?.path ?? change.before?.path)).toEqual(['$.drop', '$.x#2', '$.type', '$.add']);
    const repeated = result.changes[1];
    expect(repeated.before).toMatchObject({ path: '$.x#2', line: 2, text: '2' });
    expect(repeated.after).toMatchObject({ path: '$.x#2', line: 2, text: '9' });
    expect(after.slice(repeated.after?.start, repeated.after?.end)).toBe('9');
  });

  it('默认报告对象顺序变化，可按选项忽略顺序、指定字段和精确路径', () => {
    const before = '{"x":1,"updatedAt":0,"meta":{"generatedAt":0,"count":2}}';
    const after = '{"updatedAt":1,"meta":{"generatedAt":1,"count":2},"x":1}';
    const order = compare(before, after, { ignoreFields: ['updatedAt'], ignorePaths: ['$.meta.generatedAt'] });
    expect(order.changes).toHaveLength(1);
    expect(order.changes[0]).toMatchObject({ kind: 'modified', reason: 'objectOrder', before: { path: '$' } });
    expect(compare(before, after, {
      ignoreObjectOrder: true, ignoreFields: ['updatedAt'], ignorePaths: ['$.meta.generatedAt'],
    }).changes).toEqual([]);
    expect(compare('{"x":1,"x":2}', '{"x":9,"x":9}', { ignorePaths: ['$.x#2'] }).changes[0].before?.path).toBe('$.x');
  });

  it('配对选项消除数组换位，并返回各自实际下标', () => {
    const before = '[{"id":1,"value":1},{"id":2,"value":3},{"id":4}]';
    const after = '[{"id":2,"value":5},{"id":1,"value":1},{"id":6}]';
    expect(compare(before, after).changes.length).toBeGreaterThan(3);
    const result = compare(before, after, { arrayKey: 'id' });
    expect(result.changes).toHaveLength(3);
    expect(result.changes[0]).toMatchObject({
      before: { path: '$[1].value', text: '3' }, after: { path: '$[0].value', text: '5' },
    });
    expect(result.changes[1]).toMatchObject({ kind: 'removed', before: { path: '$[2]' }, after: null });
    expect(result.changes[2]).toMatchObject({ kind: 'added', before: null, after: { path: '$[2]' } });
    expect(result.arrayFallbackCount).toBe(0);
  });

  it('配对字段缺失、重复出现、ID 重复或不是标量时明示位置对比', () => {
    const normal = '[{"id":1}]';
    for (const ambiguous of [
      '[{"value":1}]', '[{"id":1,"id":2}]', '[{"id":1},{"id":10e-1}]', '[{"id":null}]',
    ]) {
      const result = compare(normal, ambiguous, { arrayKey: 'id' });
      expect(result).toMatchObject({ arrayFallbackCount: 1, firstArrayFallback: '$' });
    }
    expect(compare('[]', '[{"id":1},{"id":"1"}]', { arrayKey: 'id' }).arrayFallbackCount).toBe(0);
  });

  it('定位无效 JSON 一侧并在过大时拒绝比较', () => {
    expect(compareStructure('', '{}')).toMatchObject({ ok: false, side: 'left' });
    expect(compareStructure('{}', '[1,]')).toMatchObject({ ok: false, side: 'right' });
    expect(compareStructure('{}', '[1,\uFEFF2]')).toMatchObject({ ok: false, side: 'right' });
    expect(compareStructure('x'.repeat(200_001), '{}')).toMatchObject({ ok: false, message: expect.stringContaining('过大') });
  });

  it('详细报告截断时仍统计全部变化', () => {
    const before = '[' + '0,'.repeat(2000) + '0]';
    const after = '[' + '1,'.repeat(2000) + '1]';
    const result = compare(before, after);
    expect(result.counts.modified).toBe(2001);
    expect(result.changes).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });
});
