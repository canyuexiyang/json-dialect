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

it('同一字符串的相同误转义逐个记录，回到实际反斜杠并保留文本', () => {
  const line = '  "标🧭记": "值\\q\\q\\u1xxx\\q"';
  const input = '{\r\n' + line + '\r}';
  const r = convert(input, { force: 'json', target: 'json' });
  expect(r.status).toBe('fixed');
  expect(JSON.parse(r.output)).toEqual({ '标🧭记': '值\\q\\q\\u1xxx\\q' });
  const errors = r.fixes.filter(item => item.type === 'escape_normalized');
  expect(errors.map(fix => [fix.line, fix.col])).toEqual(Array.from(line.matchAll(/\\/g), match => [2, match.index]));
});

it('多行字面量中错误转义使用原文的换行和引号长度', () => {
  const input = '["""x\r\n🍜\\q\r 第三行\\q"""]';
  const r = convert(input, { force: 'json', target: 'json' });
  expect(r.fixes.filter(e => e.type === 'escape_normalized').map(e => [e.line, e.col])).toEqual([[2, 2], [3, 4]]);
});

it('跳过合法空白，非法空白精确缩小到控制字符，宽松档留下修正', () => {
  const input = ' [1,    \f\v 2, \t \v3]';
  const error = convert(input, strict).error;
  expect(error).toMatchObject({ kind: 'unexpected_char', col: input.indexOf('\f'), width: 2 });
  expect(error?.message).toContain('U+000C');
  const r = convert(input, { force: 'json', target: 'json' });
  expect(r.status).toBe('fixed');
  expect(r.fixes.map(f => [f.type, f.col])).toEqual([['invalid_space', input.indexOf('\f')], ['invalid_space', input.lastIndexOf('\v')]]);
  expect(JSON.parse(r.output)).toEqual([1, 2, 3]);
  expect(convert('[1,\f2]', { force: 'python', strictOnly: true }).status).toBe('ok');
  expect(convert('[1,\v2]', { force: 'python', strictOnly: true }).status).toBe('error');
});

it('JSON 内直接插入的控制字符分段修正，合法的转义序列不重复计数', () => {
  const text = '{"x":"\\t\t\u0000能\\u000b\u000b\\n"}';
  const r = convert(text, { force: 'json', target: 'json' });
  expect(r.status).toBe('fixed');
  expect(r.fixes.map(f => [f.type, f.col])).toEqual([['control_escaped', text.indexOf('\t')], ['control_escaped', text.indexOf('\v')]]);
  expect(JSON.parse(r.output)).toEqual({ x: '\t\t\u0000能\v\v\n' });
  expect(convert(r.output, strict).status).toBe('ok');
  expect(convert(r.output, strict).fixes).toHaveLength(0);
});

it('单个字符串的大量异常转义不会突破文档修正上限，拒绝部分结果', () => {
  const input = '{"x":"' + '\\z'.repeat(100_001) + '"}';
  const r = convert(input, { force: 'json', target: 'json', timeoutMs: 30_000 });
  expect(r).toMatchObject({ status: 'error', output: '', error: { kind: 'fix_limit' }, fixes: [] });
});

it.each([
  ['\u200b', 'U+200B 零宽空格'], ['\u00a0', 'U+00A0 不换行空格'], ['\u202e', 'U+202E 从右至左覆盖'],
  ['，', 'U+FF0C'], ['“', 'U+201C'], ['\u0000', 'U+0000'],
])('把结构中隐藏或混淆的 %j 显示为具体码点', (char, label) => {
  const input = '{' + char + '🍏"a":1}';
  const problem = convert(input, strict).error;
  expect(problem).toMatchObject({ kind: 'unexpected_char', col: 1, width: char.length });
  expect(problem?.message).toContain(label);
  expect(problem?.message).not.toContain('\u202e');
});
