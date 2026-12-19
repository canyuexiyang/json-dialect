import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { encodeJsonString, encodePythonString, hasLoneSurrogate } from '../../src/core/escape.js';
import { base64Encode, base64Decode, escapeText } from '../../src/core/escapeText.js';
import { convert, lex } from '../../src/core/index.js';

describe('字符串与字节边界', () => {
  it('引号、控制字符、任意 UTF-16 码元与补充平面字符的组合都可以无损往返', () => {
    const value = fc.array(fc.oneof(
      fc.constantFrom('\r', '\n', '"', "'", '\\', '\0', '\u2028', '\u2029', '😀', '\ud800', '\udfff', '中'),
      fc.char16bits(),
    ), { maxLength: 200 }).map(parts => parts.join(''));
    fc.assert(fc.property(value, input => {
      const json = encodeJsonString(input);
      expect(JSON.parse(json)).toBe(input);
      const python = encodePythonString(input);
      expect(JSON.parse(convert(python, { force: 'python', strictOnly: true, target: 'json' }).output)).toBe(input);
      for (const result of [json, python]) {
        expect(result).not.toMatch(/[\0-\x1f\u2028\u2029]/);
        expect(hasLoneSurrogate(result)).toBe(false);
      }
    }), { numRuns: 1_000 });
  });

  it('独立词法接口保留预解码值，可由方言解析器选择延后解码', () => {
    const text = "'a\\n\\u4e2d'";
    expect(lex(text).tokens[0].value).toBe('a\n中');
    expect(lex(text, { decodeStrings: false }).tokens[0].value).toBeUndefined();
  });

  it.each([0, 1, 2, 3, 4, 5])('Base64 在分块边界保持连续，不产生中间补位 %d', offset => {
    const text = 'a'.repeat(24574 + offset) + '🧪中\n'.repeat(8000);
    const encoded = base64Encode(text);
    expect(encoded).toBe(Buffer.from(text).toString('base64'));
    expect(base64Decode(encoded)).toBe(text);
  });

  it('禁止将孤立代理项悄悄导出为替代符号', () => {
    for (const style of ['url', 'base64'] as const) {
      expect(escapeText('a\ud800', style, 'encode')).toMatchObject({ ok: false, output: '', error: expect.stringContaining('代理') });
    }
    expect(escapeText('\\udfff', 'json', 'decode')).toMatchObject({ ok: false, output: '' });
    expect(escapeText('\\ud83d\\ude00', 'json', 'decode')).toMatchObject({ ok: true, output: '😀' });
    expect(escapeText('\ud800', 'json', 'encode')).toMatchObject({ ok: true, output: '\\ud800' });
  });
});
