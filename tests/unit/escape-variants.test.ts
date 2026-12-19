import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { base64Decode, base64Encode, escapeText, type EscapeStyle } from '../../src/core/escapeText.js';

const string = fc.fullUnicodeString({ maxLength: 180 });

it('随机 Unicode 按两种字母表编解码，与独立实现逐字节一致', () => {
  fc.assert(fc.property(string, fc.boolean(), (text, safe) => {
    const style = safe ? 'base64url' : 'base64';
    const encoded = Buffer.from(text).toString(style);
    expect(base64Encode(text, safe)).toBe(encoded);
    expect(base64Decode(encoded, safe)).toBe(text);
    expect(escapeText('"' + encoded + '"', style, 'decode')).toMatchObject({ ok: true, output: text });
    const padded = encoded + '='.repeat((4 - encoded.length % 4) % 4);
    expect(base64Decode(padded, safe)).toBe(text);
    expect(base64Decode(padded.replace(/.{7}/g, '$& \n\r\t'), safe)).toBe(text);
  }), { numRuns: 600 });
});

it('缺少原生 btoa 时分块编码保持精度，两种字母表都只在结尾填充', () => {
  vi.stubGlobal('btoa', undefined);
  try {
    for (const extra of ['', 'z', '😀']) {
      const text = '你好🚀?/='.repeat(5300) + extra;
      expect(base64Encode(text, true)).toBe(Buffer.from(text).toString('base64url'));
      expect(base64Encode(text)).toBe(Buffer.from(text).toString('base64'));
    }
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  ['base64', 'YQ', '倍数', 'YQ'],
  ['base64url', 'AB+/AA==', '标准 Base64', '+'],
  ['base64', '8J-agCDkvaDlpb0_', 'Base64url', '-'],
  ['base64', 'YQ=A', '位置', '='],
  ['base64url', 'YQ=', '填充数量', '='],
  ['base64', 'YQ===', '填充数量', '='],
  ['base64url', 'A', '尾组', 'A'],
  ['base64url', 'AB', '非零填充位', 'B'],
  ['base64', 'Zm9=', '非零填充位', '9'],
  ['base64', 'Zh==', '非零填充位', 'h'],
  ['base64', 'SGVs🚀bG8=', '非法字符', '🚀'],
  ['base64', '5Lit\u00a05paH', '非法字符', '\u00a0'],
  ['base64', '/w==', 'UTF-8', '/w=='],
  ['base64url', '_w', 'UTF-8', '_w'],
  ['base64', '5Lit\r\n  /w==', 'UTF-8', '/w=='],
  ['base64', '5Li\r\nt5p\raH\nZ h==', '非零填充位', 'h'],
  ['url', 'xx%a', '十六进制', '%a'],
  ['url', 'xx%a🍋', '十六进制', '%a🍋'],
  ['form', 'a%zz', '十六进制', '%zz'],
  ['form', '%C0%AF', 'UTF-8', '%C0'],
  ['url', '%ED%A0%80', 'UTF-8', '%ED%A0'],
  ['url', '%41%F0%9F%92', 'UTF-8', '%F0%9F%92'],
  ['url', '%E4%B8%AD+%F4%90%80%80', 'UTF-8', '%F4%90'],
  ['url', 'a%E2%82x%ZZ', 'UTF-8', '%E2%82'],
  ['json', '\\uD83D\\uDE00\\uD83D', '代理', '\\uD83D'],
  ['json', '当前\\n\\q', '未知', '\\q'],
  ['java', 'a\\uGGZZ', '四位十六进制', '\\uGGZZ'],
  ['json', '\\u0041\nb', '控制字符', '\n'],
] as const)('%s 解码在原文中准确指示首个问题 %j', (style, content, message, marked) => {
  const text = '\r\n  "' + content + '" \r\n';
  const result = escapeText(text, style, 'decode', { strictJson: true });
  expect(result.ok).toBe(false);
  expect(result.output).toBe('');
  expect(result.error).toContain(message);
  expect(result.error).toContain('剥离');
  const { start, end, line, col } = result.range!;
  expect(text.slice(start, end)).toBe(marked);
  const lines = text.slice(0, start).split(/\r\n?|\n/);
  expect(line).toBe(lines.length);
  expect(col).toBe(lines.at(-1)?.length);
  if (content === '\\uD83D\\uDE00\\uD83D') expect(start).toBe(text.lastIndexOf(marked));
});

it('URL 组件和表单值明确区分空格、加号、保留符号与换行，保持原始 BOM', () => {
  const text = " +!*'()~";
  expect(escapeText(text, 'url', 'encode').output).toBe('%20%2B%21%2A%27%28%29~');
  expect(escapeText(text, 'form', 'encode').output).toBe('+%2B%21*%27%28%29%7E');
  expect(escapeText('a+b%2Bc', 'url', 'decode')).toMatchObject({ output: 'a+b+c', note: expect.stringContaining('保留 +') });
  expect(escapeText('a+b%2Bc', 'form', 'decode')).toMatchObject({ output: 'a b+c', note: expect.stringContaining('空格') });
  const large = '\ufeff' + 'a'.repeat(32766) + '🧪\r\n +~%'.repeat(17000);
  for (const style of ['url', 'form'] as const) {
    const encoded = escapeText(large, style, 'encode');
    expect(escapeText(encoded.output, style, 'decode').output).toBe(large);
  }
});

it('WHATWG 表单值编解码与 URLSearchParams 对照，所有可见风格及 Java 别名双向往返', () => {
  fc.assert(fc.property(string, fc.boolean(), (text, wrapQuotes) => {
    const expected = new URLSearchParams([['x', text]]).toString().slice(2);
    expect(escapeText(text, 'form', 'encode').output).toBe(expected);
    for (const style of ['url', 'form', 'base64', 'base64url', 'json', 'java'] as EscapeStyle[]) {
      const encoded = escapeText(text, style, 'encode', { wrapQuotes });
      expect(encoded.ok).toBe(true);
      expect(escapeText(encoded.output, style, 'decode').output).toBe(text);
    }
  }), { numRuns: 350 });
});

it('宽松解码保留未知转义并给出可见提示，严格解码精确指出非转义引号', () => {
  const text = '"a\\q\\uZZZZ"';
  expect(escapeText(text, 'json', 'decode')).toMatchObject({
    ok: true, output: 'a\\q\\uZZZZ', note: '已自动去除外层引号 · 已保留 2 处未识别转义',
  });
  expect(escapeText('abc""', 'json', 'decode', { strictJson: true })).toMatchObject({
    ok: false, output: '', range: { start: 3, end: 4 },
  });
  expect(escapeText('\\uD800\\\\uD800', 'json', 'decode').range).toMatchObject({ start: 0, end: 6 });
  expect(escapeText('\\\\uD800\\uD800', 'json', 'decode').range).toMatchObject({ start: 7, end: 13 });
});
