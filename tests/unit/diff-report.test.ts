import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { inlineDifference } from '../../src/core/diff.js';
import { compareStructure } from '../../src/core/structuralDiff.js';
import { filterChanges, structuralReport } from '../../src/core/structuralReport.js';

describe('行内差异的共同前后缀', () => {
  it('标记插入、删除、纯替换，代理对完整保留', () => {
    expect(inlineDifference('same', 'same')).toBeUndefined();
    expect(inlineDifference('ab', 'a++b')).toEqual({ start: 1, leftEnd: 1, rightEnd: 3 });
    expect(inlineDifference('aaab', 'aab')).toEqual({ start: 2, leftEnd: 3, rightEnd: 2 });
    expect(inlineDifference('1🎒2', '1🎃2')).toEqual({ start: 1, leftEnd: 3, rightEnd: 3 });
    expect(inlineDifference('a\uD800\uDC00z', 'a\uD801\uDC00z')).toEqual({ start: 1, leftEnd: 3, rightEnd: 3 });
  });

  it('任意左右文本均可按边界重组回原文', () => {
    const string = fc.array(fc.constantFrom('🎒', '🎓', '𐀀', '𐐀', 'a', 'b', '🌱', '1', 'A', 'x', '中', '语', '💬'), { maxLength: 18 })
      .map(chars => chars.join(''));
    fc.assert(fc.property(string, string, string, string, (prefix, a, b, suffix) => {
      const left = prefix + a + suffix;
      const right = prefix + b + suffix;
      const diff = inlineDifference(left, right);
      if (!diff) { expect(left).toBe(right); return; }
      const { start, leftEnd, rightEnd } = diff;
      expect(left.slice(0, start)).toBe(right.slice(0, start));
      expect(left.slice(leftEnd)).toBe(right.slice(rightEnd));
      expect(left.slice(0, start) + right.slice(start, rightEnd) + left.slice(leftEnd)).toBe(right);
      for (const part of [left.slice(start, leftEnd), right.slice(start, rightEnd)]) expect(() => encodeURIComponent(part)).not.toThrow();
    }), { numRuns: 450 });
  });
});

describe('按选择范围导出结构差异', () => {
  it('筛选路径、类型或原文时保持全量差异，明确选取后重算统计，不附带搜索词或无关条目', () => {
    const options = { compareNumberText: true };
    const data = compareStructure(
      '{"id":9007199254740993,"value":"unrelated-text","price":1.20,"ok":true}',
      '{"id":9007199254740994,"value":1,"price":1.2,"new":"ok"}', options,
    );
    if (!data.ok) throw Error(data.message);
    const original = structuralReport(data, options);
    expect(filterChanges(data.changes, 'all', '', true)).toBe(data.changes);
    expect(filterChanges(data.changes, 'added', 'new', false)).toHaveLength(1);
    expect(filterChanges(data.changes, 'modified', '', true)).toHaveLength(2);
    expect(filterChanges(data.changes, 'numberFormat', '', true)).toHaveLength(1);
    expect(filterChanges(data.changes, 'typeChanged', '$.value', false)).toHaveLength(1);
    expect(filterChanges(data.changes, 'modified', '9007199', false)).toHaveLength(0);
    const matches = filterChanges(data.changes, 'modified', '9007199', true);
    const selected = structuralReport(data, options, matches);
    expect(JSON.parse(selected)).toMatchObject({
      selection: 'filtered', mode: 'structure', options, ok: true, truncated: false,
      changes: [{ kind: 'modified', before: { text: '9007199254740993' }, after: { text: '9007199254740994' } }],
      counts: { added: 0, removed: 0, modified: 1, typeChanged: 0 },
      totalCounts: { added: 1, removed: 1, modified: 2, typeChanged: 1 },
    });
    expect(selected).not.toContain('unrelated-text');
    expect(selected).not.toContain('"9007199"');
    expect(structuralReport(data, options)).toBe(original);
    expect(JSON.parse(original).changes).toHaveLength(5);
  });
});
