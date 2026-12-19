import { expect, it } from 'vitest';
import fc from 'fast-check';
import { escapeText } from '../../src/core/escapeText.js';
import { convert } from '../../src/core/index.js';

it.each(['json', 'java'] as const)('默认 %s 编解码保留单引号、原有空格和 BOM', style => {
  for (const text of ["''", " 'abc'  ", "\ufeff'😀'", "'a\\'", "'a\\nb'", "'\"'", "'\r\n\t'"]) {
    const encoded = escapeText(text, style, 'encode');
    expect(encoded.note).toContain('单引号');
    expect(JSON.parse('"' + encoded.output + '"')).toBe(text);
    for (const strictJson of [false, true]) {
      expect(escapeText(encoded.output, style, 'decode', { strictJson })).toMatchObject({ ok: true, output: text });
      const withQuotes = escapeText(text, style, 'encode', { wrapQuotes: true });
      expect(JSON.parse(withQuotes.output)).toBe(text);
      expect(escapeText(withQuotes.output, style, 'decode', { strictJson }).output).toBe(text);
    }
  }
});

it('明确复制的带引号字面量依然剥壳，普通单引号文本无需改写', () => {
  expect(escapeText("  'abc' ", 'json', 'decode')).toMatchObject({ output: 'abc', note: '已自动去除外层引号' });
  for (const text of ["O'Reilly", "'abc' + 'xyz'", "a'b'", "''x", "'"]) {
    expect(escapeText(text, 'json', 'encode')).toMatchObject({ output: text, note: undefined });
  }
});

it('Java 八进制字符上限为 377，后续数字不被吞掉，Python 保留自身语义', () => {
  expect(escapeText('\\377\\400\\777', 'java', 'decode').output).toBe('\xff 0?7');
  expect(escapeText('\\400', 'json', 'decode', { strictJson: true }).ok).toBe(false);
  expect(convert("'\\400'", { force: 'python', target: 'json' }).output).toBe('"Ā"');
});

it('混合引号、反斜杠、控制字符和特殊空白组合默认往返', () => {
  const parts = fc.array(fc.constantFrom("'", '"', '\\', '\t', '\r', '\n', '\u2028', '\x00', '🙂', '\ufeff', ' ', 'n', '0', 'u', 'abc'));
  fc.assert(fc.property(parts, fc.boolean(), (chars, paired) => {
    const text = paired ? "'" + chars.join('') + "'" : chars.join('');
    const output = escapeText(text, 'json', 'encode').output;
    expect(escapeText(output, 'json', 'decode').output).toBe(text);
  }), { numRuns: 600 });
});
