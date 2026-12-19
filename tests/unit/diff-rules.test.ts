import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { formatPath } from '../../src/core/path.js';
import { compareStructure, type StructuralOptions } from '../../src/core/structuralDiff.js';

function compare(left: string, right: string, options: StructuralOptions = {}) {
  const data = compareStructure(left, right, options);
  if (!data.ok) throw Error(data.message);
  return data;
}

describe('结构对比选项与配对诊断', () => {
  it('按数值配对可独立于数字写法比较，保留两侧真实下标和负零', () => {
    const left = '[{"id":1,"price":-0},{"id":9007199254740993,"price":10.50}]';
    const right = '[{"id":9007199254740993,"price":105e-1},{"id":1.00,"price":0}]';
    const ordinary = compare(left, right, { arrayKey: 'id' });
    expect(ordinary).toMatchObject({ pairedArrays: 1, arrayFallbackCount: 0, changes: [] });
    const precise = compare(left, right, { arrayKey: 'id', compareNumberText: true });
    expect(precise.counts.modified).toBe(3);
    expect(precise.changes.map(item => item.reason)).toEqual(['numberFormat', 'numberFormat', 'numberFormat']);
    expect(precise.changes[1]).toMatchObject({
      before: { path: '$[0].price', text: '-0' }, after: { path: '$[1].price', text: '0' },
    });
    expect(compare('1.00', '1.01', { compareNumberText: true }).changes[0].reason).toBeUndefined();
  });

  it('报告首个无法配对的对象、所在侧、原文位置和冲突下标', () => {
    const normal = '{"rows":[{"id":1}]}';
    for (const [raw, reason] of [
      ['false', 'notObject'],
      ['{"x":1}', 'missingKey'],
      ['{"id":"A","id":"B"}', 'multipleKeys'],
      ['{"id":null}', 'invalidValue'],
      ['{"id":[1]}', 'invalidValue'],
      ['{"id":1.000}', 'duplicateId'],
    ]) {
      const text = '{"rows":[{"id":1},\r\n' + raw + ']}';
      for (const side of ['left', 'right']) {
        const result = compare(side === 'left' ? text : normal, side === 'right' ? text : normal, { arrayKey: 'id' });
        const problem = result.firstArrayProblem!;
        expect(problem).toMatchObject({ reason, side, path: '$.rows', index: 1, line: 2 });
        expect(text.slice(problem.start, problem.end)).toBe(raw);
        expect(problem.conflictIndex).toBe(reason === 'duplicateId' ? 0 : undefined);
        expect(result.arrayFallbackCount).toBe(1);
        expect(result.pairedArrays).toBe(0);
      }
    }
  });

  it('数组换位后使用出错侧真实路径，精确路径命中配对任一侧即生效', () => {
    const left = '[{"id":1,"items":[]},{"id":2,"items":[{"id":"x","cost":8}]}]';
    const right = '[{"id":2,"items":[{"id":"x","cost":7}]},{"id":1,"items":[{}]}]';
    const data = compare(left, right, { arrayKey: 'id', ignorePaths: ['$[0].items[0].cost', '$.nowhere'] });
    expect(data.firstArrayProblem).toMatchObject({ path: '$[1].items', side: 'right', reason: 'missingKey' });
    expect(data.changes).toMatchObject([{ kind: 'added', after: { path: '$[1].items[0]' } }]);
    expect(data.unusedPaths).toEqual(['$.nowhere']);
    expect(data.pairedArrays).toBe(2);
  });

  it('同名、引号、点号、括号、井号和空键的路径严格区分，忽略项不参与顺序判断', () => {
    const before = '{"a.b":1,"x":0,"x":{"":{"[a]":3}},"x#2":4,"old":"a"}';
    const after = '{"x":0,"a.b":8,"x":{"":{"[a]":7}},"x#2":5,"old":"b"}';
    const data = compare(before, after, {
      ignoreFields: ['old', 'unused', 'old'], ignorePaths: ["$['a.b']", "$.x#2['']['[a]']", '$.a.b', '$.*'],
    });
    expect(data.unusedFields).toEqual(['unused']);
    expect(data.unusedPaths).toEqual(['$.a.b', '$.*']);
    expect(data.changes).toMatchObject([{ kind: 'modified', before: { path: "$['x#2']", text: '4' } }]);
    expect(compare(before, after, { ignorePaths: ['$'] }).changes).toEqual([]);
  });

  it('随机键名的报告路径可原样用于忽略，转义后的路径不影响相邻成员', () => {
    const key = fc.array(fc.constantFrom('.', '#2', '$', '[', ']', 'a', 'x', '🎒', '表', '\n', '\t', '"', "'", '\\', '\ud800'), {
      maxLength: 30,
    }).map(parts => parts.join(''));
    fc.assert(fc.property(key, key, (outer, inner) => {
      const input = (v: number) => JSON.stringify({ [outer]: [{ [inner]: v }], sentinelKey: v });
      const path = formatPath([{ kind: 'key', key: outer }, { kind: 'index', index: 0 }, { kind: 'key', key: inner }]);
      const result = compare(input(1), input(2), { ignorePaths: [path] });
      expect(result.unusedPaths).toEqual([]);
      expect(result.changes.map(c => c.after?.path)).toEqual(['$.sentinelKey']);
    }), { numRuns: 300 });
  });

  it('长父路径不影响总计，截断后仍记录已使用的忽略规则', () => {
    const name = 'x'.repeat(12000);
    const input = (v: number) => JSON.stringify({ [name]: Array(8000).fill(v) });
    const data = compare(input(0), input(1), { ignorePaths: ['$.' + name + '[7999]'] });
    expect(data.counts.modified).toBe(7999);
    expect(data.changes.length).toBe(83);
    expect(data.truncated).toBe(true);
    expect(data.unusedPaths).toEqual([]);
  });

  it('对侧语法错误返回可定位的行列，过量配置不尝试生成报告', () => {
    expect(compareStructure('[]', '{\r "id":}')).toMatchObject({ ok: false, side: 'right', line: 2, col: 6 });
    expect(compareStructure('{}', '{}', { ignorePaths: ['x'.repeat(200001)] }))
      .toMatchObject({ ok: false, message: expect.stringContaining('选项') });
  });
});
