import { describe, expect, it } from 'vitest';
import { alignLines } from '../../src/core/diff.js';

describe('v1.11 / FR-Z1 行级对齐 diff', () => {
  it('完全相同：全部 equal，diffCount 0', () => {
    const r = alignLines(['a', 'b', 'c'], ['a', 'b', 'c']);
    expect(r.diffCount).toBe(0);
    expect(r.rows.every((x) => x.op === 'equal')).toBe(true);
    expect(r.diffIndices).toEqual([]);
  });

  it('中间插入一行：后续不再整屏误报（AC-200 核心）', () => {
    const left = ['{', '  "a": 1,', '  "b": 2', '}'];
    const right = ['{', '  "NEW": 0,', '  "a": 1,', '  "b": 2', '}'];
    const r = alignLines(left, right);
    // 只有新增一行是差异，其余 4 行仍对齐为 equal
    expect(r.diffCount).toBe(1);
    const added = r.rows[r.diffIndices[0]];
    expect(added.op).toBe('added');
    expect(added.right).toBe('  "NEW": 0,');
    expect(r.rows.filter((x) => x.op === 'equal').length).toBe(4);
  });

  it('相邻删除+新增合并为 changed（同位置替换）', () => {
    const r = alignLines(['old'], ['new']);
    expect(r.diffCount).toBe(1);
    expect(r.rows[0].op).toBe('changed');
    expect(r.rows[0].left).toBe('old');
    expect(r.rows[0].right).toBe('new');
  });

  it('纯删除与纯新增分别标记', () => {
    const del = alignLines(['a', 'b', 'c'], ['a', 'c']);
    expect(del.diffCount).toBe(1);
    expect(del.rows[1].op).toBe('removed');
    expect(del.rows[1].left).toBe('b');
    const add = alignLines(['a', 'c'], ['a', 'b', 'c']);
    expect(add.diffCount).toBe(1);
    expect(add.rows[1].op).toBe('added');
    expect(add.rows[1].right).toBe('b');
  });

  it('保留左右原始行号（1-based），diff 行号可为 null', () => {
    const r = alignLines(['a', 'x', 'c'], ['a', 'c']);
    expect(r.rows[2]).toMatchObject({ left: 'c', leftNo: 3, right: 'c', rightNo: 2 });
    expect(r.rows[1]).toMatchObject({ left: 'x', leftNo: 2, rightNo: null });
  });

  it('diffIndices 指向所有差异行，供导航使用', () => {
    const r = alignLines(['a', 'b', 'c'], ['a', 'B', 'C']);
    expect(r.diffIndices).toEqual([1, 2]);
    expect(r.diffCount).toBe(2);
  });

  it('空输入：一侧全为 added/removed', () => {
    const r = alignLines([], ['a', 'b']);
    expect(r.diffCount).toBe(2);
    expect(r.rows.every((x) => x.op === 'added')).toBe(true);
  });

  it('超行数上限：truncated=true 且只比对前 maxLines 行', () => {
    const big = Array.from({ length: 20 }, (_, i) => `L${i}`);
    const r = alignLines(big, big, 5);
    expect(r.truncated).toBe(true);
    expect(r.rows.length).toBe(5);
    expect(r.diffCount).toBe(0);
  });
});
