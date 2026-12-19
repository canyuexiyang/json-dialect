import { expect, it } from 'vitest';
import fc from 'fast-check';
import { Deadline } from '../../src/core/errors.js';
import { convert } from '../../src/core/index.js';
import { parseMap } from '../../src/core/parse/mapText.js';

type Entry = { text: string; value: unknown };
const scalar = fc.oneof(
  fc.integer().map(value => ({ value, text: String(value) })),
  fc.boolean().map(value => ({ value, text: String(value).toUpperCase() })),
  fc.constantFrom('书签 #7', 'https://host/a#b?x=y&z=w', '🍵', "O'Brien", 'fn(a, b)', 'key=a=b', '#值', 'None', 'x[y,z]y')
    .map(text => ({ text, value: text })),
  fc.constant({ text: '"a=b, 中文 # 字段"', value: 'a=b, 中文 # 字段' }),
);

function nested(depth: number): fc.Arbitrary<Entry> {
  if (!depth) return scalar;
  return fc.array(fc.oneof(scalar, nested(depth - 1)), { maxLength: 5 }).chain(items =>
    fc.boolean().map(list => list ? {
      text: '[' + items.map(entry => entry.text).join(', ') + ']',
      value: items.map(entry => entry.value),
    } : {
      text: '{' + items.map((entry, i) => 'id' + i + '=' + entry.text).join(',\r\n ') + '}',
      value: Object.fromEntries(items.map((entry, i) => ['id' + i, entry.value])),
    }));
}

it('多层 Map 的括号、引号与第一个等号只作用于当前容器，所有值均能还原原文', () => {
  fc.assert(fc.property(nested(4), item => {
    const input = '{data=' + item.text + ', tail=hello}';
    const result = convert(input, { force: 'map', target: 'json', minify: true, strictOnly: true });
    expect(JSON.parse(result.output)).toEqual({ data: item.value, tail: 'hello' });
    for (const slot of result.values) {
      const { start, end } = slot.node.span;
      expect(input.slice(start, end).replace(/^"|"$/g, '')).toBe(slot.raw);
    }
  }), { numRuns: 250 });
});

it('深层大值扫描次数与输入规模同阶，不按嵌套层数重扫内容', () => {
  const count = 160;
  const text = '{x='.repeat(count) + '甲'.repeat(10000) + '}'.repeat(count);
  const deadline = new Deadline(Infinity);
  let steps = 0;
  deadline.check = () => { if (++steps > text.length * 10) throw new Error('扫描次数过多'); };
  expect(parseMap([], { strict: true, rawText: text, deadline }).values[0].raw).toBe('甲'.repeat(10000));
});
