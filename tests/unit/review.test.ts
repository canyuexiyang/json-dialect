import { describe, expect, it } from 'vitest';
import { convert } from '../../src/core/index.js';
import { reviewEntries, reviewMatches, type ReviewPosition } from '../../src/core/review.js';

function raw(source: string, position: ReviewPosition): string {
  return source.slice(position.range!.start, position.range!.end);
}

describe('逐项检查原始键与修正', () => {
  it('区分作用域，解码后相等的键回到各自拼写，第三次出现仍配对首次', () => {
    const source = '{"a":0,"nested":{"a":1,"a":2},"\\u0061":3,"a":4}';
    const r = convert(source, { force: 'json', target: 'json' });
    const entries = reviewEntries(r, source);
    expect(entries).toHaveLength(3);
    expect(entries.map(entry => entry.current.col)).toEqual([
      source.indexOf('"a":2'), source.indexOf('"\\u'), source.lastIndexOf('"a"'),
    ]);
    for (const entry of entries) {
      if (entry.kind === 'fix') throw new Error('非预期修正');
      expect(entry.kind).toBe('duplicate');
      expect(raw(source, entry.first)).toBe('"a"');
      expect(entry.first.range!.start).toBe(entry === entries[0] ? source.indexOf('"a":1') : 1);
    }
    expect(raw(source, entries[1].current)).toBe('"\\u0061"');
    expect(r.duplicates?.count).toBe(3);
  });

  it('Python 布尔/整数/浮点等价和 JSON 键碰撞分别呈现；同一碰撞不重复计数', () => {
    const source = "{True:'yes', 1:'one', 1.0:'float', '1':'text', 'True':'same', (1,):0, (True,):1}";
    const result = convert(source, { force: 'python', target: 'json' });
    const report = reviewEntries(result, source);
    const kinds = report.filter(e => e.kind !== 'fix').map(e => {
      return [e.kind, raw(source, e.first), raw(source, e.current)];
    });
    expect(kinds).toEqual([
      ['duplicate', 'True', '1'], ['duplicate', 'True', '1.0'],
      ['collision', '1', "'1'"], ['collision', 'True', "'True'"], ['duplicate', '(1,)', '(True,)'],
    ]);
    expect(report.filter(e => e.kind === 'fix' && e.fix.type === 'key_collision')).toEqual([]);
    expect(result.duplicates?.source).toBe('python');
    const python = convert(source, { force: 'python', target: 'python' });
    expect(reviewEntries(python, source).map(e => e.kind)).toEqual(['duplicate', 'duplicate', 'duplicate']);
  });

  it('Map 重复键和日志剥离后的混合换行使用原文行列及 UTF-16 范围', () => {
    const prefix = 'INFO [worker] ';
    const source = prefix + '{金额=01,\r\n金额=02, 金额=3}';
    const r = convert(source, { force: 'map', target: 'json', strippedPrefix: prefix });
    expect(r.sourceOffset).toBe(prefix.length);
    const items = reviewEntries(r, source);
    const entry = items[0];
    if (entry.kind !== 'duplicate') throw new Error('未报告重复键');
    expect(entry.first).toMatchObject({ line: 1, col: prefix.length + 1 });
    expect(entry.current).toMatchObject({ line: 2, col: 0 });
    expect(raw(source, entry.current)).toBe('金额');
    const stripped = items.find(e => e.kind === 'fix' && e.fix.type === 'prefix_stripped')!;
    expect(raw(source, stripped.current)).toBe(prefix);
    expect(items.filter(e => reviewMatches(e, '金额'))).toHaveLength(2);
    expect(items.filter(e => reviewMatches(e, '规范化'))).toHaveLength(2);
  });

  it('Java 转义内层位置不冒充外层源码坐标', () => {
    const source = JSON.stringify('{\r\n"a":1,"a":2}');
    const r = convert(source, { force: 'java', target: 'json' });
    const [entry] = reviewEntries(r, source);
    expect(entry.current).toStrictEqual({ line: 2, col: 6, decoded: true });
  });
});
