import { expect, it } from 'vitest';
import { convert } from '../../src/core/index.js';
import { compareStructure } from '../../src/core/structuralDiff.js';

const strict = { force: 'json' as const, target: 'json' as const, strictOnly: true };

it.each([
  ['📦\\q', '\\q'], ['\\u12', '\\u12'], ['刚才\\u2🍏99', '\\u2🍏9'],
  ['a\\🧭', '\\🧭'], ['Hello\tworld', '\t'], ['a\u0000b', '\u0000'],
  ['x\\\\y\\n\\u1234\\k', '\\k'],
])('准确指出字符串内 %j 的问题，兼容增补平面字符', (content, fragment) => {
  const line = '  "键💾": "' + content + '"';
  const input = '{\r\n' + line + '\r}';
  const expected = { line: 2, col: line.indexOf(fragment), width: fragment.length };
  expect(convert(input, strict).error).toMatchObject({ kind: 'bad_value', ...expected });
  expect(compareStructure(input, '{}')).toMatchObject({ ok: false, side: 'left', ...expected });
});

it.each([
  ['01', '前导零'], ['-01.0', '前导零'], ['+.01', '加号'], ['-.01', '整数部分'],
  ['0.', '小数点后'], ['0.e23', '小数点后'], ['1e', '指数'], ['2_345', '下划线'],
])('JSON 无效数字 %s 定位整个数字并提示 %s', (number, reason) => {
  const input = '["🍎", ' + number + ']';
  const problem = convert(input, strict).error;
  expect(problem).toMatchObject({ kind: 'bad_value', col: input.indexOf(number), width: number.length });
  expect(problem?.message).toContain(reason);
});

it('日志前缀偏移与 Java 内外两层字符串的源位置和选区宽度均正确', () => {
  const inner = '{"a": "嗯\\n\\u0010\\z"}';
  const wrapped = '\r\n  ' + JSON.stringify(inner);
  const line = wrapped.slice(2);
  const range = { line: 2, col: line.indexOf('\\\\z'), width: 3 };
  expect(convert(wrapped, { ...strict, force: 'java' }).error).toMatchObject(range);
  const outer = '"🍏\\q"';
  expect(convert(outer, { ...strict, force: 'java' }).error).toMatchObject({ col: 3, width: 2 });
  const prefix = 'INFO [worker] ';
  expect(convert(prefix + inner, { ...strict, strippedPrefix: prefix }).error).toMatchObject({
    line: 1, col: prefix.length + inner.indexOf('\\z'), width: 2,
  });
});

it('缺失项及超长错误只定位起点，不选中剩余文档', () => {
  expect(convert('{"a":', strict).error?.width).toBeUndefined();
  expect(convert('["x' + 'y'.repeat(200_000) + ']', strict).error?.width).toBeUndefined();
  expect(convert('x'.repeat(1000), strict).error?.width).toBeUndefined();
});
