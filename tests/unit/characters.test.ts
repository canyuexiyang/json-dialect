import { expect, it } from 'vitest';
import fc from 'fast-check';
import { characterAt, explicitJson, inspectCharacters, MAX_EXPLICIT_JSON_UNITS } from '../../src/core/characters.js';
import { categoryOf, characterName, codeLabel, describeSpecial, unicodeEscape } from '../../src/core/unicode.js';
import { convert } from '../../src/core/index.js';

function finish<T>(job: Generator<number, T>): T {
  let next = job.next();
  while (!next.done) next = job.next();
  return next.value;
}

it('原文、可见的 Unicode 转义和字面反斜杠分开统计，行列按 UTF-16', () => {
  const text = '一🍏\ufeff\r\nA\u200b\u200b\t\\u200B\rB\\\\u200B\nC\\\\\\u200b';
  const report = finish(inspectCharacters(text));
  expect(report).toMatchObject({
    points: [...text].length, raw: 3, escaped: 2, crlf: 1, cr: 1, lf: 1, tabs: 1,
    bytes: new TextEncoder().encode(text).length,
  });
  const [bom, zero, visible] = report.groups;
  expect(bom.last).toEqual({ start: 3, end: 4, line: 1, col: 3 });
  expect(zero).toMatchObject({ count: 2, cp: 0x200b, escaped: false });
  expect(visible).toMatchObject({ count: 2, cp: 0x200b, escaped: true });
  expect(finish(characterAt(text, zero, 0))).toMatchObject({ line: 2, col: 1 });
  expect(finish(characterAt(text, visible, 1))).toMatchObject({ line: 4, col: 3 });
  expect(() => finish(characterAt(text, zero, 2))).toThrow(RangeError);
});

it('高密度索引跨越多个检查点，最后一处和任意中间位置可回查，分片进度递增', () => {
  const row = '👨‍👩‍👧\r\n\\u202E字\u202e\n';
  const text = row.repeat(4000);
  const job = inspectCharacters(text);
  let next = job.next();
  let progress = 0;
  while (!next.done) {
    expect(next.value).toBeGreaterThan(progress);
    progress = next.value;
    next = job.next();
  }
  expect(progress).toBeGreaterThanOrEqual(65_536);
  const group = next.value.groups[0];
  expect(group).toMatchObject({ count: 8000, category: 'variant', cp: 0x200d });
  expect(group.checkpoints).toHaveLength(32);
  for (const index of [0, 1, 254, 255, 256, 257, 2010, 4111, 7999]) {
    const position = finish(characterAt(text, group, index));
    expect(position.line).toBe(Math.floor(index / 2) * 2 + 1);
    expect(position.col).toBe(index % 2 ? 5 : 2);
    expect(text.slice(position.start, position.end)).toBe('\u200d');
  }
});

it('仅原始的孤立代理项影响 UTF-8 大小，转义的补充平面字符不会误判成两个代理项', () => {
  const text = '\\ud83d\\ude00\\udb40\\udd00\\ud801\udfff';
  const r = finish(inspectCharacters(text));
  expect(r.bytes).toBeNull();
  expect(r.groups.map(g => [g.cp, g.escaped, g.category])).toEqual([
    [0xe0100, true, 'variant'], [0xd801, true, 'surrogate'], [0xdfff, false, 'surrogate'],
  ]);
  expect(r.groups[0].last.end - r.groups[0].last.start).toBe(12);
  expect(finish(inspectCharacters('\\ud800')).bytes).toBe(6);
  expect(unicodeEscape(0xe0100)).toBe('\\uDB40\\uDD00');
});

it('诊断文本中的方向控制、空白、连接符和变体可见化，不影响普通语言', () => {
  expect(describeSpecial('א中a🙂\t\u202e\u200b\u200d\ufe0f')).toBe('א中a🙂⟨U+0009⟩⟨U+202E⟩⟨U+200B⟩⟨U+200D⟩⟨U+FE0F⟩');
  expect(characterName(0xa0)).toBe('不换行空格');
  expect(codeLabel(0x1b)).toBe('U+001B');
  expect(categoryOf(0xe007f)).toBe('format');
  expect(categoryOf(0xfffd)).toBe('replacement');
});

it('显式转义只改变特殊字符的拼写，精确保留所有其他原文', () => {
  const source = '\ufeff{\r\n\t"k\u202E":-0.00e+7, "k\u202E":90071992547409931234, "v":"\\u202e🧭\u200D\ud800"\r}';
  const expected = '\ufeff{\r\n\t"k\\u202E":-0.00e+7, "k\\u202E":90071992547409931234, "v":"\\u202e🧭\\u200D\\uD800"\r}';
  expect(finish(explicitJson(source))).toEqual({ ok: true, text: expected, changed: 4 });
  expect(finish(explicitJson(expected)).ok).toBe(false);
  expect(convert(source, { strictOnly: true }).strictJsonInput).toBe(true);
  expect(convert('INFO ' + source, { strippedPrefix: 'INFO ' }).strictJsonInput).toBeUndefined();
  expect(convert("{'key':true}").strictJsonInput).toBeUndefined();
  expect(convert('{"x":"\u200b",}').strictJsonInput).toBeUndefined();
  expect(convert('{"x":"\u200b"}', { target: 'python' }).strictJsonInput).toBe(true);
});

it('膨胀和原文超限都不产生部分结果', () => {
  expect(finish(explicitJson('"' + '\u00a0'.repeat(350000) + '"'))).toMatchObject({ ok: false });
  expect(finish(explicitJson(' '.repeat(MAX_EXPLICIT_JSON_UNITS) + '"\u00a0"'))).toMatchObject({ ok: false });
});

it('随机原文字符、行、字节与原生编码一致，JSON 显式转义后逐值一致', () => {
  fc.assert(fc.property(fc.array(fc.oneof(
    fc.unicode(), fc.constantFrom('\r', '\n', '\r\n', '\t', '🪴', '\u200b', '\u202d', '\u3000', '\u{e002e}', '\\', '\\u200b'),
  ), { maxLength: 120 }), parts => {
    const text = parts.join('');
    const info = finish(inspectCharacters(text));
    expect(info.bytes).toBe(new TextEncoder().encode(text).length);
    expect(info.points).toBe([...text].length);
    expect(info.crlf + info.cr + info.lf + 1).toBe(text.split(/\r\n?|\n/).length);
    const source = JSON.stringify({ [text]: [text, 'a\u202e'] });
    const output = finish(explicitJson(source));
    if (!output.ok) throw new Error(output.message);
    expect(JSON.parse(output.text)).toEqual(JSON.parse(source));
    expect(finish(inspectCharacters(output.text)).raw).toBe(0);
  }), { numRuns: 300 });
});
