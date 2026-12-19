import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cachedHit, DEFAULT_FIND, MAX_REPLACE_MATCHES, findDocument, selectedPattern, type FindPattern, type FindRequest } from '../../src/core/find.js';

function make(text: string, search: string, pattern: Partial<FindPattern> = {}, action: Partial<FindRequest> = {}): FindRequest {
  return { text, pattern: { ...DEFAULT_FIND, search, ...pattern }, action: 'count', selection: { from: 0, to: 0 }, ...action };
}

function find(...args: Parameters<typeof make>) {
  const result = findDocument(make(...args));
  if (!result.ok) throw Error(result.message);
  return result;
}

function replace(text: string, search: string, replacement: string, pattern: Partial<FindPattern> = {}) {
  const { changes = [] } = find(text, search, pattern, { action: 'replaceAll', replacement });
  let output = '';
  let start = 0;
  for (const { from, to, insert } of changes) {
    output += text.slice(start, from) + insert;
    start = to;
  }
  return output + text.slice(start);
}

describe('文档查找 · 原文和替换计划', () => {
  it('默认查找 JSON 原文中的反斜杠，转义模式才处理真实换行', () => {
    const text = '{"a":"\\n"}\n{"b":"\\t"}';
    expect([...find(text, '\\n').ranges]).toEqual([6, 8]);
    expect([...find(text, '\\n', { escapes: true }).ranges]).toEqual([10, 11]);
    expect(replace(text, '\\n', '\\t')).toBe('{"a":"\\t"}\n{"b":"\\t"}');
    expect(replace(text, '\\n', '\\r\\n', { escapes: true })).toBe('{"a":"\\n"}\r\n{"b":"\\t"}');
  });

  it('含回车、换行、制表符和字面转义的选区可无损表示在单行查找框', () => {
    const text = '\\n\t\r\n😀\\r';
    const pattern = selectedPattern(text, { ...DEFAULT_FIND, regexp: true });
    expect(pattern.search).not.toMatch(/[\r\n\t]/);
    expect(pattern.regexp).toBe(false);
    expect(find(text, pattern.search, pattern).count).toBe(1);
    expect(selectedPattern('x'.repeat(257), pattern)).toBe(pattern);
    expect(selectedPattern('', pattern)).toBe(pattern);
  });

  it('全字匹配识别汉字、扩展字母、组合附加符号和下划线', () => {
    const text = 'id ID _id id2 𐐀id aid Id！中文id id\u0301';
    expect(find(text, 'id', { wholeWord: true }).count).toBe(3);
    expect(find(text, 'id', { caseSensitive: true, wholeWord: true }).count).toBe(1);
    expect(find('é aｅ é', 'e').count).toBe(0);
    expect(find('Å Å Ａ', 'A').count).toBe(0);
  });

  it('不重叠计数，前后循环，已选中时返回实际序号', () => {
    const t = 'x x x';
    const selection = { from: 0, to: 1 };
    expect(find(t, 'x', {}, { action: 'next', selection }).target).toEqual({ from: 2, to: 3, index: 2 });
    expect(find(t, 'x', {}, { action: 'previous', selection }).target?.index).toBe(3);
    expect(find(t, 'x', {}, { action: 'count', selection }).target?.index).toBe(1);
    expect(find(t, 'x', {}, { action: 'next', selection: { from: 4, to: 5 } }).target?.index).toBe(1);
    expect(find('aaaaa', 'aa').count).toBe(2);
  });

  it('单个替换只有当前选区完整命中时才生成修改，否则只定位', () => {
    const op = { action: 'replace', replacement: 'new' } as const;
    const a = find('abcabc', 'abc', {}, op);
    expect(a.changes).toBeUndefined();
    expect(a.target?.index).toBe(1);
    const b = find('abcabc', 'abc', {}, { ...op, selection: { from: 0, to: 3 } });
    expect(b.changes).toEqual([{ from: 0, to: 3, insert: 'new' }]);
    expect(b.target?.index).toBe(2);
  });

  it('正则支持多行、命名捕获、缺省组与连续美元引用', () => {
    const text = 'ab\na\nb\nc';
    const re = /^(?<first>a)(b)?/gmu;
    const replacement = '$&($2)$<first>$$-$11-$0';
    expect(replace(text, re.source, replacement, { regexp: true })).toBe(text.replace(re, replacement));
    expect(replace('😀😀', '(?=.)', '|', { regexp: true })).toBe('|😀|😀');
    expect(replace('😀\na', '^|$', '|', { regexp: true })).toBe('|😀|\n|a|');
    expect(replace('a\nb\nc', 'a\\nb', 'x\\ny', { regexp: true, escapes: true })).toBe('x\ny\nc');
  });

  it('不合法正则和超长查找词不产生计划', () => {
    expect(findDocument(make('abc', '[', { regexp: true }))).toMatchObject({ ok: false, message: '正则表达式无效' });
    expect(findDocument(make('abc', 'a'.repeat(4097))).ok).toBe(false);
    expect(find('abc', '').count).toBe(0);
  });

  it('超出缓存范围后仍统计和定位全文，禁止交付部分替换', () => {
    const n = MAX_REPLACE_MATCHES + 123;
    const t = '🔑'.repeat(n);
    const result = find(t, '🔑', {}, { action: 'previous' });
    expect(result.count).toBe(n);
    expect(result.ranges.length).toBe(MAX_REPLACE_MATCHES * 2);
    expect(result.target).toEqual({ from: t.length - 2, to: t.length, index: n });
    expect(findDocument(make(t, '🔑', {}, { action: 'replaceAll', replacement: 'z' })).ok).toBe(false);
    const last = { from: t.length - 2, to: t.length };
    expect(find(t, '🔑', {}, { action: 'replace', selection: last, replacement: '' }).changes)
      .toEqual([{ ...last, insert: '' }]);
  });

  it('在展开过多替换或捕获组前原子拒绝', () => {
    expect(findDocument(make('a'.repeat(5000), 'a', {}, { action: 'replaceAll', replacement: 'b'.repeat(7000) })).ok).toBe(false);
    expect(findDocument(make('a'.repeat(50000), '(a+)', { regexp: true },
      { action: 'replaceAll', replacement: '$1'.repeat(800) })).ok).toBe(false);
  });

  it('缓存导航与全文扫描的计数、前后定位一致，包含零宽匹配与非空选区', () => {
    fc.assert(fc.property(fc.stringOf(fc.constantFrom('a', 'b', '🎵', '\n')), fc.nat(200), fc.nat(200),
      fc.constantFrom('a', 'a+', 'a?', '^|$', 'a|(?=b)', '(?=🎵)', '.'),
      (text, a, b, re) => {
        const x = a % (text.length + 1);
        const y = b % (text.length + 1);
        const selection = { from: Math.min(x, y), to: Math.max(x, y) };
        for (const action of ['count', 'next', 'previous'] as const) {
          const reply = find(text, re, { regexp: true }, { selection, action });
          expect(cachedHit(reply.ranges, selection, action)).toEqual(reply.target);
        }
      }), { numRuns: 500 });
  });

  it('原文查找对所有正则元字符做字面匹配，替换内容不解释分组', () => {
    const sample = fc.array(fc.constantFrom(...'a金.[]{}()$|^?*+!/-\\n\n🔑')).map(tokens => tokens.join(''));
    fc.assert(fc.property(sample, sample, sample, (left, word, replacement) => {
      if (!word) return;
      const text = left + word + left + word;
      const opts = { caseSensitive: true };
      expect(replace(text, word, replacement, opts)).toBe(text.split(word).join(replacement));
    }), { numRuns: 300 });
  });
});
