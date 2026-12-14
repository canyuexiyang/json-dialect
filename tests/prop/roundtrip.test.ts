import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { convert } from '../../src/core/index.js';

/**
 * 属性测试（R1 缓解措施 ③）
 *
 * 往返验证在两个方向分别锁定来源与目标，并严格解析序列化产物。
 */

function pythonRoundTrip(json: string): unknown {
  const python = convert(json, { force: 'json', strictOnly: true, target: 'python' });
  expect(python.status).toBe('ok');
  expect(python.outputLang).toBe('python');

  const back = convert(python.output, { force: 'python', strictOnly: true, target: 'json' });
  expect(back.status).toBe('ok');
  expect(back.outputLang).toBe('json');
  return JSON.parse(back.output);
}

describe('属性测试 · 往返一致性', () => {
  it('JSON → Python → 解析回等价结构', () => {
    fc.assert(
      fc.property(fc.jsonValue({ depthSize: 'small' }), (value) => {
        const json = JSON.stringify(value);
        expect(pythonRoundTrip(json)).toEqual(JSON.parse(json));
      }),
      { numRuns: 300 },
    );
  });

  it('随机字符串 → Python 字面量 → 反转义后与原值一致', () => {
    const text = fc.oneof(fc.fullUnicodeString({ maxLength: 30 }), fc.constantFrom('\0', '\t\r\n', '\u000b', '中文 🧪', '"\'\\'));
    fc.assert(
      fc.property(text, (value) => {
        expect(pythonRoundTrip(JSON.stringify({ value }))).toEqual({ value });
      }),
      { numRuns: 400 },
    );
  });

  it('数字以原始 token 透传，不做数值归一化', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 30n }), (n) => {
        const raw = n.toString();
        const r = convert('{"n": ' + raw + '}', { force: 'json', strictOnly: true, target: 'python', compact: true });
        expect(r.status).toBe('ok');
        expect(r.output).toBe(`{'n': ${raw}}`);
      }),
      { numRuns: 200 },
    );
  });
});
