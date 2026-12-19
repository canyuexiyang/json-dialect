import { expect, it } from 'vitest';
import fc from 'fast-check';
import { convert } from '../../src/core/index.js';
import { hasLoneSurrogate } from '../../src/core/escape.js';

const opts = { target: 'json', minify: true } as const;

it.each([
  '["\\", "x"]', '["\\", "x", "ok\\n"]', '["ok","x\\", {"a": 1}]',
  '["a"x"]', '["a"and"b",42]', '["\\", "x" , "id=123", "t=1"]',
])('普通双引号与转义引号混用时不能剥掉引号、反斜杠或重组字段 %j', input => {
  expect(convert(input, opts)).toMatchObject({ status: 'error', output: '' });
  expect(convert(input, { ...opts, force: 'java' })).toMatchObject({ status: 'error', output: '' });
});

it.each([
  ['{\\"x\\":1, \\"y\\":\\"\\\\n\\"}', '{"x":1,"y":"\\n"}'],
  ['\t \\"abc\\"\n', '"abc"'],
  ['[\\"a\\",\\"x\\"]', '["a","x"]'],
  ['{\\u0022a\\u0022:9007199254740993}', '{"a":9007199254740993}'],
  ['\ufeff{\\"n\\":2}', '{"n":2}'],
])('无外层包裹的真实 Java 转义片段仍然可读 %j', (input, expected) => {
  expect(convert(input, opts)).toMatchObject({ status: 'fallback', source: 'java', output: expected });
  expect(convert(input, { ...opts, force: 'java', strictOnly: true }).status).toBe('error');
});

it('Map 裸值中的撇号、被转义的引号和结构符号不干扰正确配对', () => {
  const input = '{k="a\\"b,=c", name=O\'Reilly, nested=[Tom\'s, "a=b"]}';
  const result = convert(input, opts);
  expect(result.source).toBe('map');
  expect(JSON.parse(result.output)).toEqual({ k: 'a\\"b,=c', name: "O'Reilly", nested: ["Tom's", 'a=b'] });
  expect(convert('[Alice, Bob]', opts)).toMatchObject({ source: 'map', status: 'fallback', output: '["Alice","Bob"]' });
});

it.each(['\u00a0', '\u2007', '\u202f', '\u3000', '\u2028', '\u2029', '\ufeff'])(
  '结构空白 %j 在严格档明确报错，容错档只修正字符串外，不会退化成 Java 或 Map', char => {
    const input = '{\r\n "x":' + char.repeat(2) + '"a' + char + 'b", "values":[1,' + char + '2]}';
    const strict = convert(input, { ...opts, strictOnly: true });
    expect(strict.error).toMatchObject({ kind: 'unexpected_char', line: 2, col: 5, width: 1 });
    expect(strict.error?.message).toContain('U+' + char.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase());
    const result = convert(input, opts);
    expect(result).toMatchObject({ status: 'fixed', source: 'json' });
    expect(result.fixes.map(f => [f.type, f.before])).toEqual([['invalid_space', char.repeat(2)], ['invalid_space', char]]);
    expect(JSON.parse(result.output)).toEqual({ x: 'a' + char + 'b', values: [1, 2] });
    expect(convert('\t' + char + 'true', opts)).toMatchObject({ status: 'fixed', source: 'json', output: 'true' });
    expect(convert('[1,' + char + '2]', opts)).toMatchObject({ status: 'fixed', source: 'json', output: '[1,2]' });
  },
);

it('不把方向控制、零宽字符或混合裸值作为结构空白删除', () => {
  for (const symbol of ['\u202e', '\u200b', '\u200d', '\u00a0中']) {
    const input = '{"a":' + symbol + '"x"}';
    expect(convert(input, opts)).toMatchObject({ status: 'error', output: '' });
  }
});

it('错误转义只选中本段，不跨到下一个转义、不切断 emoji', () => {
  const raw = 'a\\🍜z\\u12\\n\\q\\uA💡🍏z\\u1\\z';
  const input = '{"v":"' + raw + '"}';
  const result = convert(input, opts);
  expect(result.status).toBe('fixed');
  const repairs = result.fixes.filter(f => f.type === 'escape_normalized');
  expect(repairs.map(f => f.before)).toEqual(['\\🍜', '\\u12', '\\q', '\\uA💡🍏', '\\u1', '\\z']);
  for (const [i, fix] of repairs.entries()) {
    expect(input.slice(fix.col, fix.col + fix.before.length)).toBe(fix.before);
    expect(hasLoneSurrogate(fix.before + fix.after)).toBe(false);
    if (i) expect(repairs[i - 1].col + repairs[i - 1].before.length).toBeLessThanOrEqual(fix.col);
  }
  expect(JSON.parse(result.output).v).toBe(raw.replace('\\n', '\n'));
  expect(convert('"\\u12\\n"', { ...opts, force: 'json', strictOnly: true }).error?.width).toBe(4);
  expect(convert("'\\🍜'", { ...opts, force: 'python', strictOnly: true }).output).toBe('"\\\\🍜"');
});

it('Java 目标有外层引号或只取字符串内容都逐值往返，嵌套引号与反斜杠不丢失', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('"', '\\', '\r', '\n', '\t', '\u00a0', '🥝', 'A', '#', '\u0000', '\u2028')),
    parts => {
      const source = JSON.stringify({ title: parts.join(''), value: ['unescaped', 1] });
      const outer = convert(source, { target: 'java', minify: true }).output;
      for (const input of [outer, outer.slice(1, -1)]) {
        const result = convert(input, opts);
        expect(result.source).toBe('java');
        expect(JSON.parse(result.output)).toEqual(JSON.parse(source));
      }
    }), { numRuns: 200 });
});
