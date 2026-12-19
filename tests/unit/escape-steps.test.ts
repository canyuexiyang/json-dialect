import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { escapeFrame, runEscapeSteps, MAX_ESCAPE_STEPS, type EscapeStep } from '../../src/core/escapeSteps.js';
import { escapeText, type EscapeStyle } from '../../src/core/escapeText.js';
import * as lexer from '../../src/core/lexer.js';
import { processText } from '../../src/core/process.js';
import { prepareWorker, processWorker } from '../../src/ui/processTransfer.js';

const decode = (style: EscapeStyle): EscapeStep => ({ style, dir: 'decode', options: { strictJson: true } });
const encode = (style: EscapeStyle): EscapeStep => ({ style, dir: 'encode', options: {} });

it('URL、Base64 和 JSON 依序解码。预览每步原值且不尝试解析任何结构', () => {
  const source = '{"id":9007199254740993,"id":1.20e-33,"msg":"中文 🚀"}\r\n';
  const literal = JSON.stringify(source);
  const b64 = Buffer.from(literal).toString('base64');
  const encoded = encodeURIComponent(b64);
  expect(encoded).not.toBe(b64);
  const steps = [decode('url'), decode('base64'), decode('json')];
  const spy = vi.spyOn(lexer, 'lex');
  try {
    const result = runEscapeSteps(encoded, steps);
    expect(result.ok).toBe(true);
    expect(result.output).toBe(source);
    expect(result.frames.map(frame => frame.excerpt)).toEqual([encoded, b64, literal, source]);
    expect(result.frames[3].note).toContain('外层引号');
    expect(spy).not.toHaveBeenCalled();
    const request = { kind: 'steps', text: encoded, steps } as const;
    expect(processWorker(structuredClone(prepareWorker(request)))).toStrictEqual(processText(request));
  } finally { spy.mockRestore(); }
});

it('后续失败不交付部分输出，自动移动上一步预览到末尾问题并换算精确位置', () => {
  const content = '5Lit'.repeat(7000) + '\r\n%坏';
  const encoded = encodeURIComponent(content);
  const failure = runEscapeSteps(encoded, [decode('url'), decode('base64'), decode('json')]);
  if (failure.ok) throw new Error();
  expect(failure.failedAt).toBe(2);
  expect(failure.frames).toHaveLength(2);
  expect(failure.output).toBe('');
  expect(failure.range).toMatchObject({ line: 2, col: 0 });
  const { offset, excerpt } = failure.frames[1];
  expect(offset).toBeGreaterThan(0);
  expect(excerpt.slice(failure.range!.start - offset, failure.range!.end - offset)).toBe('%');
  expect(content.slice(offset, offset + excerpt.length)).toBe(excerpt);
  expect(excerpt.length).toBeLessThanOrEqual(12000);
});

it('预览不切开代理对和换行，底层结果仍含尾部完整数据', () => {
  for (const boundary of ['🚀', '\r\n']) {
    const text = 'a'.repeat(11999) + boundary + 'z'.repeat(11999);
    const frame = escapeFrame(text);
    expect(frame.excerpt).toHaveLength(11999);
    const late = escapeFrame(text, undefined, text.length);
    expect(late.excerpt.startsWith(boundary)).toBe(true);
    expect(late.units).toBe(text.length);
    const result = runEscapeSteps(text, [encode('base64'), decode('base64')]);
    expect(result.output).toBe(text);
    expect(result.frames.every(f => f.excerpt.length <= 12000)).toBe(true);
  }
});

it('允许成功的空字符串和最大步数，拒绝空流程和越界流程', () => {
  const steps = Array.from({ length: MAX_ESCAPE_STEPS }, () => decode('json'));
  expect(runEscapeSteps('""', steps)).toMatchObject({ ok: true, output: '' });
  for (const invalid of [[], [...steps, decode('url')]]) {
    expect(runEscapeSteps('text', invalid)).toMatchObject({ ok: false, output: '', failedAt: 0 });
  }
});

it('大量转义膨胀在本步中止。分块边界两侧的代理对不被转为两个孤立码元', () => {
  const result = runEscapeSteps('\0'.repeat(6_000_000), [encode('json')]);
  expect(result).toMatchObject({ ok: false, failedAt: 1, output: '', error: expect.stringContaining('过大') });
  for (const offset of [-1, 0, 1]) {
    const input = 'x'.repeat(65536 + offset) + '🚀\n' + '\\'.repeat(1000);
    expect(escapeText(input, 'json', 'encode').output).toBe(JSON.stringify(input).slice(1, -1));
  }
});

it('随机组合四层编码后反向还原，任意变体和嵌套引号配置均独立生效', () => {
  const step = fc.tuple(fc.constantFrom<EscapeStyle>('json', 'java', 'base64', 'base64url', 'url', 'form'), fc.boolean());
  fc.assert(fc.property(fc.fullUnicodeString(), fc.array(step, { minLength: 1, maxLength: 4 }), (text, items) => {
    const enc = items.map(([style, wrapQuotes]) => ({ ...encode(style), options: { wrapQuotes } }));
    const dec = items.map(([style]) => decode(style)).reverse();
    const result = runEscapeSteps(text, [...enc, ...dec]);
    expect(result.ok).toBe(true);
    expect(result.output).toBe(text);
  }), { numRuns: 260 });
});
