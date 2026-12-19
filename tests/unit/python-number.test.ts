import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import fc from 'fast-check';
import { convert } from '../../src/core/index.js';
import { pathIrFor } from '../../src/core/path.js';
import { queryDocument } from '../../src/core/query.js';

const strict = { target: 'json', strictOnly: true, minify: true } as const;
const python = { ...strict, force: 'python' } as const;

it('多进制、下划线与符号间隔使用精确整数，手动转成字符串时保留输入拼写', () => {
  const text = '[0x20_0000_0000_0001,- 0B_10, +0o755, 1_000, - 0.5, 0x00]';
  const r = convert(text, strict);
  expect(r.source).toBe('python');
  expect(r.output).toBe('[9007199254740993,-2,493,1000,-0.5,0]');
  expect(r.fixes.filter(f => f.type === 'number_normalized')).toHaveLength(6);
  expect(r.values.map(v => v.raw)).toEqual(['0x20_0000_0000_0001', '- 0B_10', '+0o755', '1_000', '- 0.5', '0x00']);
  const overrides = new Map([['/0', 'string'], ['/1', 'number'], ['/3', 'string']] as const);
  expect(convert(text, { ...strict, overrides }).output).toBe('["0x20_0000_0000_0001",-2,493,"1_000",-0.5,0]');
  expect(convert(text, { ...strict, force: 'json' }).status).toBe('error');
});

it('多进制数值键仍按 Python 数值相等规则诊断重复，保留原始节点跨度', () => {
  const text = '{- 0x01:1,True:2,0b_1:3,0o1:4}';
  const r = convert(text, strict);
  expect(r.output).toBe('{"-1":1,"True":2,"1":3,"1":4}');
  expect(r.duplicates?.count).toBe(2);
  expect(r.ir?.k === 'obj' && r.ir.entries[0].key.span).toMatchObject({ start: 1, end: 7 });
});

it.each(['0x', '+0b2', '0x1__2', '0X__1', '0o8', '0b10_', '0xGG', '0x1p1'])(
  '错误进制整数 %s 不能回退成 Map 文字或拆成其他值', value => {
    const text = '[1,\r\n  ' + value + ']';
    expect(convert(text)).toMatchObject({ status: 'error', output: '', error: { line: 2, col: 2 } });
    expect(convert(text, python).status).toBe('error');
  },
);

it('手动选择 Python 后允许单行无括号元组，仍防止跨行吞掉其他记录', () => {
  for (const [literal, expected] of [['1,', '[1]'], ['False, 1', '[false,1]'], ['1, 2,', '[1,2]'], ["'a', (1,), 0xF", '["a",[1],15]']]) {
    expect(convert(literal, python).output).toBe(expected);
    expect(convert(literal).status).toBe('error');
  }
  expect(convert('1,', { ...python, target: 'same', compact: true }).output).toBe('(1,)');
  expect(convert('1,\n2', python).error?.kind).toBe('multiple_values');
  expect(convert('1\n,2', python).status).toBe('error');
  expect(convert('0x1 {"b":2}').prefixHint).toBeUndefined();
  expect(convert('{"a":1},{"b":2}').status).toBe('error');
});

it('默认 Python 4300 位限制两侧都可按原值回读，JSON 和 Java 保留十进制写法', () => {
  for (const sign of ['', '-']) {
    const small = sign + '9'.repeat(4300);
    const large = small + '1';
    const output = convert(large, { force: 'json', target: 'python' });
    expect(convert(small, { force: 'json', target: 'python' }).output).toBe(small);
    expect(output.output).toBe(sign + '0x' + BigInt(large.slice(sign.length)).toString(16));
    expect(output.fixes[0]?.type).toBe('python_long_integer');
    expect(convert(output.output, python).output).toBe(large);
    expect(convert(large, { ...strict, target: 'java' }).output).toBe('"' + large + '"');
    expect(convert(large, strict).output).toBe(large);
    expect(queryDocument(pathIrFor(output.output, 'python')!, '$')[0].node).toMatchObject({ k: 'num', raw: large });
    const parsed = execFileSync('python3', ['-c', 'import ast,sys; print(hex(ast.literal_eval(sys.stdin.read())))'],
      { input: output.output, encoding: 'utf8' });
    expect(parsed.trim()).toBe(output.output);
  }
  const exponent = '1' + '0'.repeat(5000) + 'e-5000';
  expect(convert(exponent, { target: 'python' }).output).toBe(exponent);
});

it('输出按 CPython 的嵌套限制处理，根数组内 200 层的空容器不得生成不可读的 Python 文件', () => {
  const nested = (n: number) => '['.repeat(n) + ']'.repeat(n);
  expect(convert(nested(200), { target: 'python', compact: true }).output).toBe(nested(200));
  expect(convert(nested(201), { target: 'python' })).toMatchObject({ status: 'error', error: { kind: 'unsupported_value' } });
  expect(convert(nested(201), strict).output).toBe(nested(201));
});

it('为不可中断的单次进制转换设置上限，非进制转换路径不受影响', () => {
  const value = 'f'.repeat(1_000_001);
  expect(convert('0x' + value, python)).toMatchObject({ status: 'error', output: '', error: { kind: 'unsupported_value' } });
  const decimal = '7'.repeat(1_204_121);
  expect(convert(decimal, { target: 'python' }).error?.kind).toBe('unsupported_value');
  expect(convert(decimal, strict).output === decimal).toBe(true);
});

it('300 个有符号进制整数字面量与 Python 独立求值一致', () => {
  const inputs = fc.sample(fc.tuple(
    fc.constantFrom('', '-', '+', '- ', '+ '), fc.constantFrom(2, 8, 16),
    fc.bigUintN(512), fc.boolean(),
  ), { numRuns: 300, seed: 20261219 }).map(([sign, radix, n, joined]) => {
    const prefix = radix === 16 ? '0x' : radix === 8 ? '0O' : '0b';
    const text = n.toString(radix);
    return sign + prefix + (joined ? '_' + Array.from(text).join('_') : text);
  });
  const output = convert('[' + inputs.join(', ') + ']', strict).output;
  const parsed = execFileSync('python3', ['-c',
    'import ast,json,sys; print(json.dumps([ast.literal_eval(x) for x in json.load(sys.stdin)],separators=(",",":")))',
  ], { input: JSON.stringify(inputs), encoding: 'utf8' });
  expect(output).toBe(parsed.trim());
});
