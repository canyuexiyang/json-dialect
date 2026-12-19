import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { convert } from '../../src/core/index.js';
import { queryDocument } from '../../src/core/query.js';

const strict = { target: 'json', strictOnly: true, minify: true } as const;

describe('Python 字面量的方言判定', () => {
  it.each([
    ['{"a": (1)}', '{"a":1}'],
    ['{"a": (1,), "b": (2, 3)}', '{"a":[1],"b":[2,3]}'],
    ['{"a":False,"b":"x","c":1}', '{"a":false,"b":"x","c":1}'],
    ['{"x":"\\x41","y":"\\a","z":"\\v"}', '{"x":"A","y":"\\u0007","z":"\\u000b"}'],
    ['["\\U0001f30d", "\\101"]', '["🌍","A"]'],
    ['{"a":1_000,"b":-1.2_5e+0_3}', '{"a":1000,"b":-1.25e+03}'],
    ['["""a\r\nb"""]', '["a\\nb"]'],
    ['{"a": "abc", "b": r"C:\\users\\me"}', '{"a":"abc","b":"C:\\\\users\\\\me"}'],
    ["[u'测试', R'\\\\', U'\\u2600']", '["测试","\\\\\\\\","☀"]'],
    ["{r'\\t': r'\\t', u'\\n': r'''a\r\nb\\n'''}", '{"\\\\t":"\\\\t","\\n":"a\\nb\\\\n"}'],
  ])('只在整段 Python 严格语法成立时改用 Python，显式 JSON 仍拒绝 %s', (text, expected) => {
    expect(convert(text, strict)).toMatchObject({ source: 'python', output: expected });
    expect(convert(text, { ...strict, force: 'json' })).toMatchObject({ source: 'json', status: 'error' });
  });

  it('合法 JSON 的转义反斜杠、键内括号、关键字和数值文本不会触发 Python 解析', () => {
    const text = JSON.stringify({ '()': '\\x41', '\\a': 'None', '\\0': 'True', id: '0xFF', b: 'b"abc"', f: 'r"def"' });
    expect(convert(text, strict)).toMatchObject({ status: 'ok', source: 'json', output: text });
  });

  it('Python 相邻字面量合并后，字段、值、单个位置和修正记录均覆盖完整原文', () => {
    const literal = "'a' # note\r\n r'\\b' 'c'";
    const text = "{'user' 'Name': " + literal + ", 'userName': u'尾'}";
    const r = convert(text, strict);
    expect(r.output).toBe('{"userName":"a\\\\bc","userName":"尾"}');
    expect(r.duplicates?.count).toBe(1);
    expect(r.fixes.filter(f => f.type === 'string_joined')).toHaveLength(2);
    const { span } = queryDocument(r.ir!, '$..userName')[0].node;
    expect(text.slice(span.start, span.end)).toBe(literal);
    expect(r.values.map(v => v.path)).toEqual(['/userName', '/userName#1']);
  });

  it('串联有明确边界，多行根文本不合并，JSON 容错仍可按缺逗号修复', () => {
    const adjacent = '["a" "b"]';
    expect(convert(adjacent, strict)).toMatchObject({ source: 'python', output: '["ab"]' });
    expect(convert(adjacent, { force: 'json', target: 'json', minify: true }).output).toBe('["a","b"]');
    expect(convert("'ab' 'cd'", strict).output).toBe('"abcd"');
    expect(convert('"ab" "cd"').error?.kind).toBe('multiple_values');
    expect(convert('"ab" "cd"', { ...strict, force: 'python' }).output).toBe('"abcd"');
    for (const text of ["'a'\n'b'", '"a"\r\n"b"', "'a' # end\r 'b'"]) {
      expect(convert(text).error?.kind).toBe('multiple_values');
    }
    expect(convert("('a'\n'b')", strict).output).toBe('"ab"');
    expect(convert("{'a': 'x' 'b': 2}", { target: 'json', minify: true }).output).toBe('{"a":"x","b":2}');
  });

  it('不能无损表示的代理字符不会因空字面量或跨行拼接而合并为码点', () => {
    for (const text of ["['\\ud83c' '' '\\udf31']", "('\\ud83c'\n'\\udf31')"]) {
      expect(convert(text)).toMatchObject({ status: 'error', output: '', error: { kind: 'unsupported_value' } });
    }
  });

  it.each(["[b'abc']", "f'{user}'", "[rF'abc{n}']", "br'\\t'", "[u'\\N{SUN}']"])(
    '字节串、插值和未支持的名称不能回退成 Map 普通文本 %s', text => {
      expect(convert(text)).toMatchObject({ status: 'error', error: { kind: 'unsupported_value' }, output: '' });
    },
  );

  it('所有合法扩展写法在 CPython 独立读取下与输入同值同类型', () => {
    const samples = [
      "['a' 'b', 'c' 'd' 'e', 'f']",
      "r'C:\\users\\someone'", "u'\\u4e2d\\u6587'", "R'\\U0001F30D'", "u'\\U0001f30d'",
      "('a'\r\n 'b', True, None)", "{'k':(1),'x':(1,)}", "('a' # n\n 'b')", "{'user' 'Name': R'\\n'}",
      "u'line\\n' r'next\\n'", "r'''a\r\nb\\n'''", "r'can\\'t'", "{r'\\n':u'\\n'}", '["\\x41","\\000","\\v"]',
    ];
    const pairs = samples.map(text => {
      const r = convert(text, { target: 'same', strictOnly: true });
      expect(r.outputLang).toBe('python');
      return [text, r.output];
    });
    const actual = execFileSync('python3', ['-c',
      'import ast,json,sys\nfor a,b in json.load(sys.stdin):\n assert repr(ast.literal_eval(a)) == repr(ast.literal_eval(b)),(a,b)\nprint("ok")',
    ], { input: JSON.stringify(pairs), encoding: 'utf8' });
    expect(actual.trim()).toBe('ok');
  });
});
